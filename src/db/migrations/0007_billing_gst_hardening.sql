-- Phase 5 billing & GST hardening:
-- 1. Bind Z-Close fiscal lock explicitly by z_report_id (immune to offline clock skew)
-- 2. Create decoupled invoice_einvoices table for future IRN / E-Invoicing

ALTER TABLE invoices
  ADD COLUMN IF NOT EXISTS z_report_id UUID REFERENCES day_end_reports(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_invoices_z_report
  ON invoices(z_report_id)
  WHERE z_report_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS invoice_einvoices (
  id             UUID PRIMARY KEY DEFAULT uuidv7(),
  tenant_id      UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  outlet_id      UUID NOT NULL,
  invoice_id     UUID NOT NULL UNIQUE,
  irn            TEXT UNIQUE,
  ack_no         TEXT,
  ack_date       TIMESTAMPTZ,
  signed_invoice TEXT,
  signed_qr_code TEXT,
  status         TEXT NOT NULL DEFAULT 'PENDING'
                 CHECK (status IN ('PENDING', 'GENERATED', 'CANCELLED', 'FAILED')),
  cancel_reason  TEXT,
  cancelled_at   TIMESTAMPTZ,
  last_error     TEXT,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (outlet_id, tenant_id) REFERENCES outlets(id, tenant_id) ON DELETE CASCADE,
  FOREIGN KEY (invoice_id, outlet_id, tenant_id) REFERENCES invoices(id, outlet_id, tenant_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_invoice_einvoices_outlet_status
  ON invoice_einvoices(outlet_id, status);

ALTER TABLE invoice_einvoices ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS invoice_einvoices_isolation ON invoice_einvoices;
CREATE POLICY invoice_einvoices_isolation ON invoice_einvoices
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
