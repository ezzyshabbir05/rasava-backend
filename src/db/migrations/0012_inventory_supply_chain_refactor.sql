-- 0012_inventory_supply_chain_refactor.sql
-- Unified Petpooja-aligned Inventory & Supply Chain schema expansion:
-- 1. Outlet ownership_type (INDEPENDENT, COCO, FOFO, FICO, COFO, CENTRAL_KITCHEN)
--    separate from outlets.outlet_type (service format).
-- 2. outlet_settings.inventory_config jsonb (36-control Zod schema).
-- 3. Expanded suppliers, inventory_items, wastage_logs, stock_counts,
--    purchase_orders, stock_ledger, and stock_batches.
-- 4. New tables: inventory_indents (+ items), stock_transfers (+ items),
--    stock_area_balances, raw_material_sales (+ items),
--    raw_material_sale_returns (+ items), stock_conversions (+ lines).

-- =====================================================================
-- 1. Outlets ownership_type
-- =====================================================================
ALTER TABLE outlets
  ADD COLUMN IF NOT EXISTS ownership_type TEXT NOT NULL DEFAULT 'INDEPENDENT';

ALTER TABLE outlets DROP CONSTRAINT IF EXISTS outlets_ownership_type_check;
ALTER TABLE outlets
  ADD CONSTRAINT outlets_ownership_type_check
  CHECK (ownership_type IN ('INDEPENDENT', 'COCO', 'FOFO', 'FICO', 'COFO', 'CENTRAL_KITCHEN'));

-- =====================================================================
-- 2. Outlet settings inventory_config jsonb
-- =====================================================================
ALTER TABLE outlet_settings
  ADD COLUMN IF NOT EXISTS inventory_config JSONB NOT NULL DEFAULT '{}'::jsonb;

-- =====================================================================
-- 3. Suppliers / Third Parties enhancements
-- =====================================================================
ALTER TABLE suppliers
  ADD COLUMN IF NOT EXISTS third_party_type TEXT NOT NULL DEFAULT 'SUPPLIER',
  ADD COLUMN IF NOT EXISTS pan_number TEXT,
  ADD COLUMN IF NOT EXISTS bank_details JSONB,
  ADD COLUMN IF NOT EXISTS lead_time_days SMALLINT NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS credit_limit_minor BIGINT NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS linked_outlet_id UUID;

ALTER TABLE suppliers DROP CONSTRAINT IF EXISTS suppliers_third_party_type_check;
ALTER TABLE suppliers
  ADD CONSTRAINT suppliers_third_party_type_check
  CHECK (third_party_type IN ('SUPPLIER', 'BUYER', 'CENTRAL_KITCHEN', 'FRANCHISE', 'OTHER'));

ALTER TABLE suppliers DROP CONSTRAINT IF EXISTS suppliers_pan_number_check;
ALTER TABLE suppliers
  ADD CONSTRAINT suppliers_pan_number_check
  CHECK (pan_number IS NULL OR pan_number ~ '^[A-Z]{5}[0-9]{4}[A-Z]$');

ALTER TABLE suppliers DROP CONSTRAINT IF EXISTS suppliers_lead_time_days_check;
ALTER TABLE suppliers
  ADD CONSTRAINT suppliers_lead_time_days_check
  CHECK (lead_time_days >= 0 AND lead_time_days <= 365);

ALTER TABLE suppliers DROP CONSTRAINT IF EXISTS suppliers_credit_limit_minor_check;
ALTER TABLE suppliers
  ADD CONSTRAINT suppliers_credit_limit_minor_check
  CHECK (credit_limit_minor >= 0);

ALTER TABLE suppliers DROP CONSTRAINT IF EXISTS suppliers_linked_outlet_id_fkey;
ALTER TABLE suppliers
  ADD CONSTRAINT suppliers_linked_outlet_id_fkey
  FOREIGN KEY (linked_outlet_id, tenant_id)
  REFERENCES outlets(id, tenant_id)
  ON DELETE SET NULL (linked_outlet_id);

