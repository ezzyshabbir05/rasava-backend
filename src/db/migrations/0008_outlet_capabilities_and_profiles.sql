-- Phase 1: Archetype-Seeded Capability & Adaptive Restaurant Profiles
-- Non-breaking additive migration expanding outlet_type and adding typed operational config,
-- extended order channel rules, category-level coursing, token numbering, and terminal overlays.

-- 1. Expand outlet_type enum (preserves legacy DINE_IN and BAR)
ALTER TYPE outlet_type ADD VALUE IF NOT EXISTS 'FINE_DINING';
ALTER TYPE outlet_type ADD VALUE IF NOT EXISTS 'DHABA_FAMILY';
ALTER TYPE outlet_type ADD VALUE IF NOT EXISTS 'BUFFET';
ALTER TYPE outlet_type ADD VALUE IF NOT EXISTS 'SWEET_SHOP_MITHAI';
ALTER TYPE outlet_type ADD VALUE IF NOT EXISTS 'DESSERT_ICE_CREAM';
ALTER TYPE outlet_type ADD VALUE IF NOT EXISTS 'FOOD_TRUCK_KIOSK';
ALTER TYPE outlet_type ADD VALUE IF NOT EXISTS 'CATERING_BANQUET';

-- 2. Track config schema version on outlets
ALTER TABLE outlets
  ADD COLUMN IF NOT EXISTS config_schema_version SMALLINT NOT NULL DEFAULT 1;

-- 3. Extend outlet_settings with compliance column, KOT copies, and validated workflow JSONB
ALTER TABLE outlet_settings
  ADD COLUMN IF NOT EXISTS specified_premises_18pct BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS kot_copies SMALLINT NOT NULL DEFAULT 1
    CHECK (kot_copies >= 1 AND kot_copies <= 2),
  ADD COLUMN IF NOT EXISTS operational_config JSONB NOT NULL DEFAULT '{}'::jsonb;

-- 4. Expand inventory_mode CHECK to support SIMPLE_STOCK (progressive disclosure)
ALTER TABLE outlet_settings
  DROP CONSTRAINT IF EXISTS outlet_settings_inventory_mode_check;
ALTER TABLE outlet_settings
  ADD CONSTRAINT outlet_settings_inventory_mode_check
  CHECK (inventory_mode = ANY (ARRAY['DISABLED'::text, 'SIMPLE_STOCK'::text, 'TRACKED'::text]));

-- 5. Extend order_channels with MICROS/Toast-style channel-driven rules
ALTER TABLE order_channels
  ADD COLUMN IF NOT EXISTS payment_timing_override TEXT NOT NULL DEFAULT 'INHERIT'
    CHECK (payment_timing_override = ANY (ARRAY['INHERIT'::text, 'PAY_FIRST'::text, 'PAY_LATER'::text])),
  ADD COLUMN IF NOT EXISTS kitchen_handling_hint TEXT NOT NULL DEFAULT 'NONE'
    CHECK (kitchen_handling_hint = ANY (ARRAY['NONE'::text, 'PLATE'::text, 'PACK'::text, 'PICKUP'::text, 'DISPATCH'::text])),
  ADD COLUMN IF NOT EXISTS tax_supply_type TEXT NOT NULL DEFAULT 'RESTAURANT_SERVICE'
    CHECK (tax_supply_type = ANY (ARRAY['RESTAURANT_SERVICE'::text, 'GOODS_RETAIL'::text])),
  ADD COLUMN IF NOT EXISTS auto_apply_packing_charges BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS requires_rider BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS channel_short_prefix TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS allow_discounts BOOLEAN NOT NULL DEFAULT true;

-- 6. Optional per-outlet overrides on outlet_order_channels
ALTER TABLE outlet_order_channels
  ADD COLUMN IF NOT EXISTS display_label TEXT,
  ADD COLUMN IF NOT EXISTS payment_timing_override TEXT
    CHECK (payment_timing_override IS NULL OR payment_timing_override = ANY (ARRAY['INHERIT'::text, 'PAY_FIRST'::text, 'PAY_LATER'::text])),
  ADD COLUMN IF NOT EXISTS auto_apply_packing_charges BOOLEAN,
  ADD COLUMN IF NOT EXISTS allow_discounts BOOLEAN;

