-- =====================================================================
-- Rasava POS — Outlet-Owned Petpooja-Style 2-Tier Menu Architecture
-- No Master Menu. Every catalog table is strictly scoped by outlet_id NOT NULL.
-- Clean development schema replacement (no legacy backfill handling).
-- =====================================================================

DROP TABLE IF EXISTS item_price_overrides CASCADE;
DROP TABLE IF EXISTS outlet_item_overrides CASCADE;
DROP TABLE IF EXISTS combo_group_items CASCADE;
DROP TABLE IF EXISTS combo_groups CASCADE;
DROP TABLE IF EXISTS item_variation_addon_groups CASCADE;
DROP TABLE IF EXISTS item_addon_groups CASCADE;
DROP TABLE IF EXISTS item_variations CASCADE;
DROP TABLE IF EXISTS addon_items CASCADE;
DROP TABLE IF EXISTS addon_groups CASCADE;
DROP TABLE IF EXISTS variation_group_options CASCADE;
DROP TABLE IF EXISTS variation_groups CASCADE;
DROP TABLE IF EXISTS menu_items CASCADE;
DROP TABLE IF EXISTS menu_categories CASCADE;

ALTER TABLE outlets DROP COLUMN IF EXISTS menu_mode;
DROP TYPE IF EXISTS outlet_menu_mode;

