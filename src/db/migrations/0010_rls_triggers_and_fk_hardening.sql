-- 0010_rls_triggers_and_fk_hardening.sql
-- Hardens tables added in migrations 0007..0009 and aligns invoice status CHECK with POS bridge.

-- 1. Enforce FORCE ROW LEVEL SECURITY on tenant tables that only had ENABLE RLS
ALTER TABLE invoice_einvoices FORCE ROW LEVEL SECURITY;
ALTER TABLE terminal_profiles FORCE ROW LEVEL SECURITY;
ALTER TABLE virtual_brands FORCE ROW LEVEL SECURITY;
ALTER TABLE happy_hour_rules FORCE ROW LEVEL SECURITY;

-- 2. Attach updated_at triggers (idempotent via DROP IF EXISTS)
DROP TRIGGER IF EXISTS trg_invoice_einvoices_updated_at ON invoice_einvoices;
CREATE TRIGGER trg_invoice_einvoices_updated_at
  BEFORE UPDATE ON invoice_einvoices
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

DROP TRIGGER IF EXISTS trg_terminal_profiles_updated_at ON terminal_profiles;
CREATE TRIGGER trg_terminal_profiles_updated_at
  BEFORE UPDATE ON terminal_profiles
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

DROP TRIGGER IF EXISTS trg_virtual_brands_updated_at ON virtual_brands;
CREATE TRIGGER trg_virtual_brands_updated_at
  BEFORE UPDATE ON virtual_brands
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

DROP TRIGGER IF EXISTS trg_happy_hour_rules_updated_at ON happy_hour_rules;
CREATE TRIGGER trg_happy_hour_rules_updated_at
  BEFORE UPDATE ON happy_hour_rules
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- 3. Allow 'REFUNDED' on invoices.status for full credit-note refunds (matches POS bridge SQLite v8)
ALTER TABLE invoices DROP CONSTRAINT IF EXISTS invoices_status_check;
ALTER TABLE invoices
  ADD CONSTRAINT invoices_status_check
  CHECK (status = ANY (ARRAY['UNPAID'::text, 'PARTIAL'::text, 'PAID'::text, 'REFUNDED'::text, 'CANCELLED'::text]));

-- 4. Add composite uniqueness needed for cross-tenant-safe foreign keys
ALTER TABLE virtual_brands
  DROP CONSTRAINT IF EXISTS virtual_brands_id_tenant_id_outlet_id_key;
ALTER TABLE virtual_brands
  ADD CONSTRAINT virtual_brands_id_tenant_id_outlet_id_key
  UNIQUE (id, tenant_id, outlet_id);

ALTER TABLE day_end_reports
  DROP CONSTRAINT IF EXISTS day_end_reports_id_tenant_id_outlet_id_key;
ALTER TABLE day_end_reports
  ADD CONSTRAINT day_end_reports_id_tenant_id_outlet_id_key
  UNIQUE (id, tenant_id, outlet_id);
