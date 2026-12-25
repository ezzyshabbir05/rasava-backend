-- =====================================================================
-- Rasava POS Cloud — Clean PostgreSQL 19 Schema (Phase 1)
-- Multi-tenant, India-first, No GST on SaaS billing, Unlimited devices,
-- Strictly 1 active Master Station per outlet, Server-assigned terminal
-- identity, No free trial (new outlets start PENDING_ACTIVATION).
-- =====================================================================

CREATE EXTENSION IF NOT EXISTS citext;

CREATE TYPE user_role AS ENUM (
  'SUPER_ADMIN',
  'SUPPORT_ADMIN',
  'TENANT_OWNER',
  'TENANT_MANAGER',
  'OUTLET_MANAGER',
  'CASHIER'
);

CREATE TYPE license_status AS ENUM (
  'PENDING_ACTIVATION',
  'ACTIVE',
  'GRACE_PERIOD',
  'EXPIRED',
  'SUSPENDED',
  'CANCELLED'
);

CREATE TYPE device_role AS ENUM (
  'MASTER_PC',
  'SECONDARY_PC',
  'CAPTAIN',
  'KDS'
);

CREATE TYPE device_status AS ENUM (
  'ACTIVE',
  'REVOKED',
  'UNLINKED'
);

CREATE TYPE sync_code_status AS ENUM (
  'ACTIVE',
  'USED',
  'EXPIRED',
  'REVOKED'
);

CREATE TYPE billing_cycle AS ENUM (
  'MONTHLY',
  'QUARTERLY',
  'YEARLY',
  'CUSTOM'
);

