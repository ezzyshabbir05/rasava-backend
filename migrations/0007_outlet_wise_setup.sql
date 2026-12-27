-- =====================================================================
-- Rasava POS — Outlet-Wise Setup, Formats, Per-Outlet Channels/Tenders,
-- and Hybrid Master-Blueprint / Duplicated Outlet Menu Architecture
-- =====================================================================

CREATE TYPE outlet_type AS ENUM (
  'DINE_IN',
  'QSR',
  'CAFE',
  'CLOUD_KITCHEN',
  'BAR',
  'BAKERY',
  'FOOD_COURT'
);

-- 1. Outlet format & per-outlet setup lifecycle
ALTER TABLE outlets
  ADD COLUMN IF NOT EXISTS outlet_type outlet_type NOT NULL DEFAULT 'DINE_IN',
  ADD COLUMN IF NOT EXISTS setup_completed_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS setup_step SMALLINT NOT NULL DEFAULT 0 CHECK (setup_step BETWEEN 0 AND 4);

-- Backfill existing outlets whose tenant owner already completed the legacy setup wizard
UPDATE outlets o
SET setup_completed_at = now(),
    setup_step = 4
WHERE o.setup_completed_at IS NULL
  AND EXISTS (
    SELECT 1 FROM users u
    WHERE u.tenant_id = o.tenant_id
      AND u.role = 'TENANT_OWNER'
      AND u.setup_completed_at IS NOT NULL
  );

-- 2. Hybrid Menu Ownership (Master Blueprint + Independent Outlet Copies):
--    scope_outlet_id IS NULL     = Head Office Master Menu (blueprint library)
--    scope_outlet_id IS NOT NULL = Outlet-owned editable category/item copy
--    source_*_id                 = Optional lineage back to Master blueprint
ALTER TABLE menu_categories
  ADD COLUMN IF NOT EXISTS scope_outlet_id UUID REFERENCES outlets(id) ON DELETE CASCADE,
  ADD COLUMN IF NOT EXISTS source_category_id UUID REFERENCES menu_categories(id) ON DELETE SET NULL;

ALTER TABLE menu_items
  ADD COLUMN IF NOT EXISTS scope_outlet_id UUID REFERENCES outlets(id) ON DELETE CASCADE,
  ADD COLUMN IF NOT EXISTS source_item_id UUID REFERENCES menu_items(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS is_available BOOLEAN NOT NULL DEFAULT TRUE;

CREATE INDEX IF NOT EXISTS idx_menu_categories_scope_outlet
  ON menu_categories(tenant_id, scope_outlet_id);

CREATE UNIQUE INDEX IF NOT EXISTS uq_menu_categories_outlet_source
  ON menu_categories(scope_outlet_id, source_category_id)
  WHERE scope_outlet_id IS NOT NULL AND source_category_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_menu_items_scope_outlet
  ON menu_items(tenant_id, scope_outlet_id);

CREATE UNIQUE INDEX IF NOT EXISTS uq_menu_items_outlet_source
  ON menu_items(scope_outlet_id, source_item_id)
  WHERE scope_outlet_id IS NOT NULL AND source_item_id IS NOT NULL;

-- Backfill: materialize any legacy shared Master rows into each existing outlet
-- (applying existing outlet_item_overrides directly onto the outlet copy)
DO $$
DECLARE
  o_rec RECORD;
  c_rec RECORD;
  i_rec RECORD;
  new_cat_id UUID;
  new_item_id UUID;
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = 'public' AND table_name = 'outlet_item_overrides'
  ) THEN
    FOR o_rec IN SELECT id, tenant_id FROM outlets LOOP
      FOR c_rec IN
        SELECT * FROM menu_categories
        WHERE tenant_id = o_rec.tenant_id AND scope_outlet_id IS NULL
      LOOP
        SELECT id INTO new_cat_id FROM menu_categories
        WHERE scope_outlet_id = o_rec.id AND source_category_id = c_rec.id
        LIMIT 1;

        IF new_cat_id IS NULL THEN
          new_cat_id := gen_random_uuid();
          INSERT INTO menu_categories
            (id, tenant_id, scope_outlet_id, source_category_id, parent_id, name, description, display_order, is_active, version)
          VALUES
            (new_cat_id, o_rec.tenant_id, o_rec.id, c_rec.id, NULL, c_rec.name, c_rec.description, c_rec.display_order, c_rec.is_active, 1);
        END IF;

        FOR i_rec IN
          SELECT
            mi.*,
            oio.price_minor AS ov_price_minor,
            oio.tax_group_id AS ov_tax_group_id,
            oio.kitchen_station AS ov_kitchen_station,
            oio.is_available AS ov_is_available,
            oio.is_active AS ov_is_active
          FROM menu_items mi
          LEFT JOIN outlet_item_overrides oio
            ON oio.item_id = mi.id AND oio.outlet_id = o_rec.id
          WHERE mi.tenant_id = o_rec.tenant_id
            AND mi.scope_outlet_id IS NULL
            AND mi.category_id = c_rec.id
        LOOP
          SELECT id INTO new_item_id FROM menu_items
          WHERE scope_outlet_id = o_rec.id AND source_item_id = i_rec.id
          LIMIT 1;

          IF new_item_id IS NULL THEN
            new_item_id := gen_random_uuid();
            INSERT INTO menu_items
              (id, tenant_id, scope_outlet_id, source_item_id, category_id, name, short_code, description,
               dietary_type, base_price_minor, container_charge_minor, tax_group_id, hsn_sac_code,
               kitchen_station, modifiers_json, schedule_json, external_code, is_available, is_active, version)
            VALUES
              (new_item_id, o_rec.tenant_id, o_rec.id, i_rec.id, new_cat_id, i_rec.name, i_rec.short_code, i_rec.description,
               i_rec.dietary_type,
               COALESCE(i_rec.ov_price_minor, i_rec.base_price_minor),
               i_rec.container_charge_minor,
               COALESCE(i_rec.ov_tax_group_id, i_rec.tax_group_id),
               i_rec.hsn_sac_code,
               COALESCE(i_rec.ov_kitchen_station, i_rec.kitchen_station),
               i_rec.modifiers_json, i_rec.schedule_json, i_rec.external_code,
               COALESCE(i_rec.ov_is_available, TRUE),
               (i_rec.is_active AND COALESCE(i_rec.ov_is_active, TRUE)),
               1);

            UPDATE item_price_overrides
            SET item_id = new_item_id
            WHERE outlet_id = o_rec.id AND item_id = i_rec.id;
          END IF;
        END LOOP;
      END LOOP;
    END LOOP;

    DROP TABLE outlet_item_overrides;
  END IF;
