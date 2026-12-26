-- =====================================================================
-- Rasava POS Cloud — Milestone 2C Forward Migration
-- Offline-first Orders, KOTs, Invoices, Payments, Customers & Khata,
-- Reservations/Waitlist, Idempotent Sync Receipts & POS Audit Logs.
-- All tenant tables enforce PostgreSQL Row-Level Security (RLS).
-- =====================================================================

-- 1. Customers (Khata / Credit accounts synced from Master Station)
CREATE TABLE customers (
  id                   UUID PRIMARY KEY,
  tenant_id            UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  outlet_id            UUID NOT NULL REFERENCES outlets(id) ON DELETE CASCADE,
  display_name         TEXT NOT NULL,
  phone                TEXT NOT NULL,
  email                TEXT,
  gstin                TEXT,
  credit_limit_minor   BIGINT NOT NULL DEFAULT 0 CHECK (credit_limit_minor >= 0),
  credit_balance_minor BIGINT NOT NULL DEFAULT 0,
  is_credit_allowed    BOOLEAN NOT NULL DEFAULT FALSE,
  is_blocked           BOOLEAN NOT NULL DEFAULT FALSE,
  notes                TEXT NOT NULL DEFAULT '',
  created_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at           TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_customers_outlet_phone ON customers(outlet_id, phone);
CREATE TRIGGER trg_customers_updated_at BEFORE UPDATE ON customers FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- 2. Append-only Customer Khata Ledger
CREATE TABLE customer_ledger (
  id              UUID PRIMARY KEY,
  tenant_id       UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  outlet_id       UUID NOT NULL REFERENCES outlets(id) ON DELETE CASCADE,
  customer_id     UUID NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  entry_type      TEXT NOT NULL CHECK (entry_type IN ('DEBIT_SALE', 'CREDIT_PAYMENT', 'ADJUSTMENT')),
  amount_minor    BIGINT NOT NULL,
  reference_id    UUID,
  notes           TEXT NOT NULL DEFAULT '',
  created_by_name TEXT NOT NULL DEFAULT '',
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_customer_ledger_customer ON customer_ledger(customer_id, created_at DESC);

-- 3. Reservations
CREATE TABLE reservations (
  id           UUID PRIMARY KEY,
  tenant_id    UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  outlet_id    UUID NOT NULL REFERENCES outlets(id) ON DELETE CASCADE,
  guest_name   TEXT NOT NULL,
  guest_phone  TEXT NOT NULL DEFAULT '',
  party_size   SMALLINT NOT NULL DEFAULT 2 CHECK (party_size > 0),
  reserved_for TIMESTAMPTZ NOT NULL,
  table_id     UUID,
  status       TEXT NOT NULL DEFAULT 'BOOKED' CHECK (status IN ('BOOKED', 'SEATED', 'COMPLETED', 'CANCELLED', 'NO_SHOW')),
  notes        TEXT NOT NULL DEFAULT '',
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_reservations_outlet_time ON reservations(outlet_id, reserved_for DESC);
CREATE TRIGGER trg_reservations_updated_at BEFORE UPDATE ON reservations FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- 4. Walk-in Waitlist
CREATE TABLE waitlist_entries (
  id              UUID PRIMARY KEY,
  tenant_id       UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  outlet_id       UUID NOT NULL REFERENCES outlets(id) ON DELETE CASCADE,
  guest_name      TEXT NOT NULL,
  guest_phone     TEXT NOT NULL DEFAULT '',
  party_size      SMALLINT NOT NULL DEFAULT 2 CHECK (party_size > 0),
  quoted_wait_min SMALLINT NOT NULL DEFAULT 15 CHECK (quoted_wait_min >= 0),
  table_id        UUID,
  status          TEXT NOT NULL DEFAULT 'WAITING' CHECK (status IN ('WAITING', 'SEATED', 'LEFT', 'CANCELLED')),
  notes           TEXT NOT NULL DEFAULT '',
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_waitlist_outlet_status ON waitlist_entries(outlet_id, status, created_at DESC);
CREATE TRIGGER trg_waitlist_updated_at BEFORE UPDATE ON waitlist_entries FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- 5. Orders (Dine-In, Takeaway, Delivery, Hold/Park)
CREATE TABLE orders (
  id                   UUID PRIMARY KEY,
  tenant_id            UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  outlet_id            UUID NOT NULL REFERENCES outlets(id) ON DELETE CASCADE,
  device_id            UUID,
  order_number         TEXT NOT NULL,
  channel_code         TEXT NOT NULL DEFAULT 'DINE_IN',
  table_id             UUID,
  table_code           TEXT,
  customer_id          UUID,
  guest_name           TEXT NOT NULL DEFAULT '',
  guest_phone          TEXT NOT NULL DEFAULT '',
  delivery_address     TEXT NOT NULL DEFAULT '',
  status               TEXT NOT NULL DEFAULT 'OPEN' CHECK (status IN ('HOLD', 'OPEN', 'BILLED', 'CLOSED', 'CANCELLED')),
  merged_into_order_id UUID,
  discount_minor       BIGINT NOT NULL DEFAULT 0 CHECK (discount_minor >= 0),
  charges_minor        BIGINT NOT NULL DEFAULT 0 CHECK (charges_minor >= 0),
  notes                TEXT NOT NULL DEFAULT '',
  created_by_name      TEXT NOT NULL DEFAULT '',
  created_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at           TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_orders_outlet_status ON orders(outlet_id, status, updated_at DESC);
CREATE TRIGGER trg_orders_updated_at BEFORE UPDATE ON orders FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- 6. Order Items (precision qty_thousandths + snapshot price/tax/modifiers)
CREATE TABLE order_items (
  id               UUID PRIMARY KEY,
  tenant_id        UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  outlet_id        UUID NOT NULL REFERENCES outlets(id) ON DELETE CASCADE,
  order_id         UUID NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  item_id          UUID,
  item_name        TEXT NOT NULL,
  category_name    TEXT NOT NULL DEFAULT '',
  dietary_type     TEXT NOT NULL DEFAULT 'VEG',
  kitchen_station  TEXT NOT NULL DEFAULT 'KITCHEN',
  unit_price_minor BIGINT NOT NULL CHECK (unit_price_minor >= 0),
  qty_thousandths  INTEGER NOT NULL CHECK (qty_thousandths >= 0),
  invoiced_qty_th  INTEGER NOT NULL DEFAULT 0 CHECK (invoiced_qty_th >= 0),
  tax_group_id     UUID,
  tax_rate_bps     INTEGER NOT NULL DEFAULT 0,
  modifiers_json   JSONB NOT NULL DEFAULT '[]'::jsonb,
  note             TEXT NOT NULL DEFAULT '',
  is_complimentary BOOLEAN NOT NULL DEFAULT FALSE,
  kot_status       TEXT NOT NULL DEFAULT 'STAGED' CHECK (kot_status IN ('STAGED', 'PENDING', 'PREPARING', 'READY', 'SERVED', 'VOID')),
  void_reason      TEXT,
  approved_by_name TEXT,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_order_items_order ON order_items(order_id);
CREATE TRIGGER trg_order_items_updated_at BEFORE UPDATE ON order_items FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- 7. KOTs (NEW | ADDON | VOID)
CREATE TABLE kots (
  id              UUID PRIMARY KEY,
  tenant_id       UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  outlet_id       UUID NOT NULL REFERENCES outlets(id) ON DELETE CASCADE,
  order_id        UUID NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  kot_number      TEXT NOT NULL,
  kot_type        TEXT NOT NULL CHECK (kot_type IN ('NEW', 'ADDON', 'VOID')),
  kds_status      TEXT NOT NULL DEFAULT 'PENDING' CHECK (kds_status IN ('PENDING', 'PREPARING', 'READY', 'SERVED', 'VOID')),
  reprint_count   INTEGER NOT NULL DEFAULT 0,
  items_json      JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_by_name TEXT NOT NULL DEFAULT '',
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_kots_outlet_created ON kots(outlet_id, created_at DESC);

-- 8. Invoices (TAX_INVOICE | BILL_OF_SUPPLY | CREDIT_NOTE)
CREATE TABLE invoices (
  id                 UUID PRIMARY KEY,
  tenant_id          UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  outlet_id          UUID NOT NULL REFERENCES outlets(id) ON DELETE CASCADE,
  order_id           UUID NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  invoice_number     TEXT NOT NULL,
  invoice_type       TEXT NOT NULL DEFAULT 'BILL_OF_SUPPLY' CHECK (invoice_type IN ('TAX_INVOICE', 'BILL_OF_SUPPLY', 'CREDIT_NOTE')),
  split_group_id     UUID,
  split_label        TEXT,
  subtotal_minor     BIGINT NOT NULL DEFAULT 0,
  discount_minor     BIGINT NOT NULL DEFAULT 0,
  charges_minor      BIGINT NOT NULL DEFAULT 0,
  tax_minor          BIGINT NOT NULL DEFAULT 0,
  round_off_minor    BIGINT NOT NULL DEFAULT 0,
  grand_total_minor  BIGINT NOT NULL DEFAULT 0,
  paid_minor         BIGINT NOT NULL DEFAULT 0,
  refunded_minor     BIGINT NOT NULL DEFAULT 0,
  tax_breakdown_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  lines_json         JSONB NOT NULL DEFAULT '[]'::jsonb,
  status             TEXT NOT NULL DEFAULT 'UNPAID' CHECK (status IN ('UNPAID', 'PARTIAL', 'PAID', 'CANCELLED')),
  supply_type        TEXT NOT NULL DEFAULT 'B2C' CHECK (supply_type IN ('B2C', 'B2B')),
  buyer_tax_id       TEXT,
  customer_id        UUID,
  reprint_count      INTEGER NOT NULL DEFAULT 0,
  created_by_name    TEXT NOT NULL DEFAULT '',
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (outlet_id, invoice_number)
);
CREATE INDEX idx_invoices_outlet_created ON invoices(outlet_id, created_at DESC);

-- 9. Payments & Refunds
CREATE TABLE payments (
  id              UUID PRIMARY KEY,
  tenant_id       UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  outlet_id       UUID NOT NULL REFERENCES outlets(id) ON DELETE CASCADE,
  invoice_id      UUID NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
  order_id        UUID NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  payment_type    TEXT NOT NULL DEFAULT 'PAYMENT' CHECK (payment_type IN ('PAYMENT', 'REFUND')),
  tender_type     TEXT NOT NULL,
  amount_minor    BIGINT NOT NULL CHECK (amount_minor >= 0),
  tendered_minor  BIGINT,
  tip_minor       BIGINT NOT NULL DEFAULT 0,
  psp_ref         TEXT,
  customer_id     UUID,
  created_by_name TEXT NOT NULL DEFAULT '',
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_payments_invoice ON payments(invoice_id);

-- 10. Idempotent Sync Receipts (FIFO Outbox ACK / Dead-Letter)
CREATE TABLE pos_sync_receipts (
  client_event_id UUID PRIMARY KEY,
  tenant_id       UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  outlet_id       UUID NOT NULL REFERENCES outlets(id) ON DELETE CASCADE,
  device_id       UUID NOT NULL,
  event_type      TEXT NOT NULL,
  status          TEXT NOT NULL CHECK (status IN ('ACK', 'DEAD_LETTER')),
  error_message   TEXT,
  processed_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_pos_sync_receipts_outlet ON pos_sync_receipts(outlet_id, processed_at DESC);

-- 11. POS Operational Audit Logs
CREATE TABLE pos_audit_logs (
  id               UUID PRIMARY KEY,
  tenant_id        UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  outlet_id        UUID NOT NULL REFERENCES outlets(id) ON DELETE CASCADE,
  device_id        UUID,
  action           TEXT NOT NULL,
  entity_type      TEXT NOT NULL,
  entity_id        UUID,
  actor_name       TEXT NOT NULL DEFAULT '',
  approved_by_name TEXT,
  reason           TEXT NOT NULL DEFAULT '',
  metadata_json    JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_pos_audit_logs_outlet ON pos_audit_logs(outlet_id, created_at DESC);

-- =====================================================================
-- Row-Level Security (RLS)
-- =====================================================================
ALTER TABLE customers ENABLE ROW LEVEL SECURITY;
ALTER TABLE customer_ledger ENABLE ROW LEVEL SECURITY;
ALTER TABLE reservations ENABLE ROW LEVEL SECURITY;
ALTER TABLE waitlist_entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE order_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE kots ENABLE ROW LEVEL SECURITY;
ALTER TABLE invoices ENABLE ROW LEVEL SECURITY;
ALTER TABLE payments ENABLE ROW LEVEL SECURITY;
ALTER TABLE pos_sync_receipts ENABLE ROW LEVEL SECURITY;
ALTER TABLE pos_audit_logs ENABLE ROW LEVEL SECURITY;

DO $$
DECLARE
  t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'customers', 'customer_ledger', 'reservations', 'waitlist_entries',
    'orders', 'order_items', 'kots', 'invoices', 'payments',
    'pos_sync_receipts', 'pos_audit_logs'
  ] LOOP
    EXECUTE format(
      'CREATE POLICY %I_isolation ON %I USING (
        current_setting(''app.is_super_admin'', true) = ''true''
        OR tenant_id = NULLIF(current_setting(''app.tenant_id'', true), '''')::uuid
      )', t, t
    );
  END LOOP;
END $$;