-- =====================================================================
-- 4. Inventory items enhancements
-- =====================================================================
ALTER TABLE inventory_items
  ADD COLUMN IF NOT EXISTS barcode TEXT,
  ADD COLUMN IF NOT EXISTS is_sellable_raw BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS department TEXT,
  ADD COLUMN IF NOT EXISTS notes TEXT NOT NULL DEFAULT '';

CREATE UNIQUE INDEX IF NOT EXISTS idx_inventory_items_outlet_barcode
  ON inventory_items(outlet_id, lower(btrim(barcode)))
  WHERE barcode IS NOT NULL AND char_length(btrim(barcode)) > 0 AND is_active = TRUE;

-- =====================================================================
-- 5. Wastage logs enhancements
-- =====================================================================
ALTER TABLE wastage_logs
  ADD COLUMN IF NOT EXISTS wastage_type TEXT NOT NULL DEFAULT 'SPOILAGE',
  ADD COLUMN IF NOT EXISTS batch_id UUID,
  ADD COLUMN IF NOT EXISTS approval_status TEXT NOT NULL DEFAULT 'POSTED',
  ADD COLUMN IF NOT EXISTS approved_by TEXT;

ALTER TABLE wastage_logs DROP CONSTRAINT IF EXISTS wastage_logs_wastage_type_check;
ALTER TABLE wastage_logs
  ADD CONSTRAINT wastage_logs_wastage_type_check
  CHECK (wastage_type IN ('SPOILAGE', 'EXPIRED', 'DAMAGED', 'STAFF_MEAL', 'REMAKE', 'THEFT', 'OTHER'));

ALTER TABLE wastage_logs DROP CONSTRAINT IF EXISTS wastage_logs_approval_status_check;
ALTER TABLE wastage_logs
  ADD CONSTRAINT wastage_logs_approval_status_check
  CHECK (approval_status IN ('POSTED', 'PENDING_APPROVAL', 'REJECTED'));

-- =====================================================================
-- 6. Stock counts enhancements
-- =====================================================================
ALTER TABLE stock_counts
  ADD COLUMN IF NOT EXISTS count_type TEXT NOT NULL DEFAULT 'PHYSICAL_AUDIT',
  ADD COLUMN IF NOT EXISTS approved_by TEXT,
  ADD COLUMN IF NOT EXISTS locked_at TIMESTAMPTZ;

ALTER TABLE stock_counts DROP CONSTRAINT IF EXISTS stock_counts_count_type_check;
ALTER TABLE stock_counts
  ADD CONSTRAINT stock_counts_count_type_check
  CHECK (count_type IN ('OPENING', 'CLOSING', 'PHYSICAL_AUDIT', 'CYCLE'));

ALTER TABLE stock_counts DROP CONSTRAINT IF EXISTS stock_counts_status_check;
ALTER TABLE stock_counts
  ADD CONSTRAINT stock_counts_status_check
  CHECK (status IN ('DRAFT', 'PENDING_APPROVAL', 'POSTED', 'VOIDED'));

-- =====================================================================
-- 7. Extend stock_ledger.movement_type & stock_batches.source_type
-- =====================================================================
ALTER TABLE stock_ledger DROP CONSTRAINT IF EXISTS stock_ledger_movement_type_check;
ALTER TABLE stock_ledger
  ADD CONSTRAINT stock_ledger_movement_type_check
  CHECK (movement_type = ANY (ARRAY[
    'OPENING', 'GRN', 'DIRECT_PURCHASE', 'PURCHASE_RETURN',
    'SALE_DEPLETION', 'REFUND_RESTOCK',
    'PRODUCTION_CONSUME', 'PRODUCTION_OUTPUT', 'PRODUCTION_VOID',
    'TRANSFER_OUT', 'TRANSFER_IN',
    'RM_SALE', 'RM_SALE_RETURN',
    'CONVERSION_OUT', 'CONVERSION_IN',
    'WASTAGE', 'STAFF_MEAL',
    'COUNT_VARIANCE', 'MANUAL_ADJ'
  ]::text[]));

