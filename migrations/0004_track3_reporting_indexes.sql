-- =====================================================================
-- Track 3: Head Office Consolidated Analytics & Compliance Indexes
-- =====================================================================

CREATE INDEX IF NOT EXISTS idx_invoices_tenant_active_created
  ON invoices(tenant_id, created_at DESC)
  INCLUDE (outlet_id, grand_total_minor, tax_minor, discount_minor, charges_minor, supply_type)
  WHERE status <> 'CANCELLED';

CREATE INDEX IF NOT EXISTS idx_pos_audit_logs_tenant_action_time
  ON pos_audit_logs(tenant_id, action, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_order_items_outlet_leakage
  ON order_items(outlet_id, created_at DESC)
  WHERE kitchen_status = 'VOID' OR is_complimentary = TRUE;
