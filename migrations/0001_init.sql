-- =====================================================================
-- Rasava POS Cloud â€” Clean PostgreSQL 19 Schema (Phase 1)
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

-- 3. Outlets (Physical Branches â€” India-first optional tax/legal metadata)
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
  UNIQUE (tenant_id, outlet_code),
  CHECK (char_length(btrim(trade_name)) >= 1),
  CHECK (char_length(btrim(legal_name)) >= 1)
);
CREATE INDEX idx_outlets_tenant_id ON outlets(tenant_id);
CREATE INDEX idx_outlets_gstin ON outlets(gstin) WHERE gstin IS NOT NULL;
CREATE TRIGGER trg_outlets_updated_at BEFORE UPDATE ON outlets FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- 4. License Plan Catalog (Flat â‚¹749 / â‚¹2,099 / â‚¹8,299 + 1 free month, No GST, Unlimited devices)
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

-- 6. Real-World Payment Batches (1 row per UTR/NEFT covering 1 or many outlets)
CREATE TABLE payment_batches (
  id                 UUID PRIMARY KEY,
  tenant_id          UUID REFERENCES tenants(id) ON DELETE SET NULL,
  payment_mode       TEXT CHECK (payment_mode IS NULL OR payment_mode IN ('UPI', 'NEFT', 'IMPS', 'CARD', 'CASH', 'RAZORPAY', 'ADMIN_COMP')),
  payment_reference  TEXT,
  total_amount_minor BIGINT NOT NULL DEFAULT 0 CHECK (total_amount_minor >= 0),
  outlet_count       INTEGER NOT NULL DEFAULT 1 CHECK (outlet_count >= 1),
  notes              TEXT,
  performed_by       UUID REFERENCES users(id),
  is_voided          BOOLEAN NOT NULL DEFAULT FALSE,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX idx_payment_batches_unique_ref
  ON payment_batches (upper(payment_reference))
  WHERE payment_reference IS NOT NULL
    AND payment_reference <> ''
    AND is_voided = FALSE;

-- 6b. License Transactions (Immutable Ledger / Payment Receipts / Bill of Supply)
CREATE TABLE license_transactions (
  id                 UUID PRIMARY KEY,
  tenant_id          UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  outlet_id          UUID NOT NULL REFERENCES outlets(id) ON DELETE CASCADE,
  outlet_license_id  UUID NOT NULL REFERENCES outlet_licenses(id),
  payment_batch_id   UUID REFERENCES payment_batches(id),
  plan_id            UUID REFERENCES license_plans(id),
  action             TEXT NOT NULL CHECK (action IN ('ACTIVATE', 'RENEW', 'EXTEND_DAYS', 'SUSPEND', 'REACTIVATE', 'VOID')),
  paid_months        SMALLINT NOT NULL DEFAULT 0,
  bonus_months       SMALLINT NOT NULL DEFAULT 0,
  extra_days         INTEGER NOT NULL DEFAULT 0,
  base_amount_minor  BIGINT NOT NULL DEFAULT 0,
  discount_minor     BIGINT NOT NULL DEFAULT 0 CHECK (discount_minor >= 0),
  gst_amount_minor   BIGINT NOT NULL DEFAULT 0,   -- Always 0 while not GST-registered
  total_amount_minor BIGINT NOT NULL DEFAULT 0,
  is_comp            BOOLEAN NOT NULL DEFAULT FALSE,
  payment_mode       TEXT CHECK (payment_mode IS NULL OR payment_mode IN ('UPI', 'NEFT', 'IMPS', 'CARD', 'CASH', 'RAZORPAY', 'ADMIN_COMP')),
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
CREATE INDEX idx_license_tx_batch ON license_transactions(payment_batch_id) WHERE payment_batch_id IS NOT NULL;

-- 6c. Owner -> Admin Payment / Renewal Requests Queue
CREATE TABLE license_payment_requests (
  id                UUID PRIMARY KEY,
  tenant_id         UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  outlet_id         UUID NOT NULL REFERENCES outlets(id) ON DELETE CASCADE,
  plan_id           UUID NOT NULL REFERENCES license_plans(id),
  requested_by      UUID NOT NULL REFERENCES users(id),
  payment_mode      TEXT NOT NULL CHECK (payment_mode IN ('UPI', 'NEFT', 'IMPS', 'CARD', 'CASH')),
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
CREATE UNIQUE INDEX idx_payment_req_unique_pending_ref
  ON license_payment_requests (upper(payment_reference))
  WHERE status = 'PENDING';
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

-- 7b. Decoupled Device Credentials (Opaque SHA-256 hashed rotating tokens + grace window)
CREATE TABLE device_tokens (
  device_id              UUID PRIMARY KEY REFERENCES devices(id) ON DELETE CASCADE,
  token_hash             TEXT UNIQUE NOT NULL,
  prev_token_hash        TEXT UNIQUE,
  prev_token_grace_until TIMESTAMPTZ,
  rotated_at             TIMESTAMPTZ NOT NULL DEFAULT now()
);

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
CREATE INDEX idx_auth_attempts_ip_email_time ON auth_attempts(action, ip_address, email_hash, attempted_at DESC);
CREATE INDEX idx_auth_attempts_time ON auth_attempts(attempted_at DESC);

-- 10. User Refresh Sessions (Multi-device Rotation + Grace Window + Reuse Detection)
CREATE TABLE user_sessions (
  id                 UUID PRIMARY KEY,
  user_id            UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  family_id          UUID NOT NULL,
  refresh_token_hash TEXT UNIQUE NOT NULL,
  replaced_by_id     UUID,
  user_agent         TEXT,
  ip_address         TEXT,
  expires_at         TIMESTAMPTZ NOT NULL,
  revoked_at         TIMESTAMPTZ,
  last_used_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_user_sessions_family ON user_sessions(family_id);
CREATE INDEX idx_user_sessions_user ON user_sessions(user_id);
CREATE INDEX idx_user_sessions_active ON user_sessions(user_id, family_id) WHERE revoked_at IS NULL;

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
    '3 months full outlet access with unlimited devices. Save â‚¹148 vs monthly.',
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

-- =====================================================================
-- Rasava POS Cloud â€” Phase 2A Forward Migration
-- Staff & PIN RBAC, Outlet Billing Settings, Flexible Tax Groups,
-- Reference Tables, Print Profiles/Printers, Cooking Presets & Sync Cursors.
-- =====================================================================

-- 1. Per-Outlet Monotonic Sync Cursors (Delta Pull Triggered by SSE)
CREATE TABLE outlet_sync_cursors (
  outlet_id        UUID PRIMARY KEY REFERENCES outlets(id) ON DELETE CASCADE,
  tenant_id        UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  settings_version BIGINT NOT NULL DEFAULT 1,
  staff_version    BIGINT NOT NULL DEFAULT 1,
  catalog_version  BIGINT NOT NULL DEFAULT 1,
  tables_version   BIGINT NOT NULL DEFAULT 1,
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TRIGGER trg_outlet_sync_cursors_updated_at
  BEFORE UPDATE ON outlet_sync_cursors FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- 2. Outlet Billing & Operational Settings (Decoupled from legal `outlets` row)
CREATE TABLE outlet_settings (
  outlet_id                          UUID PRIMARY KEY REFERENCES outlets(id) ON DELETE CASCADE,
  tenant_id                          UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  gst_registration_type              TEXT NOT NULL DEFAULT 'UNREGISTERED'
                                     CHECK (gst_registration_type IN ('REGULAR', 'COMPOSITION', 'UNREGISTERED')),
  tax_pricing_mode                   TEXT NOT NULL DEFAULT 'EXCLUSIVE'
                                     CHECK (tax_pricing_mode IN ('INCLUSIVE', 'EXCLUSIVE')),
  round_off_mode                     TEXT NOT NULL DEFAULT 'NEAREST_WHOLE'
                                     CHECK (round_off_mode IN ('NEAREST_WHOLE', 'NEAREST_HALF', 'NONE')),
  discount_base                      TEXT NOT NULL DEFAULT 'PRE_TAX'
                                     CHECK (discount_base IN ('PRE_TAX', 'POST_TAX')),
  invoice_number_template            TEXT NOT NULL DEFAULT 'INV/{FY}/{SEQ:5}',
  kot_prefix                         TEXT NOT NULL DEFAULT 'K',
  kot_daily_reset                    BOOLEAN NOT NULL DEFAULT TRUE,
  session_ttl_hours                  SMALLINT NOT NULL DEFAULT 12 CHECK (session_ttl_hours BETWEEN 1 AND 72),
  kds_warning_min                    SMALLINT NOT NULL DEFAULT 10 CHECK (kds_warning_min BETWEEN 1 AND 120),
  kds_overdue_min                    SMALLINT NOT NULL DEFAULT 20 CHECK (kds_overdue_min BETWEEN 1 AND 180),
  default_credit_term_days           SMALLINT NOT NULL DEFAULT 7 CHECK (default_credit_term_days BETWEEN 0 AND 365),
  block_overdue_credit               BOOLEAN NOT NULL DEFAULT FALSE,
  require_manager_pin_for_cancel     BOOLEAN NOT NULL DEFAULT TRUE,
  require_manager_pin_for_reprint    BOOLEAN NOT NULL DEFAULT FALSE,
  require_manager_pin_for_discount_bps INTEGER NOT NULL DEFAULT 1000 CHECK (require_manager_pin_for_discount_bps BETWEEN 0 AND 10000),
  version                            BIGINT NOT NULL DEFAULT 1,
  updated_at                         TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (char_length(invoice_number_template) BETWEEN 4 AND 24)
);
CREATE TRIGGER trg_outlet_settings_updated_at
  BEFORE UPDATE ON outlet_settings FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- 3. Flexible Tax Groups (supports CGST+SGST, IGST, State VAT for Liquor, Cess)
CREATE TABLE tax_groups (
  id              UUID PRIMARY KEY,
  tenant_id       UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  name            TEXT NOT NULL,
  tax_regime      TEXT NOT NULL DEFAULT 'GST' CHECK (tax_regime IN ('GST', 'VAT', 'EXEMPT', 'CUSTOM')),
  components_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  is_inclusive    BOOLEAN NOT NULL DEFAULT FALSE,
  is_default      BOOLEAN NOT NULL DEFAULT FALSE,
  is_active       BOOLEAN NOT NULL DEFAULT TRUE,
  version         BIGINT NOT NULL DEFAULT 1,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, name)
);
CREATE TRIGGER trg_tax_groups_updated_at
  BEFORE UPDATE ON tax_groups FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- 4. Order Channels (Dine-In, Takeaway, Delivery)
CREATE TABLE order_channels (
  id               UUID PRIMARY KEY,
  tenant_id        UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  code             TEXT NOT NULL,
  label            TEXT NOT NULL,
  requires_table   BOOLEAN NOT NULL DEFAULT FALSE,
  requires_address BOOLEAN NOT NULL DEFAULT FALSE,
  requires_phone   BOOLEAN NOT NULL DEFAULT FALSE,
  is_active        BOOLEAN NOT NULL DEFAULT TRUE,
  display_order    SMALLINT NOT NULL DEFAULT 0,
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, code)
);

-- 5. Additional Charges (Service Charge, Packaging / Container Charge)
CREATE TABLE additional_charges (
  id                    UUID PRIMARY KEY,
  tenant_id             UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  outlet_id             UUID REFERENCES outlets(id) ON DELETE CASCADE,
  code                  TEXT NOT NULL,
  name                  TEXT NOT NULL,
  calc_mode             TEXT NOT NULL CHECK (calc_mode IN ('FIXED', 'PERCENT_SUBTOTAL')),
  value_minor_or_bps    BIGINT NOT NULL CHECK (value_minor_or_bps >= 0),
  tax_group_id          UUID REFERENCES tax_groups(id) ON DELETE SET NULL,
  applies_channels_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  is_default_enabled    BOOLEAN NOT NULL DEFAULT FALSE,
  is_active             BOOLEAN NOT NULL DEFAULT TRUE,
  version               BIGINT NOT NULL DEFAULT 1,
  updated_at            TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 6. Payment Methods
CREATE TABLE payment_methods (
  id                 UUID PRIMARY KEY,
  tenant_id          UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  code               TEXT NOT NULL,
  name               TEXT NOT NULL,
  is_credit          BOOLEAN NOT NULL DEFAULT FALSE,
  requires_reference BOOLEAN NOT NULL DEFAULT FALSE,
  requires_customer  BOOLEAN NOT NULL DEFAULT FALSE,
  is_active          BOOLEAN NOT NULL DEFAULT TRUE,
  display_order      SMALLINT NOT NULL DEFAULT 0,
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, code)
);

-- 7. Kitchen Stations (Tandoor, Main Kitchen, Bar, Desserts)
CREATE TABLE kitchen_stations (
  id            UUID PRIMARY KEY,
  tenant_id     UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  outlet_id     UUID NOT NULL REFERENCES outlets(id) ON DELETE CASCADE,
  code          TEXT NOT NULL,
  name          TEXT NOT NULL,
  display_order SMALLINT NOT NULL DEFAULT 0,
  is_active     BOOLEAN NOT NULL DEFAULT TRUE,
  version       BIGINT NOT NULL DEFAULT 1,
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (outlet_id, code)
);

-- 8. Cancellation Reasons & Cooking Instruction Presets (Jain, Less Spicy, etc.)
CREATE TABLE cancellation_reasons (
  id            UUID PRIMARY KEY,
  tenant_id     UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  reason        TEXT NOT NULL,
  display_order SMALLINT NOT NULL DEFAULT 0,
  is_active     BOOLEAN NOT NULL DEFAULT TRUE,
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, reason)
);

CREATE TABLE cooking_instruction_presets (
  id            UUID PRIMARY KEY,
  tenant_id     UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  outlet_id     UUID REFERENCES outlets(id) ON DELETE CASCADE,
  label         TEXT NOT NULL,
  display_order SMALLINT NOT NULL DEFAULT 0,
  is_active     BOOLEAN NOT NULL DEFAULT TRUE,
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 9. Print Profiles & Printers (Fallback printer + cash drawer pulse)
CREATE TABLE print_profiles (
  id                    UUID PRIMARY KEY,
  tenant_id             UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  outlet_id             UUID NOT NULL REFERENCES outlets(id) ON DELETE CASCADE,
  target                TEXT NOT NULL CHECK (target IN ('BILL', 'KOT', 'CANCEL_KOT')),
  receipt_layout        TEXT NOT NULL DEFAULT 'standard' CHECK (receipt_layout IN ('standard', 'minimal', 'compact', 'fine_dining')),
  paper_width_mm        SMALLINT NOT NULL DEFAULT 80 CHECK (paper_width_mm IN (58, 80)),
  paper_chars_per_line  SMALLINT NOT NULL DEFAULT 42 CHECK (paper_chars_per_line BETWEEN 24 AND 64),
  header_text           TEXT NOT NULL DEFAULT '',
  footer_text           TEXT NOT NULL DEFAULT 'Thank you for dining with us!',
  show_tax_breakdown    BOOLEAN NOT NULL DEFAULT TRUE,
  show_customer_details BOOLEAN NOT NULL DEFAULT TRUE,
  show_kot_item_prices  BOOLEAN NOT NULL DEFAULT FALSE,
  auto_print            BOOLEAN NOT NULL DEFAULT TRUE,
  copies                SMALLINT NOT NULL DEFAULT 1 CHECK (copies BETWEEN 1 AND 5),
  updated_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (outlet_id, target)
);

CREATE TABLE printers (
  id                  UUID PRIMARY KEY,
  tenant_id           UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  outlet_id           UUID NOT NULL REFERENCES outlets(id) ON DELETE CASCADE,
  name                TEXT NOT NULL,
  transport           TEXT NOT NULL CHECK (transport IN ('TCP_9100', 'OS_SYSTEM')),
  ip_address          TEXT,
  port                INTEGER,
  os_printer_name     TEXT,
  paper_spec          TEXT NOT NULL DEFAULT '80mm',
  print_profile_id    UUID REFERENCES print_profiles(id) ON DELETE SET NULL,
  stations_json       JSONB NOT NULL DEFAULT '[]'::jsonb,
  fallback_printer_id UUID REFERENCES printers(id) ON DELETE SET NULL,
  opens_cash_drawer   BOOLEAN NOT NULL DEFAULT FALSE,
  is_active           BOOLEAN NOT NULL DEFAULT TRUE,
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 10. POS Roles & Staff Profiles (Decoupled from cloud email/password `users`)
CREATE TABLE roles (
  id               UUID PRIMARY KEY,
  tenant_id        UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  name             TEXT NOT NULL,
  description      TEXT NOT NULL DEFAULT '',
  is_system        BOOLEAN NOT NULL DEFAULT FALSE,
  is_super_role    BOOLEAN NOT NULL DEFAULT FALSE,
  permissions_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  max_discount_pct NUMERIC(5,2) NOT NULL DEFAULT 0 CHECK (max_discount_pct BETWEEN 0 AND 100),
  max_void_minor   BIGINT NOT NULL DEFAULT 0 CHECK (max_void_minor >= 0),
  version          BIGINT NOT NULL DEFAULT 1,
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, name)
);

CREATE TABLE staff_profiles (
  id                      UUID PRIMARY KEY,
  tenant_id               UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  username                CITEXT NOT NULL,
  full_name               TEXT NOT NULL,
  phone                   TEXT,
  role_id                 UUID NOT NULL REFERENCES roles(id),
  password_hash           TEXT,                   -- Optional for PIN-only captains/waiters
  pin_hash                TEXT,                   -- Argon2id hash of 4-6 digit Quick PIN
  explicit_overrides_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  is_active               BOOLEAN NOT NULL DEFAULT TRUE,
  version                 BIGINT NOT NULL DEFAULT 1,
  created_at              TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at              TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, username),
  CHECK (password_hash IS NOT NULL OR pin_hash IS NOT NULL)
);
CREATE INDEX idx_staff_profiles_tenant ON staff_profiles(tenant_id);
CREATE TRIGGER trg_staff_profiles_updated_at
  BEFORE UPDATE ON staff_profiles FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE staff_outlet_assignments (
  staff_id   UUID NOT NULL REFERENCES staff_profiles(id) ON DELETE CASCADE,
  outlet_id  UUID NOT NULL REFERENCES outlets(id) ON DELETE CASCADE,
  tenant_id  UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (staff_id, outlet_id)
);
CREATE INDEX idx_staff_outlet_assign_outlet ON staff_outlet_assignments(outlet_id);

-- =====================================================================
-- Row-Level Security (RLS) on all new tenant-scoped tables
-- =====================================================================
ALTER TABLE outlet_sync_cursors ENABLE ROW LEVEL SECURITY;
ALTER TABLE outlet_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE tax_groups ENABLE ROW LEVEL SECURITY;
ALTER TABLE order_channels ENABLE ROW LEVEL SECURITY;
ALTER TABLE additional_charges ENABLE ROW LEVEL SECURITY;
ALTER TABLE payment_methods ENABLE ROW LEVEL SECURITY;
ALTER TABLE kitchen_stations ENABLE ROW LEVEL SECURITY;
ALTER TABLE cancellation_reasons ENABLE ROW LEVEL SECURITY;
ALTER TABLE cooking_instruction_presets ENABLE ROW LEVEL SECURITY;
ALTER TABLE print_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE printers ENABLE ROW LEVEL SECURITY;
ALTER TABLE roles ENABLE ROW LEVEL SECURITY;
ALTER TABLE staff_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE staff_outlet_assignments ENABLE ROW LEVEL SECURITY;

DO $$
DECLARE
  tbl TEXT;
BEGIN
  FOREACH tbl IN ARRAY ARRAY[
    'outlet_sync_cursors',
    'outlet_settings',
    'tax_groups',
    'order_channels',
    'additional_charges',
    'payment_methods',
    'kitchen_stations',
    'cancellation_reasons',
    'cooking_instruction_presets',
    'print_profiles',
    'printers',
    'roles',
    'staff_profiles',
    'staff_outlet_assignments'
  ] LOOP
    EXECUTE format(
      'CREATE POLICY %I ON %I USING (current_setting(''app.is_super_admin'', true) = ''true'' OR tenant_id = NULLIF(current_setting(''app.tenant_id'', true), '''')::uuid)',
      tbl || '_isolation',
      tbl
    );
  END LOOP;
END $$;