-- 1. Categories (2-level hierarchy: parent_id -> subcategory, + dayparting schedule)
CREATE TABLE menu_categories (
  id            UUID PRIMARY KEY,
  tenant_id     UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  outlet_id     UUID NOT NULL REFERENCES outlets(id) ON DELETE CASCADE,
  parent_id     UUID REFERENCES menu_categories(id) ON DELETE SET NULL,
  name          TEXT NOT NULL,
  description   TEXT NOT NULL DEFAULT '',
  image_url     TEXT,
  schedule_json JSONB,
  display_order SMALLINT NOT NULL DEFAULT 1,
  is_active     BOOLEAN NOT NULL DEFAULT TRUE,
  version       BIGINT NOT NULL DEFAULT 1,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_menu_categories_outlet ON menu_categories(outlet_id, display_order);
CREATE TRIGGER trg_menu_categories_updated_at
  BEFORE UPDATE ON menu_categories FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- 2. Reusable Variation Group Templates (e.g., Size: Regular/Medium/Large, Portion: Half/Full)
CREATE TABLE variation_groups (
  id            UUID PRIMARY KEY,
  tenant_id     UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  outlet_id     UUID NOT NULL REFERENCES outlets(id) ON DELETE CASCADE,
  name          TEXT NOT NULL,
  display_order SMALLINT NOT NULL DEFAULT 1,
  is_active     BOOLEAN NOT NULL DEFAULT TRUE,
  version       BIGINT NOT NULL DEFAULT 1,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_variation_groups_outlet ON variation_groups(outlet_id, display_order);
CREATE TRIGGER trg_variation_groups_updated_at
  BEFORE UPDATE ON variation_groups FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE variation_group_options (
  id            UUID PRIMARY KEY,
  tenant_id     UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  group_id      UUID NOT NULL REFERENCES variation_groups(id) ON DELETE CASCADE,
  name          TEXT NOT NULL,
  display_order SMALLINT NOT NULL DEFAULT 1
);
CREATE INDEX idx_variation_group_options_group ON variation_group_options(group_id, display_order);

-- 3. Reusable Add-on Groups & Add-on Items Library (per outlet)
CREATE TABLE addon_groups (
  id                        UUID PRIMARY KEY,
  tenant_id                 UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  outlet_id                 UUID NOT NULL REFERENCES outlets(id) ON DELETE CASCADE,
  name                      TEXT NOT NULL,
  min_select                SMALLINT NOT NULL DEFAULT 0 CHECK (min_select >= 0),
  max_select                SMALLINT NOT NULL DEFAULT 1 CHECK (max_select >= min_select),
  allow_multiple_per_option BOOLEAN NOT NULL DEFAULT FALSE,
  max_qty_per_option        SMALLINT NOT NULL DEFAULT 1 CHECK (max_qty_per_option >= 1 AND max_qty_per_option <= 20),
  display_order             SMALLINT NOT NULL DEFAULT 1,
  is_active                 BOOLEAN NOT NULL DEFAULT TRUE,
  version                   BIGINT NOT NULL DEFAULT 1,
  created_at                TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at                TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_addon_groups_outlet ON addon_groups(outlet_id, display_order);
CREATE TRIGGER trg_addon_groups_updated_at
  BEFORE UPDATE ON addon_groups FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE addon_items (
  id              UUID PRIMARY KEY,
  tenant_id       UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  outlet_id       UUID NOT NULL REFERENCES outlets(id) ON DELETE CASCADE,
  group_id        UUID NOT NULL REFERENCES addon_groups(id) ON DELETE CASCADE,
  name            TEXT NOT NULL,
  dietary_type    TEXT NOT NULL DEFAULT 'VEG' CHECK (dietary_type IN ('VEG', 'NON_VEG', 'EGG')),
  price_minor     BIGINT NOT NULL DEFAULT 0 CHECK (price_minor >= 0),
  is_default      BOOLEAN NOT NULL DEFAULT FALSE,
  is_available    BOOLEAN NOT NULL DEFAULT TRUE,
  auto_turn_on_at TIMESTAMPTZ,
  is_active       BOOLEAN NOT NULL DEFAULT TRUE,
  display_order   SMALLINT NOT NULL DEFAULT 1,
  version         BIGINT NOT NULL DEFAULT 1,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_addon_items_group ON addon_items(group_id, display_order);
CREATE INDEX idx_addon_items_outlet ON addon_items(outlet_id);
CREATE TRIGGER trg_addon_items_updated_at
  BEFORE UPDATE ON addon_items FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- 4. Outlet-Owned Menu Items (with rich Petpooja / Indian POS attributes)
CREATE TABLE menu_items (
  id                     UUID PRIMARY KEY,
  tenant_id              UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  outlet_id              UUID NOT NULL REFERENCES outlets(id) ON DELETE CASCADE,
  category_id            UUID NOT NULL REFERENCES menu_categories(id) ON DELETE RESTRICT,
  name                   TEXT NOT NULL,
  short_code             TEXT,
  description            TEXT NOT NULL DEFAULT '',
  image_url              TEXT,
  item_type              TEXT NOT NULL DEFAULT 'SINGLE' CHECK (item_type IN ('SINGLE', 'COMBO')),
  item_kind              TEXT NOT NULL DEFAULT 'PREPARED' CHECK (item_kind IN ('PREPARED', 'PACKAGED')),
  dietary_type           TEXT NOT NULL DEFAULT 'VEG' CHECK (dietary_type IN ('VEG', 'NON_VEG', 'EGG')),
  tags                   TEXT[] NOT NULL DEFAULT '{}'::text[],
  order_types            TEXT[] NOT NULL DEFAULT ARRAY['DINE_IN', 'TAKEAWAY', 'DELIVERY']::text[],
  prep_time_min          SMALLINT CHECK (prep_time_min IS NULL OR prep_time_min BETWEEN 0 AND 240),
  allow_decimals         BOOLEAN NOT NULL DEFAULT FALSE,
  unit_label             TEXT NOT NULL DEFAULT 'pcs',
  base_price_minor       BIGINT NOT NULL DEFAULT 0 CHECK (base_price_minor >= 0),
  container_charge_minor BIGINT NOT NULL DEFAULT 0 CHECK (container_charge_minor >= 0),
  container_charge_mode  TEXT NOT NULL DEFAULT 'PER_ITEM' CHECK (container_charge_mode IN ('PER_ITEM', 'FLAT')),
  tax_group_id           UUID REFERENCES tax_groups(id) ON DELETE SET NULL,
  tax_inclusive_override BOOLEAN,
  hsn_sac_code           TEXT,
  kitchen_station        TEXT NOT NULL DEFAULT 'KITCHEN',
  schedule_json          JSONB,
  external_code          TEXT,
  has_variations         BOOLEAN NOT NULL DEFAULT FALSE,
  is_favorite            BOOLEAN NOT NULL DEFAULT FALSE,
  is_discountable        BOOLEAN NOT NULL DEFAULT TRUE,
  is_open_price          BOOLEAN NOT NULL DEFAULT FALSE,
  is_available           BOOLEAN NOT NULL DEFAULT TRUE,
  auto_turn_on_at        TIMESTAMPTZ,
  display_order          SMALLINT NOT NULL DEFAULT 1,
  is_active              BOOLEAN NOT NULL DEFAULT TRUE,
  version                BIGINT NOT NULL DEFAULT 1,
  created_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at             TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_menu_items_outlet_cat ON menu_items(outlet_id, category_id, display_order);
CREATE INDEX idx_menu_items_outlet_short_code ON menu_items(outlet_id, lower(short_code)) WHERE short_code IS NOT NULL;
CREATE TRIGGER trg_menu_items_updated_at
  BEFORE UPDATE ON menu_items FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- 5. Item Variations (first-class sizes/portions with own pricing, overrides, 86)
CREATE TABLE item_variations (
  id                     UUID PRIMARY KEY,
  tenant_id              UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  outlet_id              UUID NOT NULL REFERENCES outlets(id) ON DELETE CASCADE,
  item_id                UUID NOT NULL REFERENCES menu_items(id) ON DELETE CASCADE,
  variation_group_id     UUID REFERENCES variation_groups(id) ON DELETE SET NULL,
  name                   TEXT NOT NULL,
  short_code             TEXT,
  sku                    TEXT,
  price_minor            BIGINT NOT NULL CHECK (price_minor >= 0),
  container_charge_minor BIGINT NOT NULL DEFAULT 0 CHECK (container_charge_minor >= 0),
  tax_group_id           UUID REFERENCES tax_groups(id) ON DELETE SET NULL,
  kitchen_station        TEXT,
  is_default             BOOLEAN NOT NULL DEFAULT FALSE,
  is_available           BOOLEAN NOT NULL DEFAULT TRUE,
  auto_turn_on_at        TIMESTAMPTZ,
  is_active              BOOLEAN NOT NULL DEFAULT TRUE,
  display_order          SMALLINT NOT NULL DEFAULT 1,
  version                BIGINT NOT NULL DEFAULT 1,
  created_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at             TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_item_variations_item ON item_variations(item_id, display_order);
CREATE INDEX idx_item_variations_outlet ON item_variations(outlet_id);
CREATE TRIGGER trg_item_variations_updated_at
  BEFORE UPDATE ON item_variations FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- 6. Add-on Group Attachments (item-level + variation-specific = Petpooja variationallowaddon)
CREATE TABLE item_addon_groups (
  item_id        UUID NOT NULL REFERENCES menu_items(id) ON DELETE CASCADE,
  addon_group_id UUID NOT NULL REFERENCES addon_groups(id) ON DELETE CASCADE,
  tenant_id      UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  display_order  SMALLINT NOT NULL DEFAULT 1,
  PRIMARY KEY (item_id, addon_group_id)
);
CREATE INDEX idx_item_addon_groups_group ON item_addon_groups(addon_group_id);

CREATE TABLE item_variation_addon_groups (
  variation_id   UUID NOT NULL REFERENCES item_variations(id) ON DELETE CASCADE,
  addon_group_id UUID NOT NULL REFERENCES addon_groups(id) ON DELETE CASCADE,
  tenant_id      UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  display_order  SMALLINT NOT NULL DEFAULT 1,
  PRIMARY KEY (variation_id, addon_group_id)
);
CREATE INDEX idx_item_variation_addon_groups_group ON item_variation_addon_groups(addon_group_id);

-- 7. Combo Meals / Slot Definitions
CREATE TABLE combo_groups (
  id            UUID PRIMARY KEY,
  tenant_id     UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  combo_item_id UUID NOT NULL REFERENCES menu_items(id) ON DELETE CASCADE,
  name          TEXT NOT NULL,
  min_select    SMALLINT NOT NULL DEFAULT 1 CHECK (min_select >= 0),
  max_select    SMALLINT NOT NULL DEFAULT 1 CHECK (max_select >= min_select),
  display_order SMALLINT NOT NULL DEFAULT 1
);
CREATE INDEX idx_combo_groups_item ON combo_groups(combo_item_id, display_order);

CREATE TABLE combo_group_items (
  id                UUID PRIMARY KEY,
  tenant_id         UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  combo_group_id    UUID NOT NULL REFERENCES combo_groups(id) ON DELETE CASCADE,
  item_id           UUID NOT NULL REFERENCES menu_items(id) ON DELETE CASCADE,
  variation_id      UUID REFERENCES item_variations(id) ON DELETE SET NULL,
  price_delta_minor BIGINT NOT NULL DEFAULT 0 CHECK (price_delta_minor >= 0),
  is_default        BOOLEAN NOT NULL DEFAULT FALSE,
  display_order     SMALLINT NOT NULL DEFAULT 1
);
CREATE INDEX idx_combo_group_items_group ON combo_group_items(combo_group_id, display_order);

-- 8. Variation-Aware Area & Channel Price Overrides
CREATE TABLE item_price_overrides (
  id           UUID PRIMARY KEY,
  tenant_id    UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  outlet_id    UUID NOT NULL REFERENCES outlets(id) ON DELETE CASCADE,
  item_id      UUID NOT NULL REFERENCES menu_items(id) ON DELETE CASCADE,
  variation_id UUID REFERENCES item_variations(id) ON DELETE CASCADE,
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
    COALESCE(variation_id, '00000000-0000-0000-0000-000000000000'::uuid),
    COALESCE(section_id, '00000000-0000-0000-0000-000000000000'::uuid),
    COALESCE(upper(channel_code), '')
  );
CREATE INDEX idx_item_price_overrides_outlet ON item_price_overrides(outlet_id, item_id);

-- 9. Row-Level Security (RLS)
DO $$
DECLARE
  tbl TEXT;
BEGIN
  FOREACH tbl IN ARRAY ARRAY[
    'menu_categories',
    'variation_groups',
    'variation_group_options',
    'addon_groups',
    'addon_items',
    'menu_items',
    'item_variations',
    'item_addon_groups',
    'item_variation_addon_groups',
    'combo_groups',
    'combo_group_items',
    'item_price_overrides'
  ] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', tbl);
    EXECUTE format(
      'CREATE POLICY %I ON %I USING (current_setting(''app.is_super_admin'', true) = ''true'' OR tenant_id = NULLIF(current_setting(''app.tenant_id'', true), '''')::uuid)',
      tbl || '_isolation',
      tbl
    );
  END LOOP;
END $$;