ALTER TABLE stock_batches DROP CONSTRAINT IF EXISTS stock_batches_source_type_check;
ALTER TABLE stock_batches
  ADD CONSTRAINT stock_batches_source_type_check
  CHECK (source_type = ANY (ARRAY[
    'GRN', 'PRODUCTION', 'OPENING', 'TRANSFER', 'CONVERSION', 'RM_SALE_RETURN'
  ]::text[]));

-- =====================================================================
-- 8. Inventory Indents (Raise Request for Purchase / Transfer)
-- =====================================================================
CREATE TABLE IF NOT EXISTS inventory_indents (
  id                UUID PRIMARY KEY DEFAULT uuidv7(),
  tenant_id         UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  outlet_id         UUID NOT NULL,
  indent_number     TEXT NOT NULL,
  request_type      TEXT NOT NULL DEFAULT 'PURCHASE' CHECK (request_type IN ('PURCHASE', 'INTERNAL_TRANSFER')),
  target_outlet_id  UUID,
  status            TEXT NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'SUBMITTED', 'APPROVED', 'REJECTED', 'FULFILLED', 'CANCELLED')),
  needed_by_date    DATE,
  notes             TEXT NOT NULL DEFAULT '',
  requested_by      TEXT NOT NULL DEFAULT '',
  approved_by       TEXT,
  approved_at       TIMESTAMPTZ,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (outlet_id, indent_number),
  UNIQUE (id, tenant_id, outlet_id),
  FOREIGN KEY (outlet_id, tenant_id) REFERENCES outlets(id, tenant_id) ON DELETE CASCADE,
  FOREIGN KEY (target_outlet_id, tenant_id) REFERENCES outlets(id, tenant_id) ON DELETE SET NULL (target_outlet_id)
);

CREATE INDEX IF NOT EXISTS idx_inventory_indents_outlet_created
  ON inventory_indents(outlet_id, created_at DESC);

