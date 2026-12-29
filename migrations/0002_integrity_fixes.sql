-- =====================================================================
-- 0002: Cross-Tenant Foreign Keys & Outlet-Scoped Ledger Idempotency
-- =====================================================================

-- Prevent cross-tenant references on stock indents and transfers.
ALTER TABLE stock_indents
  ADD CONSTRAINT fk_stock_indents_from_outlet
    FOREIGN KEY (from_outlet_id, tenant_id) REFERENCES outlets(id, tenant_id) ON DELETE CASCADE,
  ADD CONSTRAINT fk_stock_indents_to_outlet
    FOREIGN KEY (to_outlet_id, tenant_id) REFERENCES outlets(id, tenant_id) ON DELETE CASCADE;

ALTER TABLE stock_transfers
  ADD CONSTRAINT fk_stock_transfers_from_outlet
    FOREIGN KEY (from_outlet_id, tenant_id) REFERENCES outlets(id, tenant_id) ON DELETE CASCADE,
  ADD CONSTRAINT fk_stock_transfers_to_outlet
    FOREIGN KEY (to_outlet_id, tenant_id) REFERENCES outlets(id, tenant_id) ON DELETE CASCADE;

-- Ensure stock_ledger idempotency keys are unique per outlet rather than globally.
ALTER TABLE stock_ledger
  DROP CONSTRAINT IF EXISTS stock_ledger_idempotency_key_key;

CREATE UNIQUE INDEX IF NOT EXISTS idx_stock_ledger_outlet_idempotency
  ON stock_ledger(outlet_id, idempotency_key);
