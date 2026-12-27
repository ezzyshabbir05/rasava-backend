-- =====================================================================
-- Track 1: Billing & Printer Polish
--   • UPI QR & receipt formatting preferences on outlet_settings
--   • Credit note linkage (original_invoice_id, refund_reason) on invoices
-- =====================================================================

ALTER TABLE outlet_settings
  ADD COLUMN IF NOT EXISTS upi_vpa TEXT
    CHECK (upi_vpa IS NULL OR upi_vpa ~ '^[a-zA-Z0-9.\-_]{2,}@[a-zA-Z]{2,}$'),
  ADD COLUMN IF NOT EXISTS upi_payee_name TEXT,
  ADD COLUMN IF NOT EXISTS receipt_header TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS receipt_footer TEXT NOT NULL DEFAULT 'Thank you! Visit again.',
  ADD COLUMN IF NOT EXISTS print_upi_qr BOOLEAN NOT NULL DEFAULT TRUE,
  ADD COLUMN IF NOT EXISTS auto_print_kot BOOLEAN NOT NULL DEFAULT TRUE,
  ADD COLUMN IF NOT EXISTS auto_print_bill BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE invoices
  ADD COLUMN IF NOT EXISTS original_invoice_id UUID,
  ADD COLUMN IF NOT EXISTS refund_reason TEXT;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'fk_invoices_original_invoice'
  ) THEN
    ALTER TABLE invoices
      ADD CONSTRAINT fk_invoices_original_invoice
      FOREIGN KEY (original_invoice_id, tenant_id, outlet_id)
      REFERENCES invoices(id, tenant_id, outlet_id)
      ON DELETE RESTRICT;
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_invoices_original_invoice
  ON invoices(original_invoice_id)
  WHERE original_invoice_id IS NOT NULL;