ALTER TABLE inventory_indents ENABLE ROW LEVEL SECURITY;
ALTER TABLE inventory_indents FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS inventory_indents_isolation ON inventory_indents;
CREATE POLICY inventory_indents_isolation ON inventory_indents
  USING (current_setting('app.is_super_admin', true) = 'true' OR tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (current_setting('app.is_super_admin', true) = 'true' OR tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

DROP TRIGGER IF EXISTS trg_inventory_indents_updated_at ON inventory_indents;
CREATE TRIGGER trg_inventory_indents_updated_at
  BEFORE UPDATE ON inventory_indents
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE IF NOT EXISTS inventory_indent_items (
  id                  UUID PRIMARY KEY DEFAULT uuidv7(),
  tenant_id           UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  outlet_id           UUID NOT NULL,
  indent_id           UUID NOT NULL,
  inventory_item_id   UUID NOT NULL,
  unit_code           TEXT NOT NULL,
  input_qty_th        BIGINT NOT NULL CHECK (input_qty_th > 0),
  base_qty_th         BIGINT NOT NULL CHECK (base_qty_th > 0),
  fulfilled_base_th   BIGINT NOT NULL DEFAULT 0 CHECK (fulfilled_base_th >= 0),
  notes               TEXT NOT NULL DEFAULT '',
  FOREIGN KEY (indent_id, tenant_id, outlet_id) REFERENCES inventory_indents(id, tenant_id, outlet_id) ON DELETE CASCADE,
  FOREIGN KEY (inventory_item_id, tenant_id, outlet_id) REFERENCES inventory_items(id, tenant_id, outlet_id) ON DELETE RESTRICT
);

ALTER TABLE inventory_indent_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE inventory_indent_items FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS inventory_indent_items_isolation ON inventory_indent_items;
CREATE POLICY inventory_indent_items_isolation ON inventory_indent_items
  USING (current_setting('app.is_super_admin', true) = 'true' OR tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (current_setting('app.is_super_admin', true) = 'true' OR tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- =====================================================================
-- 9. Purchase Orders enhancements (indent_id, approval metadata)
-- =====================================================================
ALTER TABLE purchase_orders
  ADD COLUMN IF NOT EXISTS indent_id UUID,
  ADD COLUMN IF NOT EXISTS approved_by TEXT,
  ADD COLUMN IF NOT EXISTS approved_at TIMESTAMPTZ;

ALTER TABLE purchase_orders DROP CONSTRAINT IF EXISTS purchase_orders_status_check;
ALTER TABLE purchase_orders
  ADD CONSTRAINT purchase_orders_status_check
  CHECK (status = ANY (ARRAY['DRAFT', 'APPROVED', 'SENT', 'PARTIAL', 'RECEIVED', 'CANCELLED']::text[]));

ALTER TABLE purchase_orders DROP CONSTRAINT IF EXISTS purchase_orders_indent_id_fkey;
ALTER TABLE purchase_orders
  ADD CONSTRAINT purchase_orders_indent_id_fkey
  FOREIGN KEY (indent_id, tenant_id, outlet_id)
  REFERENCES inventory_indents(id, tenant_id, outlet_id)
  ON DELETE SET NULL (indent_id);

-- =====================================================================
-- 10. Storage Area Balances (for Intra-Outlet Transfers)
-- =====================================================================
CREATE TABLE IF NOT EXISTS stock_area_balances (
  tenant_id           UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  outlet_id           UUID NOT NULL,
  inventory_item_id   UUID NOT NULL,
  storage_area        TEXT NOT NULL CHECK (char_length(btrim(storage_area)) >= 1),
  qty_th              BIGINT NOT NULL DEFAULT 0,
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (outlet_id, inventory_item_id, storage_area),
  FOREIGN KEY (inventory_item_id, tenant_id, outlet_id) REFERENCES inventory_items(id, tenant_id, outlet_id) ON DELETE CASCADE
);

ALTER TABLE stock_area_balances ENABLE ROW LEVEL SECURITY;
ALTER TABLE stock_area_balances FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS stock_area_balances_isolation ON stock_area_balances;
CREATE POLICY stock_area_balances_isolation ON stock_area_balances
  USING (current_setting('app.is_super_admin', true) = 'true' OR tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (current_setting('app.is_super_admin', true) = 'true' OR tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

DROP TRIGGER IF EXISTS trg_stock_area_balances_updated_at ON stock_area_balances;
CREATE TRIGGER trg_stock_area_balances_updated_at
  BEFORE UPDATE ON stock_area_balances
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- =====================================================================
-- 11. Internal Transfers (INTRA_OUTLET & INTER_OUTLET)
-- =====================================================================
CREATE TABLE IF NOT EXISTS stock_transfers (
  id                UUID PRIMARY KEY DEFAULT uuidv7(),
  tenant_id         UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  outlet_id         UUID NOT NULL,
  transfer_number   TEXT NOT NULL,
  transfer_scope    TEXT NOT NULL DEFAULT 'INTRA_OUTLET' CHECK (transfer_scope IN ('INTRA_OUTLET', 'INTER_OUTLET')),
  from_storage_area TEXT,
  to_storage_area   TEXT,
  to_outlet_id      UUID,
  indent_id         UUID,
  status            TEXT NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'IN_TRANSIT', 'RECEIVED', 'CANCELLED')),
  subtotal_minor    BIGINT NOT NULL DEFAULT 0 CHECK (subtotal_minor >= 0),
  markup_minor      BIGINT NOT NULL DEFAULT 0 CHECK (markup_minor >= 0),
  total_minor       BIGINT NOT NULL DEFAULT 0 CHECK (total_minor >= 0),
  notes             TEXT NOT NULL DEFAULT '',
  dispatched_by     TEXT NOT NULL DEFAULT '',
  dispatched_at     TIMESTAMPTZ,
  received_by       TEXT,
  received_at       TIMESTAMPTZ,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (outlet_id, transfer_number),
  UNIQUE (id, tenant_id, outlet_id),
  FOREIGN KEY (outlet_id, tenant_id) REFERENCES outlets(id, tenant_id) ON DELETE CASCADE,
  FOREIGN KEY (to_outlet_id, tenant_id) REFERENCES outlets(id, tenant_id) ON DELETE SET NULL (to_outlet_id)
);

CREATE INDEX IF NOT EXISTS idx_stock_transfers_outlet_created
  ON stock_transfers(outlet_id, created_at DESC);

ALTER TABLE stock_transfers ENABLE ROW LEVEL SECURITY;
ALTER TABLE stock_transfers FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS stock_transfers_isolation ON stock_transfers;
CREATE POLICY stock_transfers_isolation ON stock_transfers
  USING (current_setting('app.is_super_admin', true) = 'true' OR tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (current_setting('app.is_super_admin', true) = 'true' OR tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

DROP TRIGGER IF EXISTS trg_stock_transfers_updated_at ON stock_transfers;
CREATE TRIGGER trg_stock_transfers_updated_at
  BEFORE UPDATE ON stock_transfers
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE IF NOT EXISTS stock_transfer_items (
  id                      UUID PRIMARY KEY DEFAULT uuidv7(),
  tenant_id               UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  outlet_id               UUID NOT NULL,
  transfer_id             UUID NOT NULL,
  inventory_item_id       UUID NOT NULL,
  target_inventory_item_id UUID,
  unit_code               TEXT NOT NULL,
  input_qty_th            BIGINT NOT NULL CHECK (input_qty_th > 0),
  base_qty_th             BIGINT NOT NULL CHECK (base_qty_th > 0),
  received_base_th        BIGINT NOT NULL DEFAULT 0 CHECK (received_base_th >= 0),
  discrepancy_base_th     BIGINT NOT NULL DEFAULT 0,
  unit_cost_mp            BIGINT NOT NULL DEFAULT 0 CHECK (unit_cost_mp >= 0),
  transfer_price_minor    BIGINT NOT NULL DEFAULT 0 CHECK (transfer_price_minor >= 0),
  batch_id                UUID,
  notes                   TEXT NOT NULL DEFAULT '',
  FOREIGN KEY (transfer_id, tenant_id, outlet_id) REFERENCES stock_transfers(id, tenant_id, outlet_id) ON DELETE CASCADE,
  FOREIGN KEY (inventory_item_id, tenant_id, outlet_id) REFERENCES inventory_items(id, tenant_id, outlet_id) ON DELETE RESTRICT
);

ALTER TABLE stock_transfer_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE stock_transfer_items FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS stock_transfer_items_isolation ON stock_transfer_items;
CREATE POLICY stock_transfer_items_isolation ON stock_transfer_items
  USING (current_setting('app.is_super_admin', true) = 'true' OR tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (current_setting('app.is_super_admin', true) = 'true' OR tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- =====================================================================
-- 12. Raw Material Sales & Returns (B2B / Franchise / Third-Party)
-- =====================================================================
CREATE TABLE IF NOT EXISTS raw_material_sales (
  id                    UUID PRIMARY KEY DEFAULT uuidv7(),
  tenant_id             UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  outlet_id             UUID NOT NULL,
  invoice_number        TEXT NOT NULL,
  buyer_id              UUID,
  buyer_name            TEXT NOT NULL DEFAULT '',
  buyer_gstin           TEXT,
  place_of_supply_state TEXT,
  payment_status        TEXT NOT NULL DEFAULT 'UNPAID' CHECK (payment_status IN ('UNPAID', 'PARTIAL', 'PAID')),
  payment_mode          TEXT,
  paid_minor            BIGINT NOT NULL DEFAULT 0 CHECK (paid_minor >= 0),
  subtotal_minor        BIGINT NOT NULL DEFAULT 0 CHECK (subtotal_minor >= 0),
  discount_minor        BIGINT NOT NULL DEFAULT 0 CHECK (discount_minor >= 0),
  tax_minor             BIGINT NOT NULL DEFAULT 0 CHECK (tax_minor >= 0),
  cgst_minor            BIGINT NOT NULL DEFAULT 0 CHECK (cgst_minor >= 0),
  sgst_minor            BIGINT NOT NULL DEFAULT 0 CHECK (sgst_minor >= 0),
  igst_minor            BIGINT NOT NULL DEFAULT 0 CHECK (igst_minor >= 0),
  total_minor           BIGINT NOT NULL DEFAULT 0 CHECK (total_minor >= 0),
  status                TEXT NOT NULL DEFAULT 'POSTED' CHECK (status IN ('POSTED', 'VOIDED')),
  notes                 TEXT NOT NULL DEFAULT '',
  created_by            TEXT NOT NULL DEFAULT '',
  created_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (outlet_id, invoice_number),
  UNIQUE (id, tenant_id, outlet_id),
  FOREIGN KEY (outlet_id, tenant_id) REFERENCES outlets(id, tenant_id) ON DELETE CASCADE,
  FOREIGN KEY (buyer_id, tenant_id) REFERENCES suppliers(id, tenant_id) ON DELETE SET NULL (buyer_id)
);

CREATE INDEX IF NOT EXISTS idx_rm_sales_outlet_created
  ON raw_material_sales(outlet_id, created_at DESC);

ALTER TABLE raw_material_sales ENABLE ROW LEVEL SECURITY;
ALTER TABLE raw_material_sales FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS raw_material_sales_isolation ON raw_material_sales;
CREATE POLICY raw_material_sales_isolation ON raw_material_sales
  USING (current_setting('app.is_super_admin', true) = 'true' OR tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (current_setting('app.is_super_admin', true) = 'true' OR tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

CREATE TABLE IF NOT EXISTS raw_material_sale_items (
  id                UUID PRIMARY KEY DEFAULT uuidv7(),
  tenant_id         UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  outlet_id         UUID NOT NULL,
  sale_id           UUID NOT NULL,
  inventory_item_id UUID NOT NULL,
  batch_id          UUID,
  unit_code         TEXT NOT NULL,
  input_qty_th      BIGINT NOT NULL CHECK (input_qty_th > 0),
  base_qty_th       BIGINT NOT NULL CHECK (base_qty_th > 0),
  unit_price_minor  BIGINT NOT NULL DEFAULT 0 CHECK (unit_price_minor >= 0),
  tax_rate_bps      INTEGER NOT NULL DEFAULT 0 CHECK (tax_rate_bps >= 0 AND tax_rate_bps <= 5000),
  cgst_minor        BIGINT NOT NULL DEFAULT 0 CHECK (cgst_minor >= 0),
  sgst_minor        BIGINT NOT NULL DEFAULT 0 CHECK (sgst_minor >= 0),
  igst_minor        BIGINT NOT NULL DEFAULT 0 CHECK (igst_minor >= 0),
  line_total_minor  BIGINT NOT NULL DEFAULT 0 CHECK (line_total_minor >= 0),
  FOREIGN KEY (sale_id, tenant_id, outlet_id) REFERENCES raw_material_sales(id, tenant_id, outlet_id) ON DELETE CASCADE,
  FOREIGN KEY (inventory_item_id, tenant_id, outlet_id) REFERENCES inventory_items(id, tenant_id, outlet_id) ON DELETE RESTRICT
);

ALTER TABLE raw_material_sale_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE raw_material_sale_items FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS raw_material_sale_items_isolation ON raw_material_sale_items;
CREATE POLICY raw_material_sale_items_isolation ON raw_material_sale_items
  USING (current_setting('app.is_super_admin', true) = 'true' OR tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (current_setting('app.is_super_admin', true) = 'true' OR tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

CREATE TABLE IF NOT EXISTS raw_material_sale_returns (
  id                UUID PRIMARY KEY DEFAULT uuidv7(),
  tenant_id         UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  outlet_id         UUID NOT NULL,
  return_number     TEXT NOT NULL,
  sale_id           UUID,
  buyer_id          UUID,
  restock_mode      TEXT NOT NULL DEFAULT 'RESTOCK' CHECK (restock_mode IN ('RESTOCK', 'WASTE')),
  subtotal_minor    BIGINT NOT NULL DEFAULT 0 CHECK (subtotal_minor >= 0),
  tax_minor         BIGINT NOT NULL DEFAULT 0 CHECK (tax_minor >= 0),
  cgst_minor        BIGINT NOT NULL DEFAULT 0 CHECK (cgst_minor >= 0),
  sgst_minor        BIGINT NOT NULL DEFAULT 0 CHECK (sgst_minor >= 0),
  igst_minor        BIGINT NOT NULL DEFAULT 0 CHECK (igst_minor >= 0),
  total_minor       BIGINT NOT NULL DEFAULT 0 CHECK (total_minor >= 0),
  status            TEXT NOT NULL DEFAULT 'POSTED' CHECK (status IN ('POSTED', 'VOIDED')),
  reason            TEXT NOT NULL DEFAULT '',
  created_by        TEXT NOT NULL DEFAULT '',
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (outlet_id, return_number),
  UNIQUE (id, tenant_id, outlet_id),
  FOREIGN KEY (outlet_id, tenant_id) REFERENCES outlets(id, tenant_id) ON DELETE CASCADE,
  FOREIGN KEY (sale_id, tenant_id, outlet_id) REFERENCES raw_material_sales(id, tenant_id, outlet_id) ON DELETE SET NULL (sale_id),
  FOREIGN KEY (buyer_id, tenant_id) REFERENCES suppliers(id, tenant_id) ON DELETE SET NULL (buyer_id)
);

CREATE INDEX IF NOT EXISTS idx_rm_sale_returns_outlet_created
  ON raw_material_sale_returns(outlet_id, created_at DESC);

ALTER TABLE raw_material_sale_returns ENABLE ROW LEVEL SECURITY;
ALTER TABLE raw_material_sale_returns FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS raw_material_sale_returns_isolation ON raw_material_sale_returns;
CREATE POLICY raw_material_sale_returns_isolation ON raw_material_sale_returns
  USING (current_setting('app.is_super_admin', true) = 'true' OR tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (current_setting('app.is_super_admin', true) = 'true' OR tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

CREATE TABLE IF NOT EXISTS raw_material_sale_return_items (
  id                UUID PRIMARY KEY DEFAULT uuidv7(),
  tenant_id         UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  outlet_id         UUID NOT NULL,
  return_id         UUID NOT NULL,
  inventory_item_id UUID NOT NULL,
  unit_code         TEXT NOT NULL,
  input_qty_th      BIGINT NOT NULL CHECK (input_qty_th > 0),
  base_qty_th       BIGINT NOT NULL CHECK (base_qty_th > 0),
  unit_price_minor  BIGINT NOT NULL DEFAULT 0 CHECK (unit_price_minor >= 0),
  tax_rate_bps      INTEGER NOT NULL DEFAULT 0 CHECK (tax_rate_bps >= 0 AND tax_rate_bps <= 5000),
  tax_minor         BIGINT NOT NULL DEFAULT 0 CHECK (tax_minor >= 0),
  line_total_minor  BIGINT NOT NULL DEFAULT 0 CHECK (line_total_minor >= 0),
  FOREIGN KEY (return_id, tenant_id, outlet_id) REFERENCES raw_material_sale_returns(id, tenant_id, outlet_id) ON DELETE CASCADE,
  FOREIGN KEY (inventory_item_id, tenant_id, outlet_id) REFERENCES inventory_items(id, tenant_id, outlet_id) ON DELETE RESTRICT
);

ALTER TABLE raw_material_sale_return_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE raw_material_sale_return_items FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS raw_material_sale_return_items_isolation ON raw_material_sale_return_items;
CREATE POLICY raw_material_sale_return_items_isolation ON raw_material_sale_return_items
  USING (current_setting('app.is_super_admin', true) = 'true' OR tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (current_setting('app.is_super_admin', true) = 'true' OR tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- =====================================================================
-- 13. Stock Conversions (Bulk <-> Consumption Repack & Yield Process)
-- =====================================================================
CREATE TABLE IF NOT EXISTS stock_conversions (
  id                UUID PRIMARY KEY DEFAULT uuidv7(),
  tenant_id         UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  outlet_id         UUID NOT NULL,
  conversion_number TEXT NOT NULL,
  conversion_type   TEXT NOT NULL DEFAULT 'UNIT_REPACK' CHECK (conversion_type IN ('UNIT_REPACK', 'YIELD_PROCESS')),
  total_input_cost_minor BIGINT NOT NULL DEFAULT 0 CHECK (total_input_cost_minor >= 0),
  yield_loss_bps    INTEGER NOT NULL DEFAULT 0 CHECK (yield_loss_bps >= 0 AND yield_loss_bps <= 10000),
  status            TEXT NOT NULL DEFAULT 'POSTED' CHECK (status IN ('POSTED', 'VOIDED')),
  notes             TEXT NOT NULL DEFAULT '',
  created_by        TEXT NOT NULL DEFAULT '',
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (outlet_id, conversion_number),
  UNIQUE (id, tenant_id, outlet_id),
  FOREIGN KEY (outlet_id, tenant_id) REFERENCES outlets(id, tenant_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_stock_conversions_outlet_created
  ON stock_conversions(outlet_id, created_at DESC);

ALTER TABLE stock_conversions ENABLE ROW LEVEL SECURITY;
ALTER TABLE stock_conversions FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS stock_conversions_isolation ON stock_conversions;
CREATE POLICY stock_conversions_isolation ON stock_conversions
  USING (current_setting('app.is_super_admin', true) = 'true' OR tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (current_setting('app.is_super_admin', true) = 'true' OR tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

CREATE TABLE IF NOT EXISTS stock_conversion_lines (
  id                UUID PRIMARY KEY DEFAULT uuidv7(),
  tenant_id         UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  outlet_id         UUID NOT NULL,
  conversion_id     UUID NOT NULL,
  direction         TEXT NOT NULL CHECK (direction IN ('INPUT', 'OUTPUT')),
  inventory_item_id UUID NOT NULL,
  unit_code         TEXT NOT NULL,
  input_qty_th      BIGINT NOT NULL CHECK (input_qty_th > 0),
  base_qty_th       BIGINT NOT NULL CHECK (base_qty_th > 0),
  cost_share_bps    INTEGER NOT NULL DEFAULT 10000 CHECK (cost_share_bps >= 0 AND cost_share_bps <= 10000),
  allocated_cost_minor BIGINT NOT NULL DEFAULT 0 CHECK (allocated_cost_minor >= 0),
  unit_cost_mp      BIGINT NOT NULL DEFAULT 0 CHECK (unit_cost_mp >= 0),
  batch_id          UUID,
  expiry_date       DATE,
  FOREIGN KEY (conversion_id, tenant_id, outlet_id) REFERENCES stock_conversions(id, tenant_id, outlet_id) ON DELETE CASCADE,
  FOREIGN KEY (inventory_item_id, tenant_id, outlet_id) REFERENCES inventory_items(id, tenant_id, outlet_id) ON DELETE RESTRICT
);

ALTER TABLE stock_conversion_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE stock_conversion_lines FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS stock_conversion_lines_isolation ON stock_conversion_lines;
CREATE POLICY stock_conversion_lines_isolation ON stock_conversion_lines
  USING (current_setting('app.is_super_admin', true) = 'true' OR tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (current_setting('app.is_super_admin', true) = 'true' OR tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
