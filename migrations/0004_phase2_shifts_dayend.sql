-- =====================================================================
-- Rasava POS Cloud — Milestone 2D Forward Migration
-- Cash Shifts (X-Report) & Day-End Z-Reports with reconciliation checksum.
-- Both tables enforce PostgreSQL Row-Level Security (RLS).
-- =====================================================================

CREATE TABLE cash_shifts (
  id                  UUID PRIMARY KEY,
  tenant_id           UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  outlet_id           UUID NOT NULL REFERENCES outlets(id) ON DELETE CASCADE,
  device_id           UUID,
  opened_by_name      TEXT NOT NULL DEFAULT '',
  closed_by_name      TEXT,
  opening_cash_minor  BIGINT NOT NULL DEFAULT 0 CHECK (opening_cash_minor >= 0),
  cash_events_json    JSONB NOT NULL DEFAULT '[]'::jsonb,
  expected_cash_minor BIGINT,
  counted_cash_minor  BIGINT,
  variance_minor      BIGINT,
  status              TEXT NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'CLOSED')),
  opened_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
  closed_at           TIMESTAMPTZ
);
CREATE INDEX idx_cash_shifts_outlet ON cash_shifts(outlet_id, opened_at DESC);

CREATE TABLE day_end_reports (
  id                    UUID PRIMARY KEY,
  tenant_id             UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  outlet_id             UUID NOT NULL REFERENCES outlets(id) ON DELETE CASCADE,
  device_id             UUID,
  business_date         TEXT NOT NULL,
  bill_count            INTEGER NOT NULL DEFAULT 0,
  bill_seq_min          TEXT,
  bill_seq_max          TEXT,
  grand_total_sum_minor BIGINT NOT NULL DEFAULT 0,
  tax_total_minor       BIGINT NOT NULL DEFAULT 0,
  discount_total_minor  BIGINT NOT NULL DEFAULT 0,
  tender_breakdown_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  denomination_json     JSONB NOT NULL DEFAULT '{}'::jsonb,
  expected_cash_minor   BIGINT NOT NULL DEFAULT 0,
  counted_cash_minor    BIGINT NOT NULL DEFAULT 0,
  variance_minor        BIGINT NOT NULL DEFAULT 0,
  closed_by_name        TEXT NOT NULL DEFAULT '',
  created_at            TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_day_end_reports_outlet ON day_end_reports(outlet_id, created_at DESC);

ALTER TABLE cash_shifts ENABLE ROW LEVEL SECURITY;
ALTER TABLE day_end_reports ENABLE ROW LEVEL SECURITY;

CREATE POLICY cash_shifts_isolation ON cash_shifts
  USING (
    current_setting('app.is_super_admin', true) = 'true'
    OR tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  );

CREATE POLICY day_end_reports_isolation ON day_end_reports
  USING (
    current_setting('app.is_super_admin', true) = 'true'
    OR tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  );
