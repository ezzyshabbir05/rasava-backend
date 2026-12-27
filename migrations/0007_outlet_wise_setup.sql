-- =====================================================================
-- Rasava POS — Petpooja-style Outlet-Wise Setup, Formats, Per-Outlet
-- Channels/Tenders, and Flexible Master vs Custom Menu Architecture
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

CREATE TYPE outlet_menu_mode AS ENUM (
  'INHERIT_MASTER',
  'CUSTOM'
);

-- 1. Outlet format, per-outlet setup lifecycle, and flexible menu mode
ALTER TABLE outlets
  ADD COLUMN IF NOT EXISTS outlet_type outlet_type NOT NULL DEFAULT 'DINE_IN',
  ADD COLUMN IF NOT EXISTS menu_mode outlet_menu_mode NOT NULL DEFAULT 'INHERIT_MASTER',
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

-- 2. Flexible Menu Ownership:
--    NULL scope_outlet_id  = Head Office / Master Catalog entry
--    non-NULL scope_outlet_id = Outlet-local item/category (private to that outlet)
ALTER TABLE menu_categories
  ADD COLUMN IF NOT EXISTS scope_outlet_id UUID REFERENCES outlets(id) ON DELETE CASCADE;

ALTER TABLE menu_items
  ADD COLUMN IF NOT EXISTS scope_outlet_id UUID REFERENCES outlets(id) ON DELETE CASCADE;

CREATE INDEX IF NOT EXISTS idx_menu_categories_scope_outlet
  ON menu_categories(tenant_id, scope_outlet_id);

CREATE INDEX IF NOT EXISTS idx_menu_items_scope_outlet
  ON menu_items(tenant_id, scope_outlet_id);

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
