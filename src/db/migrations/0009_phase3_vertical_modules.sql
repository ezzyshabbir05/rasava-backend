-- Phase 3: High-Value Vertical Modules
-- 1. Cloud Kitchen virtual_brands (multi-brand sharing 1 outlet stock pool & KDS)
-- 2. Bar & Cafe happy_hour_rules (time-window dynamic pricing)
-- 3. Liquor State VAT / peg-ml fields on menu_items
-- 4. Bakery / Catering advance order notes & status on orders

CREATE TABLE IF NOT EXISTS virtual_brands (
  id            UUID PRIMARY KEY DEFAULT uuidv7(),
  tenant_id     UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  outlet_id     UUID NOT NULL,
  code          TEXT NOT NULL CHECK (code = upper(btrim(code)) AND char_length(code) >= 2),
  name          TEXT NOT NULL CHECK (char_length(btrim(name)) >= 1),
  channel_codes JSONB NOT NULL DEFAULT '["DELIVERY","TAKEAWAY"]'::jsonb,
  accent_label  TEXT NOT NULL DEFAULT '',
  display_order SMALLINT NOT NULL DEFAULT 1,
  is_active     BOOLEAN NOT NULL DEFAULT true,
  version       BIGINT NOT NULL DEFAULT 1 CHECK (version >= 1),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (outlet_id, code),
  FOREIGN KEY (outlet_id, tenant_id) REFERENCES outlets(id, tenant_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_virtual_brands_outlet
  ON virtual_brands (outlet_id, is_active, display_order);

ALTER TABLE virtual_brands ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS virtual_brands_isolation ON virtual_brands;
CREATE POLICY virtual_brands_isolation ON virtual_brands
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

CREATE TABLE IF NOT EXISTS happy_hour_rules (
  id            UUID PRIMARY KEY DEFAULT uuidv7(),
  tenant_id     UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  outlet_id     UUID NOT NULL,
  name          TEXT NOT NULL CHECK (char_length(btrim(name)) >= 1),
  days_of_week  JSONB NOT NULL DEFAULT '[1,2,3,4,5,6,7]'::jsonb,
  start_time    TEXT NOT NULL CHECK (start_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  end_time      TEXT NOT NULL CHECK (end_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  discount_bps  INTEGER NOT NULL CHECK (discount_bps >= 0 AND discount_bps <= 9000),
  category_ids  JSONB NOT NULL DEFAULT '[]'::jsonb,
  channel_codes JSONB NOT NULL DEFAULT '[]'::jsonb,
  is_active     BOOLEAN NOT NULL DEFAULT true,
  version       BIGINT NOT NULL DEFAULT 1 CHECK (version >= 1),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (outlet_id, tenant_id) REFERENCES outlets(id, tenant_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_happy_hour_rules_outlet
  ON happy_hour_rules (outlet_id, is_active);

ALTER TABLE happy_hour_rules ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS happy_hour_rules_isolation ON happy_hour_rules;
CREATE POLICY happy_hour_rules_isolation ON happy_hour_rules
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

ALTER TABLE menu_items
  ADD COLUMN IF NOT EXISTS tax_regime TEXT NOT NULL DEFAULT 'GST'
    CHECK (tax_regime = ANY (ARRAY['GST'::text, 'STATE_VAT'::text])),
  ADD COLUMN IF NOT EXISTS vat_rate_bps INTEGER NOT NULL DEFAULT 0
    CHECK (vat_rate_bps >= 0 AND vat_rate_bps <= 10000),
  ADD COLUMN IF NOT EXISTS liquor_peg_ml SMALLINT
    CHECK (liquor_peg_ml IS NULL OR (liquor_peg_ml >= 10 AND liquor_peg_ml <= 2000));

ALTER TABLE orders
  ADD COLUMN IF NOT EXISTS virtual_brand_id UUID REFERENCES virtual_brands(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS advance_notes TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS advance_status TEXT NOT NULL DEFAULT 'NONE'
    CHECK (advance_status = ANY (ARRAY['NONE'::text, 'BOOKED'::text, 'READY_FOR_PICKUP'::text, 'FULFILLED'::text, 'CANCELLED'::text]));
