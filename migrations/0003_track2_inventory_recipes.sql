-- =====================================================================
-- Track 2: Inventory, Recipes (BOM), Procurement & COGS
--   • Petpooja-style auto-deduction triggered on Invoice Settle / Closing
--   • Immutable stock_movements ledger for exact audit & variance reports
--   • Multi-tenant & multi-outlet composite foreign keys + strict RLS
-- =====================================================================

ALTER TABLE outlet_sync_cursors
  ADD COLUMN IF NOT EXISTS inventory_version BIGINT NOT NULL DEFAULT 1 CHECK (inventory_version >= 1);

-- Raw Materials / Ingredients (outlet-owned stock)
CREATE TABLE IF NOT EXISTS raw_materials (
  id                               UUID PRIMARY KEY DEFAULT uuidv7(),
  tenant_id                        UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  outlet_id                        UUID NOT NULL,
  sku                              TEXT,
  name                             TEXT NOT NULL CHECK (char_length(btrim(name)) >= 1),
  category                         TEXT NOT NULL DEFAULT 'General',
  base_unit_code                   TEXT NOT NULL CHECK (char_length(btrim(base_unit_code)) >= 1),
  purchase_unit_code               TEXT NOT NULL CHECK (char_length(btrim(purchase_unit_code)) >= 1),
  purchase_to_base_factor_th       BIGINT NOT NULL DEFAULT 1000 CHECK (purchase_to_base_factor_th > 0),
  current_stock_thousandths        BIGINT NOT NULL DEFAULT 0,
  par_level_thousandths            BIGINT NOT NULL DEFAULT 0 CHECK (par_level_thousandths >= 0),
  reorder_level_thousandths        BIGINT NOT NULL DEFAULT 0 CHECK (reorder_level_thousandths >= 0),
  -- Weighted average cost in paise per 1 base unit (scaled x1000 for sub-paisa accuracy on grams/ml)
  avg_unit_cost_milli_paise        BIGINT NOT NULL DEFAULT 0 CHECK (avg_unit_cost_milli_paise >= 0),
  last_purchase_cost_minor         BIGINT NOT NULL DEFAULT 0 CHECK (last_purchase_cost_minor >= 0),
  is_active                        BOOLEAN NOT NULL DEFAULT TRUE,
  version                          BIGINT NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at                       TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at                       TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (id, tenant_id, outlet_id),
  FOREIGN KEY (outlet_id, tenant_id) REFERENCES outlets(id, tenant_id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_raw_materials_outlet_name
  ON raw_materials(outlet_id, lower(name)) WHERE is_active = TRUE;
CREATE INDEX IF NOT EXISTS idx_raw_materials_outlet_cat
  ON raw_materials(outlet_id, category, name) WHERE is_active = TRUE;
CREATE TRIGGER trg_raw_materials_updated_at
  BEFORE UPDATE ON raw_materials FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- Recipes / BOM Headers (linked to exactly one target: item, variation, or addon)
CREATE TABLE IF NOT EXISTS recipes (
  id                         UUID PRIMARY KEY DEFAULT uuidv7(),
  tenant_id                  UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  outlet_id                  UUID NOT NULL,
  menu_item_id               UUID,
  menu_item_variation_id     UUID,
  addon_item_id              UUID,
  yield_quantity_thousandths BIGINT NOT NULL DEFAULT 1000 CHECK (yield_quantity_thousandths > 0),
  notes                      TEXT NOT NULL DEFAULT '',
  is_active                  BOOLEAN NOT NULL DEFAULT TRUE,
  version                    BIGINT NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at                 TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at                 TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (id, tenant_id, outlet_id),
  FOREIGN KEY (outlet_id, tenant_id) REFERENCES outlets(id, tenant_id) ON DELETE CASCADE,
  FOREIGN KEY (menu_item_id, tenant_id, outlet_id) REFERENCES menu_items(id, tenant_id, outlet_id) ON DELETE CASCADE,
  FOREIGN KEY (menu_item_variation_id, tenant_id, outlet_id) REFERENCES menu_item_variations(id, tenant_id, outlet_id) ON DELETE CASCADE,
  CHECK (
    (menu_item_id IS NOT NULL)::int
    + (menu_item_variation_id IS NOT NULL)::int
    + (addon_item_id IS NOT NULL)::int = 1
  )
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_recipes_item_unique
  ON recipes(outlet_id, menu_item_id) WHERE menu_item_id IS NOT NULL AND is_active = TRUE;
CREATE UNIQUE INDEX IF NOT EXISTS idx_recipes_variation_unique
  ON recipes(outlet_id, menu_item_variation_id) WHERE menu_item_variation_id IS NOT NULL AND is_active = TRUE;
CREATE UNIQUE INDEX IF NOT EXISTS idx_recipes_addon_unique
  ON recipes(outlet_id, addon_item_id) WHERE addon_item_id IS NOT NULL AND is_active = TRUE;
CREATE TRIGGER trg_recipes_updated_at
  BEFORE UPDATE ON recipes FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE IF NOT EXISTS recipe_ingredients (
  id                   UUID PRIMARY KEY DEFAULT uuidv7(),
  tenant_id            UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  outlet_id            UUID NOT NULL,
  recipe_id            UUID NOT NULL,
  raw_material_id      UUID NOT NULL,
  quantity_thousandths BIGINT NOT NULL CHECK (quantity_thousandths > 0),
  wastage_pct_bps      INTEGER NOT NULL DEFAULT 0 CHECK (wastage_pct_bps BETWEEN 0 AND 9000),
  UNIQUE (recipe_id, raw_material_id),
  FOREIGN KEY (recipe_id, tenant_id, outlet_id) REFERENCES recipes(id, tenant_id, outlet_id) ON DELETE CASCADE,
  FOREIGN KEY (raw_material_id, tenant_id, outlet_id) REFERENCES raw_materials(id, tenant_id, outlet_id) ON DELETE RESTRICT
);
CREATE INDEX IF NOT EXISTS idx_recipe_ingredients_recipe ON recipe_ingredients(recipe_id);
CREATE INDEX IF NOT EXISTS idx_recipe_ingredients_mat ON recipe_ingredients(raw_material_id);

-- Suppliers (tenant-scoped so multi-outlet brands share vendors)
CREATE TABLE IF NOT EXISTS suppliers (
  id                 UUID PRIMARY KEY DEFAULT uuidv7(),
  tenant_id          UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  name               TEXT NOT NULL CHECK (char_length(btrim(name)) >= 1),
  contact_person     TEXT NOT NULL DEFAULT '',
  phone              TEXT NOT NULL DEFAULT '',
  email              CITEXT,
  gstin              TEXT CHECK (gstin IS NULL OR gstin ~ '^[0-9A-Z]{15}$'),
  address            TEXT NOT NULL DEFAULT '',
  payment_terms_days SMALLINT NOT NULL DEFAULT 0 CHECK (payment_terms_days BETWEEN 0 AND 365),
  is_active          BOOLEAN NOT NULL DEFAULT TRUE,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (id, tenant_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_suppliers_tenant_name
  ON suppliers(tenant_id, lower(name)) WHERE is_active = TRUE;
CREATE TRIGGER trg_suppliers_updated_at
  BEFORE UPDATE ON suppliers FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- Purchase Orders
CREATE TABLE IF NOT EXISTS purchase_orders (
  id              UUID PRIMARY KEY DEFAULT uuidv7(),
  tenant_id       UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  outlet_id       UUID NOT NULL,
  po_number       TEXT NOT NULL,
  supplier_id     UUID NOT NULL,
  status          TEXT NOT NULL DEFAULT 'DRAFT'
                  CHECK (status IN ('DRAFT', 'SENT', 'PARTIAL', 'RECEIVED', 'CANCELLED')),
  expected_date   DATE,
  subtotal_minor  BIGINT NOT NULL DEFAULT 0 CHECK (subtotal_minor >= 0),
  tax_minor       BIGINT NOT NULL DEFAULT 0 CHECK (tax_minor >= 0),
  total_minor     BIGINT NOT NULL DEFAULT 0 CHECK (total_minor >= 0),
  notes           TEXT NOT NULL DEFAULT '',
  created_by_name TEXT NOT NULL DEFAULT '',
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (outlet_id, po_number),
  UNIQUE (id, tenant_id, outlet_id),
  FOREIGN KEY (outlet_id, tenant_id) REFERENCES outlets(id, tenant_id) ON DELETE CASCADE,
  FOREIGN KEY (supplier_id, tenant_id) REFERENCES suppliers(id, tenant_id) ON DELETE RESTRICT
);
CREATE INDEX IF NOT EXISTS idx_purchase_orders_outlet ON purchase_orders(outlet_id, created_at DESC);
CREATE TRIGGER trg_purchase_orders_updated_at
  BEFORE UPDATE ON purchase_orders FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE IF NOT EXISTS purchase_order_items (
  id                   UUID PRIMARY KEY DEFAULT uuidv7(),
  tenant_id            UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  outlet_id            UUID NOT NULL,
  po_id                UUID NOT NULL,
  raw_material_id      UUID NOT NULL,
  quantity_thousandths BIGINT NOT NULL CHECK (quantity_thousandths > 0),
  received_thousandths BIGINT NOT NULL DEFAULT 0 CHECK (received_thousandths >= 0),
  unit_cost_minor      BIGINT NOT NULL DEFAULT 0 CHECK (unit_cost_minor >= 0),
  tax_rate_bps         INTEGER NOT NULL DEFAULT 0 CHECK (tax_rate_bps BETWEEN 0 AND 5000),
  line_total_minor     BIGINT NOT NULL DEFAULT 0 CHECK (line_total_minor >= 0),
  FOREIGN KEY (po_id, tenant_id, outlet_id) REFERENCES purchase_orders(id, tenant_id, outlet_id) ON DELETE CASCADE,
  FOREIGN KEY (raw_material_id, tenant_id, outlet_id) REFERENCES raw_materials(id, tenant_id, outlet_id) ON DELETE RESTRICT
);

-- Goods Receipt Notes (GRN / Purchases)
CREATE TABLE IF NOT EXISTS goods_receipt_notes (
  id              UUID PRIMARY KEY DEFAULT uuidv7(),
  tenant_id       UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  outlet_id       UUID NOT NULL,
  grn_number      TEXT NOT NULL,
  po_id           UUID,
  supplier_id     UUID NOT NULL,
  invoice_ref     TEXT NOT NULL DEFAULT '',
  subtotal_minor  BIGINT NOT NULL DEFAULT 0 CHECK (subtotal_minor >= 0),
  tax_minor       BIGINT NOT NULL DEFAULT 0 CHECK (tax_minor >= 0),
  total_minor     BIGINT NOT NULL DEFAULT 0 CHECK (total_minor >= 0),
  notes           TEXT NOT NULL DEFAULT '',
  received_by     TEXT NOT NULL DEFAULT '',
  received_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (outlet_id, grn_number),
  UNIQUE (id, tenant_id, outlet_id),
  FOREIGN KEY (outlet_id, tenant_id) REFERENCES outlets(id, tenant_id) ON DELETE CASCADE,
  FOREIGN KEY (supplier_id, tenant_id) REFERENCES suppliers(id, tenant_id) ON DELETE RESTRICT,
  FOREIGN KEY (po_id, tenant_id, outlet_id) REFERENCES purchase_orders(id, tenant_id, outlet_id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS idx_grns_outlet_received ON goods_receipt_notes(outlet_id, received_at DESC);

CREATE TABLE IF NOT EXISTS grn_items (
  id                   UUID PRIMARY KEY DEFAULT uuidv7(),
  tenant_id            UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  outlet_id            UUID NOT NULL,
  grn_id               UUID NOT NULL,
  raw_material_id      UUID NOT NULL,
  quantity_thousandths BIGINT NOT NULL CHECK (quantity_thousandths > 0),
  unit_cost_minor      BIGINT NOT NULL DEFAULT 0 CHECK (unit_cost_minor >= 0),
  tax_rate_bps         INTEGER NOT NULL DEFAULT 0 CHECK (tax_rate_bps BETWEEN 0 AND 5000),
  line_total_minor     BIGINT NOT NULL DEFAULT 0 CHECK (line_total_minor >= 0),
  FOREIGN KEY (grn_id, tenant_id, outlet_id) REFERENCES goods_receipt_notes(id, tenant_id, outlet_id) ON DELETE CASCADE,
  FOREIGN KEY (raw_material_id, tenant_id, outlet_id) REFERENCES raw_materials(id, tenant_id, outlet_id) ON DELETE RESTRICT
);

-- Immutable Stock Movement Ledger (Single Source of Truth)
CREATE TABLE IF NOT EXISTS stock_movements (
  id                         UUID PRIMARY KEY DEFAULT uuidv7(),
  tenant_id                  UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  outlet_id                  UUID NOT NULL,
  raw_material_id            UUID NOT NULL,
  movement_type              TEXT NOT NULL CHECK (movement_type IN (
    'PURCHASE_GRN', 'SALE_DEDUCTION', 'REFUND_REVERSAL', 'WASTAGE',
    'STOCK_COUNT_ADJ', 'TRANSFER_IN', 'TRANSFER_OUT', 'MANUAL_ADJ'
  )),
  quantity_delta_thousandths BIGINT NOT NULL,
  cost_minor                 BIGINT NOT NULL DEFAULT 0,
  reference_type             TEXT NOT NULL DEFAULT '',
  reference_id               UUID,
  notes                      TEXT NOT NULL DEFAULT '',
  actor_name                 TEXT NOT NULL DEFAULT '',
  created_at                 TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (outlet_id, tenant_id) REFERENCES outlets(id, tenant_id) ON DELETE CASCADE,
  FOREIGN KEY (raw_material_id, tenant_id, outlet_id) REFERENCES raw_materials(id, tenant_id, outlet_id) ON DELETE RESTRICT
);
CREATE INDEX IF NOT EXISTS idx_stock_movements_outlet_time ON stock_movements(outlet_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_stock_movements_mat_time ON stock_movements(raw_material_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_stock_movements_type_time ON stock_movements(outlet_id, movement_type, created_at DESC);

-- Wastage / Spoilage Logs
CREATE TABLE IF NOT EXISTS wastage_logs (
  id                   UUID PRIMARY KEY DEFAULT uuidv7(),
  tenant_id            UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  outlet_id            UUID NOT NULL,
  raw_material_id      UUID,
  menu_item_id         UUID,
  quantity_thousandths BIGINT NOT NULL CHECK (quantity_thousandths > 0),
  reason               TEXT NOT NULL CHECK (reason IN ('SPOILAGE', 'OVER_PREP', 'DROPPED', 'EXPIRED', 'STAFF_MEAL', 'OTHER')),
  cost_minor           BIGINT NOT NULL DEFAULT 0 CHECK (cost_minor >= 0),
  notes                TEXT NOT NULL DEFAULT '',
  actor_name           TEXT NOT NULL DEFAULT '',
  created_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (outlet_id, tenant_id) REFERENCES outlets(id, tenant_id) ON DELETE CASCADE,
  FOREIGN KEY (raw_material_id, tenant_id, outlet_id) REFERENCES raw_materials(id, tenant_id, outlet_id) ON DELETE RESTRICT,
  CHECK (raw_material_id IS NOT NULL OR menu_item_id IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS idx_wastage_logs_outlet_time ON wastage_logs(outlet_id, created_at DESC);

-- Physical Stock Counts
CREATE TABLE IF NOT EXISTS stock_counts (
  id                  UUID PRIMARY KEY DEFAULT uuidv7(),
  tenant_id           UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  outlet_id           UUID NOT NULL,
  count_number        TEXT NOT NULL,
  status              TEXT NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'POSTED')),
  notes               TEXT NOT NULL DEFAULT '',
  variance_cost_minor BIGINT NOT NULL DEFAULT 0,
  counted_by          TEXT NOT NULL DEFAULT '',
  posted_at           TIMESTAMPTZ,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (outlet_id, count_number),
  UNIQUE (id, tenant_id, outlet_id),
  FOREIGN KEY (outlet_id, tenant_id) REFERENCES outlets(id, tenant_id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS stock_count_items (
  id                       UUID PRIMARY KEY DEFAULT uuidv7(),
  tenant_id                UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  outlet_id                UUID NOT NULL,
  stock_count_id           UUID NOT NULL,
  raw_material_id          UUID NOT NULL,
  system_qty_thousandths   BIGINT NOT NULL,
  counted_qty_thousandths  BIGINT NOT NULL CHECK (counted_qty_thousandths >= 0),
  variance_qty_thousandths BIGINT NOT NULL,
  variance_cost_minor      BIGINT NOT NULL DEFAULT 0,
  FOREIGN KEY (stock_count_id, tenant_id, outlet_id) REFERENCES stock_counts(id, tenant_id, outlet_id) ON DELETE CASCADE,
  FOREIGN KEY (raw_material_id, tenant_id, outlet_id) REFERENCES raw_materials(id, tenant_id, outlet_id) ON DELETE RESTRICT
);

-- Inter-Outlet Stock Transfers
CREATE TABLE IF NOT EXISTS stock_transfers (
  id              UUID PRIMARY KEY DEFAULT uuidv7(),
  tenant_id       UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  transfer_number TEXT NOT NULL,
  from_outlet_id  UUID NOT NULL,
  to_outlet_id    UUID NOT NULL,
  status          TEXT NOT NULL DEFAULT 'DRAFT'
                  CHECK (status IN ('DRAFT', 'DISPATCHED', 'RECEIVED', 'CANCELLED')),
  notes           TEXT NOT NULL DEFAULT '',
  created_by_name TEXT NOT NULL DEFAULT '',
  dispatched_at   TIMESTAMPTZ,
  received_at     TIMESTAMPTZ,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, transfer_number),
  UNIQUE (id, tenant_id),
  FOREIGN KEY (from_outlet_id, tenant_id) REFERENCES outlets(id, tenant_id) ON DELETE CASCADE,
  FOREIGN KEY (to_outlet_id, tenant_id) REFERENCES outlets(id, tenant_id) ON DELETE CASCADE,
  CHECK (from_outlet_id <> to_outlet_id)
);

CREATE TABLE IF NOT EXISTS stock_transfer_items (
  id                   UUID PRIMARY KEY DEFAULT uuidv7(),
  tenant_id            UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  transfer_id          UUID NOT NULL,
  raw_material_id      UUID NOT NULL,
  target_material_id   UUID,
  quantity_thousandths BIGINT NOT NULL CHECK (quantity_thousandths > 0),
  unit_cost_minor      BIGINT NOT NULL DEFAULT 0 CHECK (unit_cost_minor >= 0),
  FOREIGN KEY (transfer_id, tenant_id) REFERENCES stock_transfers(id, tenant_id) ON DELETE CASCADE
);

-- Row-Level Security on all Track 2 tables
DO $$
DECLARE
  tbl TEXT;
BEGIN
  FOREACH tbl IN ARRAY ARRAY[
    'raw_materials', 'recipes', 'recipe_ingredients', 'suppliers',
    'purchase_orders', 'purchase_order_items', 'goods_receipt_notes', 'grn_items',
    'stock_movements', 'wastage_logs', 'stock_counts', 'stock_count_items',
    'stock_transfers', 'stock_transfer_items'
  ] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', tbl);
    EXECUTE format(
      'CREATE POLICY %I ON %I '
      'USING (current_setting(''app.is_super_admin'', true) = ''true'' OR tenant_id = NULLIF(current_setting(''app.tenant_id'', true), '''')::uuid) '
      'WITH CHECK (current_setting(''app.is_super_admin'', true) = ''true'' OR tenant_id = NULLIF(current_setting(''app.tenant_id'', true), '''')::uuid)',
      tbl || '_isolation',
      tbl
    );
  END LOOP;
END $$;
