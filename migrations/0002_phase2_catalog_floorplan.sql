-- =====================================================================
-- Rasava POS — Milestone 2B: Master Menu Catalog, Price Overrides & Floorplan
-- All tenant-scoped tables carry PostgreSQL Row-Level Security (RLS).
-- =====================================================================

-- 1. Menu Categories (Tenant Master Catalog, supports nesting via parent_id)
CREATE TABLE menu_categories (
  id            UUID PRIMARY KEY,
  tenant_id     UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  parent_id     UUID REFERENCES menu_categories(id) ON DELETE SET NULL,
  name          TEXT NOT NULL,
  description   TEXT NOT NULL DEFAULT '',
  display_order SMALLINT NOT NULL DEFAULT 1,
  is_active     BOOLEAN NOT NULL DEFAULT TRUE,
  version       BIGINT NOT NULL DEFAULT 1,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_menu_categories_tenant ON menu_categories(tenant_id, display_order);
CREATE TRIGGER trg_menu_categories_updated_at
  BEFORE UPDATE ON menu_categories FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- 2. Master Menu Items (Tenant-level source of truth)
CREATE TABLE menu_items (
  id                     UUID PRIMARY KEY,
  tenant_id              UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  category_id            UUID NOT NULL REFERENCES menu_categories(id) ON DELETE RESTRICT,
  name                   TEXT NOT NULL,
  short_code             TEXT,
  description            TEXT NOT NULL DEFAULT '',
  dietary_type           TEXT NOT NULL DEFAULT 'VEG' CHECK (dietary_type IN ('VEG', 'NON_VEG', 'EGG')),
  base_price_minor       BIGINT NOT NULL CHECK (base_price_minor >= 0),
  container_charge_minor BIGINT NOT NULL DEFAULT 0 CHECK (container_charge_minor >= 0),
  tax_group_id           UUID REFERENCES tax_groups(id) ON DELETE SET NULL,
  hsn_sac_code           TEXT,
  kitchen_station        TEXT NOT NULL DEFAULT 'KITCHEN',
  modifiers_json         JSONB NOT NULL DEFAULT '[]'::jsonb,
  schedule_json          JSONB,
  external_code          TEXT,
  is_active              BOOLEAN NOT NULL DEFAULT TRUE,
  version                BIGINT NOT NULL DEFAULT 1,
  created_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at             TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_menu_items_tenant_cat ON menu_items(tenant_id, category_id);
CREATE INDEX idx_menu_items_short_code ON menu_items(tenant_id, lower(short_code)) WHERE short_code IS NOT NULL;
CREATE TRIGGER trg_menu_items_updated_at
  BEFORE UPDATE ON menu_items FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- 3. Floor Sections / Areas (AC Dining, Rooftop, Garden, etc.)
CREATE TABLE floor_sections (
  id                     UUID PRIMARY KEY,
  tenant_id              UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  outlet_id              UUID NOT NULL REFERENCES outlets(id) ON DELETE CASCADE,
  name                   TEXT NOT NULL,
  service_charge_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  service_charge_bps     INTEGER NOT NULL DEFAULT 0 CHECK (service_charge_bps BETWEEN 0 AND 2500),
  display_order          SMALLINT NOT NULL DEFAULT 1,
  is_active              BOOLEAN NOT NULL DEFAULT TRUE,
  version                BIGINT NOT NULL DEFAULT 1,
  created_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (outlet_id, name)
);
CREATE INDEX idx_floor_sections_outlet ON floor_sections(outlet_id, display_order);
CREATE TRIGGER trg_floor_sections_updated_at
  BEFORE UPDATE ON floor_sections FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- 4. Dining Tables
CREATE TABLE dining_tables (
  id            UUID PRIMARY KEY,
  tenant_id     UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  outlet_id     UUID NOT NULL REFERENCES outlets(id) ON DELETE CASCADE,
  section_id    UUID NOT NULL REFERENCES floor_sections(id) ON DELETE CASCADE,
  table_code    TEXT NOT NULL,
  capacity      SMALLINT NOT NULL DEFAULT 4 CHECK (capacity BETWEEN 1 AND 50),
  display_order SMALLINT NOT NULL DEFAULT 1,
  is_active     BOOLEAN NOT NULL DEFAULT TRUE,
  version       BIGINT NOT NULL DEFAULT 1,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (outlet_id, table_code)
);
CREATE INDEX idx_dining_tables_outlet_section ON dining_tables(outlet_id, section_id, display_order);
CREATE TRIGGER trg_dining_tables_updated_at
  BEFORE UPDATE ON dining_tables FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- 5. Per-Outlet Item Overrides (Custom Price, Tax, Station & Live 86 Out-of-Stock)
CREATE TABLE outlet_item_overrides (
  outlet_id       UUID NOT NULL REFERENCES outlets(id) ON DELETE CASCADE,
  item_id         UUID NOT NULL REFERENCES menu_items(id) ON DELETE CASCADE,
  tenant_id       UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  price_minor     BIGINT CHECK (price_minor IS NULL OR price_minor >= 0),
  tax_group_id    UUID REFERENCES tax_groups(id) ON DELETE SET NULL,
  kitchen_station TEXT,
  is_available    BOOLEAN NOT NULL DEFAULT TRUE,
  is_active       BOOLEAN NOT NULL DEFAULT TRUE,
  version         BIGINT NOT NULL DEFAULT 1,
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (outlet_id, item_id)
);
CREATE INDEX idx_outlet_item_overrides_tenant ON outlet_item_overrides(tenant_id, outlet_id);
CREATE TRIGGER trg_outlet_item_overrides_updated_at
  BEFORE UPDATE ON outlet_item_overrides FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- 6. Area & Channel Dynamic Price Overrides (Rooftop / AC / Takeaway / Delivery)
CREATE TABLE item_price_overrides (
  id           UUID PRIMARY KEY,
  tenant_id    UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  outlet_id    UUID NOT NULL REFERENCES outlets(id) ON DELETE CASCADE,
  item_id      UUID NOT NULL REFERENCES menu_items(id) ON DELETE CASCADE,
  section_id   UUID REFERENCES floor_sections(id) ON DELETE CASCADE,
  channel_code TEXT,
  price_minor  BIGINT NOT NULL CHECK (price_minor >= 0),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (section_id IS NOT NULL OR channel_code IS NOT NULL)
);
CREATE UNIQUE INDEX idx_item_price_overrides_unique
  ON item_price_overrides(
    outlet_id,
    item_id,
    COALESCE(section_id, '00000000-0000-0000-0000-000000000000'::uuid),
    COALESCE(upper(channel_code), '')
  );
CREATE INDEX idx_item_price_overrides_outlet ON item_price_overrides(outlet_id, item_id);

-- =====================================================================
-- Row-Level Security (RLS)
-- =====================================================================
ALTER TABLE menu_categories ENABLE ROW LEVEL SECURITY;
ALTER TABLE menu_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE floor_sections ENABLE ROW LEVEL SECURITY;
ALTER TABLE dining_tables ENABLE ROW LEVEL SECURITY;
ALTER TABLE outlet_item_overrides ENABLE ROW LEVEL SECURITY;
ALTER TABLE item_price_overrides ENABLE ROW LEVEL SECURITY;

DO $$
DECLARE
  tbl TEXT;
BEGIN
  FOREACH tbl IN ARRAY ARRAY[
    'menu_categories',
    'menu_items',
    'floor_sections',
    'dining_tables',
    'outlet_item_overrides',
    'item_price_overrides'
  ] LOOP
    EXECUTE format(
      'CREATE POLICY %I ON %I USING (current_setting(''app.is_super_admin'', true) = ''true'' OR tenant_id = NULLIF(current_setting(''app.tenant_id'', true), '''')::uuid)',
      tbl || '_isolation',
      tbl
    );
  END LOOP;
END $$;