-- 7. Toast-style category-level coursing default
ALTER TABLE menu_categories
  ADD COLUMN IF NOT EXISTS default_course_code TEXT;

-- 8. Order-level token, tab, guest count, and advance-order fields
ALTER TABLE orders
  ADD COLUMN IF NOT EXISTS token_number TEXT,
  ADD COLUMN IF NOT EXISTS token_date DATE,
  ADD COLUMN IF NOT EXISTS tab_label TEXT,
  ADD COLUMN IF NOT EXISTS guest_count SMALLINT
    CHECK (guest_count IS NULL OR (guest_count >= 1 AND guest_count <= 500)),
  ADD COLUMN IF NOT EXISTS scheduled_for TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS deposit_minor BIGINT NOT NULL DEFAULT 0
    CHECK (deposit_minor >= 0);

CREATE INDEX IF NOT EXISTS idx_orders_outlet_token_date
  ON orders (outlet_id, token_date, token_number)
  WHERE token_number IS NOT NULL;

-- 9. Line-item coursing & seat tracking fields
ALTER TABLE order_items
  ADD COLUMN IF NOT EXISTS course_code TEXT,
  ADD COLUMN IF NOT EXISTS fire_status TEXT NOT NULL DEFAULT 'IMMEDIATE'
    CHECK (fire_status = ANY (ARRAY['IMMEDIATE'::text, 'HELD'::text, 'FIRED'::text])),
  ADD COLUMN IF NOT EXISTS seat_number SMALLINT
    CHECK (seat_number IS NULL OR (seat_number >= 1 AND seat_number <= 100));

-- 10. Optional per-outlet terminal profiles (Lightspeed-lite hybrid device overlays)
CREATE TABLE IF NOT EXISTS terminal_profiles (
  id                    UUID PRIMARY KEY DEFAULT uuidv7(),
  tenant_id             UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  outlet_id             UUID NOT NULL,
  code                  TEXT NOT NULL CHECK (code = upper(btrim(code)) AND char_length(code) >= 2),
  name                  TEXT NOT NULL CHECK (char_length(btrim(name)) >= 1),
  default_pos_mode      TEXT CHECK (default_pos_mode IS NULL OR default_pos_mode = ANY (ARRAY['TABLES'::text, 'QUICK_ORDER'::text, 'ACTIVE_CHECKS'::text, 'TOKEN_QUEUE'::text, 'DELIVERY_HUB'::text])),
  default_channel_code  TEXT,
  allowed_routes        JSONB NOT NULL DEFAULT '[]'::jsonb,
  allowed_station_codes JSONB NOT NULL DEFAULT '[]'::jsonb,
  pos_density           TEXT CHECK (pos_density IS NULL OR pos_density = ANY (ARRAY['COMPACT_GRID'::text, 'STANDARD'::text, 'VISUAL_CARDS'::text])),
  is_default            BOOLEAN NOT NULL DEFAULT false,
  is_active             BOOLEAN NOT NULL DEFAULT true,
  version               BIGINT NOT NULL DEFAULT 1 CHECK (version >= 1),
  updated_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (outlet_id, code),
  FOREIGN KEY (outlet_id, tenant_id) REFERENCES outlets(id, tenant_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_terminal_profiles_outlet
  ON terminal_profiles (outlet_id, is_active);

ALTER TABLE terminal_profiles ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS terminal_profiles_isolation ON terminal_profiles;
CREATE POLICY terminal_profiles_isolation ON terminal_profiles
  FOR ALL
  TO public
  USING (
    (current_setting('app.is_super_admin'::text, true) = 'true'::text)
    OR (tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid)
  )
  WITH CHECK (
    (current_setting('app.is_super_admin'::text, true) = 'true'::text)
    OR (tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid)
  );