CREATE OR REPLACE FUNCTION set_updated_at()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- 1. Tenants (Restaurant Brands / Groups)
CREATE TABLE tenants (
  id              UUID PRIMARY KEY,
  code            TEXT UNIQUE NOT NULL,
  legal_name      TEXT NOT NULL,
  display_name    TEXT NOT NULL,
  primary_email   CITEXT NOT NULL,
  primary_phone   TEXT NOT NULL,
  country_code    CHAR(2) NOT NULL DEFAULT 'IN',
  currency_code   CHAR(3) NOT NULL DEFAULT 'INR',
  is_active       BOOLEAN NOT NULL DEFAULT TRUE,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TRIGGER trg_tenants_updated_at BEFORE UPDATE ON tenants FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- 2. Users (Platform Admins + Tenant Owners / Staff)
CREATE TABLE users (
  id              UUID PRIMARY KEY,
  tenant_id       UUID REFERENCES tenants(id) ON DELETE CASCADE,
  email           CITEXT UNIQUE NOT NULL,
  phone           TEXT,
  full_name       TEXT NOT NULL,
  password_hash   TEXT NOT NULL,
  role            user_role NOT NULL,
  is_active       BOOLEAN NOT NULL DEFAULT TRUE,
  last_login_at   TIMESTAMPTZ,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (
    (role IN ('SUPER_ADMIN', 'SUPPORT_ADMIN') AND tenant_id IS NULL)
    OR (role NOT IN ('SUPER_ADMIN', 'SUPPORT_ADMIN') AND tenant_id IS NOT NULL)
  )
);
CREATE INDEX idx_users_tenant_id ON users(tenant_id);
CREATE TRIGGER trg_users_updated_at BEFORE UPDATE ON users FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- 3. Outlets (Physical Branches — India-first optional tax/legal metadata)
CREATE TABLE outlets (
  id                   UUID PRIMARY KEY,
  tenant_id            UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  outlet_code          TEXT NOT NULL,
  trade_name           TEXT NOT NULL,
  legal_name           TEXT NOT NULL,
  gstin                CHAR(15),
  gst_state_code       CHAR(2),
  pan_number           CHAR(10),
  fssai_number         CHAR(14),
  address_line1        TEXT NOT NULL,
  address_line2        TEXT,
  city                 TEXT NOT NULL,
  state_name           TEXT NOT NULL,
  pincode              CHAR(6) NOT NULL,
  phone                TEXT NOT NULL,
  email                CITEXT,
  timezone             TEXT NOT NULL DEFAULT 'Asia/Kolkata',
  financial_year_start SMALLINT NOT NULL DEFAULT 4 CHECK (financial_year_start BETWEEN 1 AND 12),
  day_cutoff_hour      SMALLINT NOT NULL DEFAULT 4 CHECK (day_cutoff_hour BETWEEN 0 AND 12),
  is_active            BOOLEAN NOT NULL DEFAULT TRUE,
  created_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, outlet_code)
);
CREATE INDEX idx_outlets_tenant_id ON outlets(tenant_id);
CREATE INDEX idx_outlets_gstin ON outlets(gstin) WHERE gstin IS NOT NULL;
CREATE TRIGGER trg_outlets_updated_at BEFORE UPDATE ON outlets FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- 4. License Plan Catalog (Flat ₹749 / ₹2,099 / ₹8,299 + 1 free month, No GST, Unlimited devices)
CREATE TABLE license_plans (
  id                UUID PRIMARY KEY,
  code              TEXT UNIQUE NOT NULL,
  name              TEXT NOT NULL,
  description       TEXT NOT NULL DEFAULT '',
  billing_cycle     billing_cycle NOT NULL,
  price_minor       BIGINT NOT NULL CHECK (price_minor >= 0),
  currency_code     CHAR(3) NOT NULL DEFAULT 'INR',
  is_tax_applicable BOOLEAN NOT NULL DEFAULT FALSE,
  gst_rate_bps      INTEGER NOT NULL DEFAULT 0 CHECK (gst_rate_bps >= 0 AND gst_rate_bps <= 5000),
  paid_months       SMALLINT NOT NULL CHECK (paid_months > 0),
  bonus_months      SMALLINT NOT NULL DEFAULT 0 CHECK (bonus_months >= 0),
  grace_days        SMALLINT NOT NULL DEFAULT 7 CHECK (grace_days >= 0),
  features_json     JSONB NOT NULL DEFAULT '{}'::jsonb,
  is_active         BOOLEAN NOT NULL DEFAULT TRUE,
  sort_order        SMALLINT NOT NULL DEFAULT 0,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TRIGGER trg_license_plans_updated_at BEFORE UPDATE ON license_plans FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- 5. Outlet Licenses (1 row per outlet; starts PENDING_ACTIVATION, no free trial)
CREATE TABLE outlet_licenses (
  id                UUID PRIMARY KEY,
  tenant_id         UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  outlet_id         UUID UNIQUE NOT NULL REFERENCES outlets(id) ON DELETE CASCADE,
  plan_id           UUID REFERENCES license_plans(id),
  status            license_status NOT NULL DEFAULT 'PENDING_ACTIVATION',
  starts_at         TIMESTAMPTZ,
  valid_until       TIMESTAMPTZ,
  grace_until       TIMESTAMPTZ,
  license_version   BIGINT NOT NULL DEFAULT 1,
  suspended_reason  TEXT,
  admin_notes       TEXT,
  updated_by        UUID REFERENCES users(id),
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_outlet_licenses_status ON outlet_licenses(status);
CREATE INDEX idx_outlet_licenses_valid_until ON outlet_licenses(valid_until) WHERE valid_until IS NOT NULL;
CREATE TRIGGER trg_outlet_licenses_updated_at BEFORE UPDATE ON outlet_licenses FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- 6. License Transactions (Immutable Ledger / Payment Receipts / Bill of Supply)
CREATE TABLE license_transactions (
  id                 UUID PRIMARY KEY,
  tenant_id          UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  outlet_id          UUID NOT NULL REFERENCES outlets(id) ON DELETE CASCADE,
  outlet_license_id  UUID NOT NULL REFERENCES outlet_licenses(id),
  plan_id            UUID REFERENCES license_plans(id),
  action             TEXT NOT NULL,               -- ACTIVATE | RENEW | EXTEND_DAYS | SUSPEND | REACTIVATE | VOID
  paid_months        SMALLINT NOT NULL DEFAULT 0,
  bonus_months       SMALLINT NOT NULL DEFAULT 0,
  extra_days         INTEGER NOT NULL DEFAULT 0,
  base_amount_minor  BIGINT NOT NULL DEFAULT 0,
  discount_minor     BIGINT NOT NULL DEFAULT 0 CHECK (discount_minor >= 0),
  gst_amount_minor   BIGINT NOT NULL DEFAULT 0,   -- Always 0 while not GST-registered
  total_amount_minor BIGINT NOT NULL DEFAULT 0,
  is_comp            BOOLEAN NOT NULL DEFAULT FALSE,
  payment_mode       TEXT,                        -- UPI | NEFT | IMPS | CARD | CASH | RAZORPAY | ADMIN_COMP
  payment_reference  TEXT,
  receipt_number     TEXT UNIQUE,                 -- RCP-2627-000001
  prev_valid_until   TIMESTAMPTZ,
  new_valid_until    TIMESTAMPTZ,
  notes              TEXT,
  performed_by       UUID REFERENCES users(id),
  is_voided          BOOLEAN NOT NULL DEFAULT FALSE,
  voided_at          TIMESTAMPTZ,
  voided_by          UUID REFERENCES users(id),
  void_reason        TEXT,
  voids_tx_id        UUID REFERENCES license_transactions(id),
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_license_tx_outlet ON license_transactions(outlet_id, created_at DESC);
CREATE UNIQUE INDEX idx_license_tx_unique_payment_ref
  ON license_transactions (upper(payment_reference))
  WHERE payment_reference IS NOT NULL
    AND payment_reference <> ''
    AND is_voided = FALSE
    AND action IN ('ACTIVATE', 'RENEW');

-- 6b. Owner -> Admin Payment / Renewal Requests Queue
CREATE TABLE license_payment_requests (
  id                UUID PRIMARY KEY,
  tenant_id         UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  outlet_id         UUID NOT NULL REFERENCES outlets(id) ON DELETE CASCADE,
  plan_id           UUID NOT NULL REFERENCES license_plans(id),
  requested_by      UUID NOT NULL REFERENCES users(id),
  payment_mode      TEXT NOT NULL,                -- UPI | NEFT | IMPS | CARD | CASH
  payment_reference TEXT NOT NULL,
  amount_minor      BIGINT NOT NULL CHECK (amount_minor >= 0),
  notes             TEXT,
  status            TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'APPROVED', 'REJECTED')),
  reviewed_by       UUID REFERENCES users(id),
  reviewed_at       TIMESTAMPTZ,
  rejection_reason  TEXT,
  license_tx_id     UUID REFERENCES license_transactions(id),
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_payment_req_status ON license_payment_requests(status, created_at DESC);
CREATE INDEX idx_payment_req_outlet ON license_payment_requests(outlet_id, created_at DESC);
CREATE TRIGGER trg_license_payment_requests_updated_at
  BEFORE UPDATE ON license_payment_requests FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- 7. Registered Devices / Terminals (strictly 1 active MASTER_PC per outlet)
CREATE TABLE devices (
  id                 UUID PRIMARY KEY,
  tenant_id          UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  outlet_id          UUID NOT NULL REFERENCES outlets(id) ON DELETE CASCADE,
  device_code        TEXT NOT NULL,
  device_name        TEXT NOT NULL,
  role               device_role NOT NULL,
  status             device_status NOT NULL DEFAULT 'ACTIVE',
  device_pubkey_b64  TEXT NOT NULL,
  hardware_id_hash   TEXT,
  os_info            TEXT,
  app_version        TEXT,
  last_ip            TEXT,
  last_seen_at       TIMESTAMPTZ,
  paired_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  revoked_at         TIMESTAMPTZ,
  revoked_reason     TEXT,
  UNIQUE (outlet_id, device_code)
);
CREATE INDEX idx_devices_outlet ON devices(outlet_id, paired_at DESC);
CREATE UNIQUE INDEX idx_devices_active_pubkey ON devices(device_pubkey_b64) WHERE status = 'ACTIVE';
CREATE UNIQUE INDEX idx_devices_one_active_master_per_outlet ON devices(outlet_id) WHERE role = 'MASTER_PC' AND status = 'ACTIVE';

-- 8. Master Station Sync Codes (Single-use, CSPRNG, SHA-256 hashed, server-assigned identity)
CREATE TABLE sync_codes (
  id                   UUID PRIMARY KEY,
  tenant_id            UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  outlet_id            UUID NOT NULL REFERENCES outlets(id) ON DELETE CASCADE,
  code_hash            TEXT UNIQUE NOT NULL,
  code_masked          TEXT NOT NULL,             -- e.g. ABCD-****-9MPX
  assigned_device_code TEXT NOT NULL,             -- e.g. POS-M-AB12C
  assigned_device_name TEXT NOT NULL,             -- e.g. Main Cash Counter
  is_transfer          BOOLEAN NOT NULL DEFAULT FALSE,
  replaces_device_id   UUID REFERENCES devices(id) ON DELETE SET NULL,
  status               sync_code_status NOT NULL DEFAULT 'ACTIVE',
  expires_at           TIMESTAMPTZ NOT NULL,
  used_at              TIMESTAMPTZ,
  used_by_device       UUID REFERENCES devices(id) ON DELETE SET NULL,
  used_ip              TEXT,
  revoked_at           TIMESTAMPTZ,
  revoked_by           UUID REFERENCES users(id),
  revoked_reason       TEXT,
  created_by           UUID REFERENCES users(id),
  created_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (outlet_id, assigned_device_code)
);
CREATE INDEX idx_sync_codes_outlet ON sync_codes(outlet_id, created_at DESC);
CREATE INDEX idx_sync_codes_active_outlet ON sync_codes(outlet_id, expires_at) WHERE status = 'ACTIVE';

-- 9. Persistent Rate Limiting & Forensic Logs (Pairing + Auth)
CREATE TABLE sync_code_attempts (
  id           UUID PRIMARY KEY,
  ip_address   TEXT NOT NULL,
  code_prefix  TEXT,
  outcome      TEXT NOT NULL,
  outlet_id    UUID,
  attempted_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_sync_attempts_ip_time ON sync_code_attempts(ip_address, attempted_at DESC);
CREATE INDEX idx_sync_attempts_time ON sync_code_attempts(attempted_at DESC);

CREATE TABLE auth_attempts (
  id           UUID PRIMARY KEY,
  action       TEXT NOT NULL,                     -- LOGIN | REGISTER | CHANGE_PASSWORD
  ip_address   TEXT NOT NULL,
  email_hash   TEXT,                              -- SHA-256 hex of lowercased email (no PII)
  outcome      TEXT NOT NULL,
  attempted_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_auth_attempts_ip_time ON auth_attempts(action, ip_address, attempted_at DESC);
CREATE INDEX idx_auth_attempts_time ON auth_attempts(attempted_at DESC);

-- 10. User Refresh Sessions (Rotation + Family Reuse Detection per OWASP)
CREATE TABLE user_sessions (
  id                 UUID PRIMARY KEY,
  user_id            UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  family_id          UUID NOT NULL,
  cookie_scope       TEXT NOT NULL,               -- 'OWNER' | 'ADMIN'
  refresh_token_hash TEXT UNIQUE NOT NULL,
  replaced_by_id     UUID,
  user_agent         TEXT,
  ip_address         TEXT,
  expires_at         TIMESTAMPTZ NOT NULL,
  revoked_at         TIMESTAMPTZ,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_user_sessions_family ON user_sessions(family_id);
CREATE INDEX idx_user_sessions_user ON user_sessions(user_id);

-- 11. Audit Logs (Immutable security & billing event log)
CREATE TABLE audit_logs (
  id            UUID PRIMARY KEY,
  tenant_id     UUID,
  outlet_id     UUID,
  actor_user_id UUID,
  actor_role    TEXT,
  action        TEXT NOT NULL,
  entity_type   TEXT NOT NULL,
  entity_id     UUID,
  metadata_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  ip_address    TEXT,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_audit_logs_created ON audit_logs(created_at DESC);
CREATE INDEX idx_audit_logs_outlet ON audit_logs(outlet_id, created_at DESC) WHERE outlet_id IS NOT NULL;

-- 12. Atomic Receipt Sequences (India FY, gap-free Payment Receipts / Bill of Supply)
CREATE TABLE receipt_sequences (
  fy_code   TEXT PRIMARY KEY,
  last_seq  BIGINT NOT NULL DEFAULT 0
);

-- 13. Idempotency Keys (prevents double-activation / double-renewal on retries)
CREATE TABLE idempotency_keys (
  key             TEXT PRIMARY KEY,
  actor_user_id   UUID,
  endpoint        TEXT NOT NULL,
  request_hash    TEXT NOT NULL,
  response_status SMALLINT NOT NULL,
  response_json   JSONB NOT NULL,
  expires_at      TIMESTAMPTZ NOT NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_idempotency_expires ON idempotency_keys(expires_at);

-- =====================================================================
-- Row-Level Security (RLS) for multi-tenant isolation
-- =====================================================================
ALTER TABLE outlets ENABLE ROW LEVEL SECURITY;
ALTER TABLE outlet_licenses ENABLE ROW LEVEL SECURITY;
ALTER TABLE license_transactions ENABLE ROW LEVEL SECURITY;
ALTER TABLE license_payment_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE sync_codes ENABLE ROW LEVEL SECURITY;
ALTER TABLE devices ENABLE ROW LEVEL SECURITY;

CREATE POLICY outlets_isolation ON outlets
  USING (
    current_setting('app.is_super_admin', true) = 'true'
    OR tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  );

CREATE POLICY outlet_licenses_isolation ON outlet_licenses
  USING (
    current_setting('app.is_super_admin', true) = 'true'
    OR tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  );

CREATE POLICY license_transactions_isolation ON license_transactions
  USING (
    current_setting('app.is_super_admin', true) = 'true'
    OR tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  );

CREATE POLICY license_payment_requests_isolation ON license_payment_requests
  USING (
    current_setting('app.is_super_admin', true) = 'true'
    OR tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  );

CREATE POLICY sync_codes_isolation ON sync_codes
  USING (
    current_setting('app.is_super_admin', true) = 'true'
    OR tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  );

CREATE POLICY devices_isolation ON devices
  USING (
    current_setting('app.is_super_admin', true) = 'true'
    OR tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  );

-- =====================================================================
-- Seed Exact Flat Subscription Plans (No GST, Unlimited Devices)
-- =====================================================================
INSERT INTO license_plans
  (id, code, name, description, billing_cycle, price_minor, is_tax_applicable, gst_rate_bps, paid_months, bonus_months, grace_days, sort_order)
VALUES
  (
    '01940000-0000-7000-8000-000000000001',
    'MONTHLY',
    'Monthly Plan',
    '1 month full outlet access with unlimited devices. Flat pricing, no GST.',
    'MONTHLY',
    74900,
    FALSE,
    0,
    1,
    0,
    7,
    1
  ),
  (
    '01940000-0000-7000-8000-000000000002',
    'QUARTERLY',
    'Quarterly Plan',
    '3 months full outlet access with unlimited devices. Save ₹148 vs monthly.',
    'QUARTERLY',
    209900,
    FALSE,
    0,
    3,
    0,
    7,
    2
  ),
  (
    '01940000-0000-7000-8000-000000000003',
    'YEARLY',
    'Yearly Plan (1 Month Free)',
    '12 paid months + 1 month free = 13 months total with unlimited devices. Best value.',
    'YEARLY',
    829900,
    FALSE,
    0,
    12,
    1,
    7,
    3
  )
ON CONFLICT (code) DO NOTHING;