END $$;

-- 3. Per-outlet Order Channel enable/disable overrides
CREATE TABLE IF NOT EXISTS outlet_order_channels (
  outlet_id     UUID NOT NULL REFERENCES outlets(id) ON DELETE CASCADE,
  channel_code  TEXT NOT NULL,
  tenant_id     UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  is_enabled    BOOLEAN NOT NULL DEFAULT TRUE,
  display_order SMALLINT NOT NULL DEFAULT 1,
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (outlet_id, channel_code)
);
CREATE INDEX IF NOT EXISTS idx_outlet_order_channels_tenant ON outlet_order_channels(tenant_id, outlet_id);
CREATE TRIGGER trg_outlet_order_channels_updated_at
  BEFORE UPDATE ON outlet_order_channels FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- 4. Per-outlet Payment Method enable/disable overrides
CREATE TABLE IF NOT EXISTS outlet_payment_methods (
  outlet_id     UUID NOT NULL REFERENCES outlets(id) ON DELETE CASCADE,
  method_code   TEXT NOT NULL,
  tenant_id     UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  is_enabled    BOOLEAN NOT NULL DEFAULT TRUE,
  display_order SMALLINT NOT NULL DEFAULT 1,
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (outlet_id, method_code)
);
CREATE INDEX IF NOT EXISTS idx_outlet_payment_methods_tenant ON outlet_payment_methods(tenant_id, outlet_id);
CREATE TRIGGER trg_outlet_payment_methods_updated_at
  BEFORE UPDATE ON outlet_payment_methods FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- 5. Backfill per-outlet channels & payment methods from tenant templates
INSERT INTO outlet_order_channels (outlet_id, channel_code, tenant_id, is_enabled, display_order)
SELECT o.id, oc.code, o.tenant_id, oc.is_active, oc.display_order
FROM outlets o
JOIN order_channels oc ON oc.tenant_id = o.tenant_id
ON CONFLICT (outlet_id, channel_code) DO NOTHING;

INSERT INTO outlet_payment_methods (outlet_id, method_code, tenant_id, is_enabled, display_order)
SELECT o.id, pm.code, o.tenant_id, pm.is_active, pm.display_order
FROM outlets o
JOIN payment_methods pm ON pm.tenant_id = o.tenant_id
ON CONFLICT (outlet_id, method_code) DO NOTHING;

-- 6. Row-Level Security
ALTER TABLE outlet_order_channels ENABLE ROW LEVEL SECURITY;
ALTER TABLE outlet_payment_methods ENABLE ROW LEVEL SECURITY;

DO $$
DECLARE
  tbl TEXT;
BEGIN
  FOREACH tbl IN ARRAY ARRAY['outlet_order_channels', 'outlet_payment_methods'] LOOP
    EXECUTE format(
      'CREATE POLICY %I ON %I USING (current_setting(''app.is_super_admin'', true) = ''true'' OR tenant_id = NULLIF(current_setting(''app.tenant_id'', true), '''')::uuid)',
      tbl || '_isolation',
      tbl
    );
  END LOOP;
END $$;
