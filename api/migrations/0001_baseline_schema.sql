-- =====================================================================
-- Rasava POS Cloud — Canonical PostgreSQL 19 Baseline Schema
--
-- Architecture guarantees:
--   • Multi-tenant & multi-outlet composite foreign keys prevent cross-tenant
--     or cross-outlet references even under admin transactions.
--   • Native PostgreSQL 19 `uuidv7()` defaults on entity primary keys (callers
--     may also supply deterministic client-side UUIDv7 for offline sync).
--   • Zero `CHAR(n)` columns; strict `TEXT` + regex/length CHECK constraints.
--   • Exact `BIGINT` minor units (paise) for money; `INTEGER` basis points
--     (`*_bps`) for rates/discounts/taxes; `DATE` for business dates;
--     `TIMESTAMPTZ` everywhere.
--   • Standardized naming: plural snake_case nouns, `is_*`/`has_*`/`allow_*`
--     booleans, `*_at` timestamps, `*_minutes` durations, `*_thousandths`
--     fractional quantities, clean JSONB nouns (no `_json` suffix).
--   • Unified universal user identity (Better Auth + Argon2id) with
--     immutable tenant owner (`users.is_owner`), explicit multi-outlet gate
--     (`users.can_access_multiple_outlets`), and direct per-outlet
--     `user_outlet_access` + `user_outlet_permissions`.
--   • Strict FORCE RLS policies with explicit `USING` AND `WITH CHECK`.
--   • PostgreSQL `notify_outlet_event()` bridges direct Next.js writes to
--     Rust's Master Billing Station SSE stream via LISTEN/NOTIFY.
--   • NO-OP-safe `set_updated_at()` trigger to reduce write amplification.
--
-- Future Scale Note (Partitioning Blueprint when single tables > 20M rows):
--   Convert `platform_audit_logs`, `pos_audit_logs`, `sync_event_receipts`,
--   `invoices`, and `payments` to `PARTITION BY RANGE (created_at)` with
--   monthly child partitions managed via `pg_partman` or a scheduled worker.
-- =====================================================================

CREATE EXTENSION IF NOT EXISTS citext;

-- =====================================================================
-- Enumerated Types
-- =====================================================================

CREATE TYPE license_status AS ENUM (
  'PENDING_ACTIVATION',
  'ACTIVE',
  'GRACE_PERIOD',
  'EXPIRED',
  'SUSPENDED',
  'CANCELLED'
);

CREATE TYPE station_status AS ENUM (
  'UNPAIRED',
  'ACTIVE',
  'REVOKED'
);

CREATE TYPE pairing_request_status AS ENUM (
  'PENDING',
  'APPROVED',
  'REJECTED',
  'EXPIRED',
  'CONSUMED'
);

CREATE TYPE outlet_type AS ENUM (
  'DINE_IN',
  'QSR',
  'CAFE',
  'CLOUD_KITCHEN',
  'BAR',
  'BAKERY',
  'FOOD_COURT'
);

-- =====================================================================
-- Utility Trigger (skips timestamp write on NO-OP updates)
-- =====================================================================

CREATE OR REPLACE FUNCTION set_updated_at()
RETURNS TRIGGER AS $$
BEGIN
  IF NEW IS DISTINCT FROM OLD THEN
    NEW.updated_at = now();
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- Emits a post-COMMIT notification on channel `outlet_events` so Rust SSE
-- streams wake connected Master Billing Stations after direct Next.js writes.
CREATE OR REPLACE FUNCTION notify_outlet_event(p_outlet_id UUID, p_event_type TEXT)
RETURNS VOID AS $$
BEGIN
  PERFORM pg_notify(
    'outlet_events',
    json_build_object(
      'outlet_id', p_outlet_id,
      'event_type', p_event_type,
      'ts', EXTRACT(EPOCH FROM now())::bigint
    )::text
  );
END;
$$ LANGUAGE plpgsql;

-- =====================================================================
-- Control Plane: Tenants, Users, Auth Sessions & Platform Security Logs
-- =====================================================================

CREATE TABLE tenants (
  id            UUID PRIMARY KEY DEFAULT uuidv7(),
  code          TEXT NOT NULL UNIQUE CHECK (char_length(btrim(code)) >= 2),
  legal_name    TEXT NOT NULL CHECK (char_length(btrim(legal_name)) >= 1),
  display_name  TEXT NOT NULL CHECK (char_length(btrim(display_name)) >= 1),
  primary_email CITEXT NOT NULL,
  primary_phone TEXT NOT NULL,
  is_active     BOOLEAN NOT NULL DEFAULT TRUE,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TRIGGER trg_tenants_updated_at
  BEFORE UPDATE ON tenants FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE users (
  id                   UUID PRIMARY KEY DEFAULT uuidv7(),
  tenant_id            UUID REFERENCES tenants(id) ON DELETE CASCADE,
  email                CITEXT NOT NULL UNIQUE,
  has_real_email       BOOLEAN NOT NULL DEFAULT TRUE,
  email_verified       BOOLEAN NOT NULL DEFAULT FALSE,
  username             TEXT NOT NULL UNIQUE
                       CHECK (username = lower(btrim(username)) AND username ~ '^[a-z0-9][a-z0-9._-]{1,49}$'),
  display_username     TEXT,
  phone                TEXT,
  full_name            TEXT NOT NULL CHECK (char_length(btrim(full_name)) >= 1),
  image                TEXT,
  platform_role               TEXT NOT NULL DEFAULT 'USER'
                              CHECK (platform_role IN ('PLATFORM_ADMIN', 'SUPPORT_ADMIN', 'USER')),
  is_owner                    BOOLEAN NOT NULL DEFAULT FALSE,
  can_access_multiple_outlets BOOLEAN NOT NULL DEFAULT FALSE,
  primary_outlet_id           UUID,
  must_change_password        BOOLEAN NOT NULL DEFAULT FALSE,
  setup_completed_at          TIMESTAMPTZ,
  is_active                   BOOLEAN NOT NULL DEFAULT TRUE,
  last_login_at               TIMESTAMPTZ,
  created_at                  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at                  TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (
    (platform_role IN ('PLATFORM_ADMIN', 'SUPPORT_ADMIN') AND tenant_id IS NULL)
    OR (platform_role = 'USER' AND tenant_id IS NOT NULL)
  )
);
CREATE INDEX idx_users_tenant_id ON users(tenant_id) WHERE tenant_id IS NOT NULL;
CREATE UNIQUE INDEX idx_users_one_owner_per_tenant
  ON users(tenant_id) WHERE is_owner = TRUE AND tenant_id IS NOT NULL;
CREATE INDEX idx_users_primary_outlet_id
  ON users(primary_outlet_id) WHERE primary_outlet_id IS NOT NULL;
CREATE TRIGGER trg_users_updated_at
  BEFORE UPDATE ON users FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- Immutable single owner protection: blocks delete, demote, deactivate, tenant move,
-- or disabling multi-outlet access while the parent tenant still exists.
CREATE OR REPLACE FUNCTION protect_tenant_owner()
RETURNS TRIGGER AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.is_owner = TRUE AND EXISTS (SELECT 1 FROM tenants WHERE id = OLD.tenant_id) THEN
      RAISE EXCEPTION 'CANNOT_DELETE_TENANT_OWNER: The tenant owner account cannot be removed.';
    END IF;
    RETURN OLD;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF OLD.is_owner = TRUE AND (
      NEW.is_owner IS DISTINCT FROM TRUE
      OR NEW.can_access_multiple_outlets IS DISTINCT FROM TRUE
      OR NEW.is_active IS DISTINCT FROM TRUE
      OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id
    ) THEN
      RAISE EXCEPTION 'CANNOT_MODIFY_TENANT_OWNER: The tenant owner cannot be demoted, disabled, or moved.';
    END IF;
    RETURN NEW;
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_protect_tenant_owner
  BEFORE UPDATE OR DELETE ON users
  FOR EACH ROW EXECUTE FUNCTION protect_tenant_owner();

-- Better Auth credential/provider accounts (single Argon2id password hash shared with offline POS)
CREATE TABLE auth_accounts (
  id                       UUID PRIMARY KEY DEFAULT uuidv7(),
  user_id                  UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  account_id               TEXT NOT NULL,
  provider_id              TEXT NOT NULL,
  access_token             TEXT,
  refresh_token            TEXT,
  id_token                 TEXT,
  access_token_expires_at  TIMESTAMPTZ,
  refresh_token_expires_at TIMESTAMPTZ,
  scope                    TEXT,
  password                 TEXT,
  created_at               TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at               TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (provider_id, account_id)
);
CREATE INDEX idx_auth_accounts_user_id ON auth_accounts(user_id);
CREATE TRIGGER trg_auth_accounts_updated_at
  BEFORE UPDATE ON auth_accounts FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- Better Auth DB-backed sessions
CREATE TABLE auth_sessions (
  id         UUID PRIMARY KEY DEFAULT uuidv7(),
  user_id    UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token      TEXT NOT NULL UNIQUE,
  expires_at TIMESTAMPTZ NOT NULL,
  ip_address TEXT,
  user_agent TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_auth_sessions_user_id ON auth_sessions(user_id);
CREATE INDEX idx_auth_sessions_expires_at ON auth_sessions(expires_at);
CREATE TRIGGER trg_auth_sessions_updated_at
  BEFORE UPDATE ON auth_sessions FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- Better Auth verification tokens
CREATE TABLE auth_verifications (
  id         UUID PRIMARY KEY DEFAULT uuidv7(),
  identifier TEXT NOT NULL,
  value      TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_auth_verifications_identifier ON auth_verifications(identifier);
CREATE TRIGGER trg_auth_verifications_updated_at
  BEFORE UPDATE ON auth_verifications FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE platform_audit_logs (
  id            UUID PRIMARY KEY DEFAULT uuidv7(),
  tenant_id     UUID,
  outlet_id     UUID,
  actor_user_id UUID,
  actor_role    TEXT,
  action        TEXT NOT NULL,
  entity_type   TEXT NOT NULL,
  entity_id     UUID,
  metadata      JSONB NOT NULL DEFAULT '{}'::jsonb,
  ip_address    TEXT,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_platform_audit_logs_created ON platform_audit_logs(created_at DESC);
CREATE INDEX idx_platform_audit_logs_outlet ON platform_audit_logs(outlet_id, created_at DESC) WHERE outlet_id IS NOT NULL;
CREATE INDEX idx_platform_audit_logs_tenant ON platform_audit_logs(tenant_id, created_at DESC) WHERE tenant_id IS NOT NULL;

CREATE TABLE receipt_sequences (
  fiscal_year_code TEXT PRIMARY KEY,
  last_sequence    BIGINT NOT NULL DEFAULT 0 CHECK (last_sequence >= 0)
);

CREATE TABLE idempotency_keys (
  idempotency_key TEXT PRIMARY KEY,
  actor_user_id   UUID REFERENCES users(id) ON DELETE SET NULL,
  endpoint        TEXT NOT NULL,
  request_hash    TEXT NOT NULL,
  status_code     SMALLINT NOT NULL,
  response_body   JSONB NOT NULL,
  expires_at      TIMESTAMPTZ NOT NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_idempotency_keys_expires ON idempotency_keys(expires_at);

-- =====================================================================
-- Outlets & SaaS Licensing
-- =====================================================================

CREATE TABLE outlets (
  id                      UUID PRIMARY KEY DEFAULT uuidv7(),
  tenant_id               UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  outlet_code             TEXT NOT NULL CHECK (char_length(btrim(outlet_code)) >= 1),
  trade_name              TEXT NOT NULL CHECK (char_length(btrim(trade_name)) >= 1),
  legal_name              TEXT NOT NULL CHECK (char_length(btrim(legal_name)) >= 1),
  outlet_type             outlet_type NOT NULL DEFAULT 'DINE_IN',
  setup_completed_at      TIMESTAMPTZ,
  gstin                   TEXT CHECK (gstin IS NULL OR gstin ~ '^[0-9A-Z]{15}$'),
  gst_state_code          TEXT CHECK (gst_state_code IS NULL OR gst_state_code ~ '^[0-9]{2}$'),
  pan_number              TEXT CHECK (pan_number IS NULL OR pan_number ~ '^[A-Z]{5}[0-9]{4}[A-Z]$'),
  fssai_number            TEXT CHECK (fssai_number IS NULL OR fssai_number ~ '^[0-9]{14}$'),
  address_line1           TEXT NOT NULL,
  address_line2           TEXT,
  city                    TEXT NOT NULL,
  state_name              TEXT NOT NULL,
  pincode                 TEXT NOT NULL CHECK (pincode ~ '^[0-9]{6}$'),
  phone                   TEXT NOT NULL,
  email                   CITEXT,
  day_cutoff_hour         SMALLINT NOT NULL DEFAULT 4 CHECK (day_cutoff_hour BETWEEN 0 AND 12),
  is_active               BOOLEAN NOT NULL DEFAULT TRUE,
  created_at              TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at              TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, outlet_code),
  UNIQUE (id, tenant_id)
);
CREATE INDEX idx_outlets_tenant_id ON outlets(tenant_id);
CREATE INDEX idx_outlets_gstin ON outlets(gstin) WHERE gstin IS NOT NULL;
CREATE TRIGGER trg_outlets_updated_at
  BEFORE UPDATE ON outlets FOR EACH ROW EXECUTE FUNCTION set_updated_at();

ALTER TABLE users
  ADD CONSTRAINT fk_users_primary_outlet
  FOREIGN KEY (primary_outlet_id) REFERENCES outlets(id) ON DELETE SET NULL;

CREATE TABLE license_plans (
  id                UUID PRIMARY KEY DEFAULT uuidv7(),
  code              TEXT NOT NULL UNIQUE,
  name              TEXT NOT NULL,
  description       TEXT NOT NULL DEFAULT '',
  price_minor       BIGINT NOT NULL CHECK (price_minor >= 0),
  gst_rate_bps      INTEGER NOT NULL DEFAULT 0 CHECK (gst_rate_bps BETWEEN 0 AND 10000),
  duration_days     INTEGER NOT NULL CHECK (duration_days > 0),
  grace_days        SMALLINT NOT NULL DEFAULT 7 CHECK (grace_days >= 0),
  is_active         BOOLEAN NOT NULL DEFAULT TRUE,
  sort_order        SMALLINT NOT NULL DEFAULT 0,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TRIGGER trg_license_plans_updated_at
  BEFORE UPDATE ON license_plans FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE outlet_licenses (
  id                 UUID PRIMARY KEY DEFAULT uuidv7(),
  tenant_id          UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  outlet_id          UUID NOT NULL UNIQUE,
  plan_id            UUID REFERENCES license_plans(id) ON DELETE RESTRICT,
  status             license_status NOT NULL DEFAULT 'PENDING_ACTIVATION',
  starts_at          TIMESTAMPTZ,
  valid_until        TIMESTAMPTZ,
  grace_until        TIMESTAMPTZ,
  license_version    BIGINT NOT NULL DEFAULT 1 CHECK (license_version >= 1),
  suspended_reason   TEXT,
  updated_by_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (id, tenant_id, outlet_id),
  FOREIGN KEY (outlet_id, tenant_id) REFERENCES outlets(id, tenant_id) ON DELETE CASCADE,
  CHECK (valid_until IS NULL OR starts_at IS NULL OR valid_until >= starts_at),
  CHECK (grace_until IS NULL OR valid_until IS NULL OR grace_until >= valid_until)
);
CREATE INDEX idx_outlet_licenses_status ON outlet_licenses(status);
CREATE INDEX idx_outlet_licenses_valid_until ON outlet_licenses(valid_until) WHERE valid_until IS NOT NULL;
CREATE TRIGGER trg_outlet_licenses_updated_at
  BEFORE UPDATE ON outlet_licenses FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE payment_batches (
  id                   UUID PRIMARY KEY DEFAULT uuidv7(),
  tenant_id            UUID REFERENCES tenants(id) ON DELETE SET NULL,
  payment_mode         TEXT CHECK (payment_mode IS NULL OR char_length(btrim(payment_mode)) >= 1),
  payment_reference    TEXT,
  total_amount_minor   BIGINT NOT NULL DEFAULT 0 CHECK (total_amount_minor >= 0),
  outlet_count         INTEGER NOT NULL DEFAULT 1 CHECK (outlet_count >= 1),
  notes                TEXT,
  performed_by_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  is_voided            BOOLEAN NOT NULL DEFAULT FALSE,
  created_at           TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX idx_payment_batches_unique_ref
  ON payment_batches (upper(payment_reference))
  WHERE payment_reference IS NOT NULL AND payment_reference <> '' AND is_voided = FALSE;

CREATE TABLE license_transactions (
  id                      UUID PRIMARY KEY DEFAULT uuidv7(),
  tenant_id               UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  outlet_id               UUID NOT NULL,
  outlet_license_id       UUID NOT NULL,
  payment_batch_id        UUID REFERENCES payment_batches(id) ON DELETE SET NULL,
  plan_id                 UUID REFERENCES license_plans(id) ON DELETE RESTRICT,
  action                  TEXT NOT NULL CHECK (action IN ('ACTIVATE', 'RENEW', 'EXTEND_DAYS', 'SUSPEND', 'REACTIVATE', 'VOID')),
  duration_days           INTEGER NOT NULL DEFAULT 0 CHECK (duration_days >= 0),
  base_amount_minor       BIGINT NOT NULL DEFAULT 0 CHECK (base_amount_minor >= 0),
  discount_minor          BIGINT NOT NULL DEFAULT 0 CHECK (discount_minor >= 0),
  gst_amount_minor        BIGINT NOT NULL DEFAULT 0 CHECK (gst_amount_minor >= 0),
  total_amount_minor      BIGINT NOT NULL DEFAULT 0 CHECK (total_amount_minor >= 0),
  is_complimentary        BOOLEAN NOT NULL DEFAULT FALSE,
  payment_mode            TEXT CHECK (payment_mode IS NULL OR char_length(btrim(payment_mode)) >= 1),
  payment_reference       TEXT,
  receipt_number          TEXT UNIQUE,
  prev_valid_until        TIMESTAMPTZ,
  new_valid_until         TIMESTAMPTZ,
  notes                   TEXT,
  performed_by_user_id    UUID REFERENCES users(id) ON DELETE SET NULL,
  is_voided               BOOLEAN NOT NULL DEFAULT FALSE,
  voided_at               TIMESTAMPTZ,
  voided_by_user_id       UUID REFERENCES users(id) ON DELETE SET NULL,
  void_reason             TEXT,
  reverses_transaction_id UUID REFERENCES license_transactions(id) ON DELETE RESTRICT,
  created_at              TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (outlet_id, tenant_id) REFERENCES outlets(id, tenant_id) ON DELETE CASCADE,
  FOREIGN KEY (outlet_license_id, tenant_id, outlet_id) REFERENCES outlet_licenses(id, tenant_id, outlet_id) ON DELETE RESTRICT
);
CREATE INDEX idx_license_transactions_outlet ON license_transactions(outlet_id, created_at DESC);
CREATE INDEX idx_license_transactions_license ON license_transactions(outlet_license_id);
CREATE INDEX idx_license_transactions_batch ON license_transactions(payment_batch_id) WHERE payment_batch_id IS NOT NULL;

-- =====================================================================
-- Single Master Billing Station per Outlet (RFC 8628 + Ed25519 PoP)
-- =====================================================================

CREATE TABLE outlet_master_stations (
  id                    UUID PRIMARY KEY DEFAULT uuidv7(),
  tenant_id             UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  outlet_id             UUID NOT NULL UNIQUE,
  station_code          TEXT NOT NULL,
  status                station_status NOT NULL DEFAULT 'UNPAIRED',
  device_pubkey_b64     TEXT,
  hardware_id_hash      TEXT,
  hostname              TEXT,
  os_info               TEXT,
  app_version           TEXT,
  last_ip               TEXT,
  last_seen_at          TIMESTAMPTZ,
  paired_at             TIMESTAMPTZ,
  protocol_version      INTEGER,
  capabilities          JSONB NOT NULL DEFAULT '[]'::jsonb,
  last_compat_status    TEXT,
  created_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, station_code),
  UNIQUE (id, tenant_id, outlet_id),
  FOREIGN KEY (outlet_id, tenant_id) REFERENCES outlets(id, tenant_id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX idx_oms_active_pubkey
  ON outlet_master_stations(device_pubkey_b64)
  WHERE status = 'ACTIVE' AND device_pubkey_b64 IS NOT NULL;
CREATE TRIGGER trg_oms_updated_at
  BEFORE UPDATE ON outlet_master_stations FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE master_station_tokens (
  station_id             UUID PRIMARY KEY REFERENCES outlet_master_stations(id) ON DELETE CASCADE,
  token_hash             TEXT NOT NULL UNIQUE,
  prev_token_hash        TEXT UNIQUE,
  prev_token_grace_until TIMESTAMPTZ,
  rotated_at             TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE pairing_requests (
  id                  UUID PRIMARY KEY DEFAULT uuidv7(),
  user_code_hash      TEXT NOT NULL UNIQUE,
  user_code_masked    TEXT NOT NULL,
  poll_secret_hash    TEXT NOT NULL UNIQUE,
  device_pubkey_b64   TEXT NOT NULL,
  hardware_id_hash    TEXT,
  hostname            TEXT,
  os_info             TEXT,
  app_version         TEXT,
  ip_address          TEXT,
  status              pairing_request_status NOT NULL DEFAULT 'PENDING',
  approved_tenant_id  UUID REFERENCES tenants(id) ON DELETE CASCADE,
  approved_outlet_id  UUID,
  approved_by_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  approved_at         TIMESTAMPTZ,
  rejected_reason     TEXT,
  expires_at          TIMESTAMPTZ NOT NULL,
  consumed_at         TIMESTAMPTZ,
  protocol_version    INTEGER,
  capabilities        JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (approved_outlet_id, approved_tenant_id) REFERENCES outlets(id, tenant_id) ON DELETE CASCADE
);
CREATE INDEX idx_pairing_requests_active
  ON pairing_requests(status, expires_at)
  WHERE status IN ('PENDING', 'APPROVED');

CREATE TABLE master_station_events (
  id               UUID PRIMARY KEY DEFAULT uuidv7(),
  tenant_id        UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  outlet_id        UUID NOT NULL,
  station_id       UUID NOT NULL,
  event_type       TEXT NOT NULL CHECK (event_type IN ('LINKED', 'REPLACED', 'UNLINKED', 'REVOKED')),
  hostname         TEXT,
  hardware_id_hash TEXT,
  ip_address       TEXT,
  actor_user_id    UUID REFERENCES users(id) ON DELETE SET NULL,
  actor_role       TEXT,
  reason           TEXT,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (station_id, tenant_id, outlet_id) REFERENCES outlet_master_stations(id, tenant_id, outlet_id) ON DELETE CASCADE
);
CREATE INDEX idx_mse_outlet_created ON master_station_events(outlet_id, created_at DESC);

CREATE TABLE pairing_attempts (
  id          UUID PRIMARY KEY DEFAULT uuidv7(),
  action      TEXT NOT NULL,
  ip_address  TEXT NOT NULL,
  code_prefix TEXT,
  outcome     TEXT NOT NULL,
  outlet_id   UUID,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_pairing_attempts_ip_time ON pairing_attempts(action, ip_address, created_at DESC);
CREATE INDEX idx_pairing_attempts_created ON pairing_attempts(created_at DESC);

-- =====================================================================
-- Outlet Configuration, Channels, Payments & Kitchen Stations
-- =====================================================================

CREATE TABLE outlet_sync_cursors (
  outlet_id         UUID PRIMARY KEY,
  tenant_id         UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  settings_version  BIGINT NOT NULL DEFAULT 1 CHECK (settings_version >= 1),
  staff_version     BIGINT NOT NULL DEFAULT 1 CHECK (staff_version >= 1),
  catalog_version   BIGINT NOT NULL DEFAULT 1 CHECK (catalog_version >= 1),
  tables_version    BIGINT NOT NULL DEFAULT 1 CHECK (tables_version >= 1),
  inventory_version BIGINT NOT NULL DEFAULT 1 CHECK (inventory_version >= 1),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (outlet_id, tenant_id) REFERENCES outlets(id, tenant_id) ON DELETE CASCADE
);
CREATE TRIGGER trg_outlet_sync_cursors_updated_at
  BEFORE UPDATE ON outlet_sync_cursors FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE outlet_settings (
  outlet_id                    UUID PRIMARY KEY,
  tenant_id                    UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  gst_registration_type        TEXT NOT NULL DEFAULT 'UNREGISTERED'
                               CHECK (gst_registration_type IN ('REGULAR', 'COMPOSITION', 'UNREGISTERED')),
  tax_pricing_mode             TEXT NOT NULL DEFAULT 'EXCLUSIVE'
                               CHECK (tax_pricing_mode IN ('INCLUSIVE', 'EXCLUSIVE')),
  rounding_mode                TEXT NOT NULL DEFAULT 'NEAREST_WHOLE'
                               CHECK (char_length(btrim(rounding_mode)) >= 1),
  discount_base                TEXT NOT NULL DEFAULT 'PRE_TAX'
                               CHECK (discount_base IN ('PRE_TAX', 'POST_TAX')),
  invoice_number_template      TEXT NOT NULL DEFAULT 'INV/{FY}/{SEQ:5}'
                               CHECK (char_length(invoice_number_template) BETWEEN 1 AND 64),
  kot_prefix                   TEXT NOT NULL DEFAULT 'K',
  kot_daily_reset              BOOLEAN NOT NULL DEFAULT TRUE,
  session_ttl_hours            SMALLINT NOT NULL DEFAULT 12 CHECK (session_ttl_hours BETWEEN 1 AND 168),
  kds_warning_minutes          SMALLINT NOT NULL DEFAULT 10 CHECK (kds_warning_minutes BETWEEN 1 AND 1440),
  kds_overdue_minutes          SMALLINT NOT NULL DEFAULT 20 CHECK (kds_overdue_minutes BETWEEN 1 AND 1440),
  default_credit_term_days     SMALLINT NOT NULL DEFAULT 7 CHECK (default_credit_term_days BETWEEN 0 AND 365),
  block_overdue_credit         BOOLEAN NOT NULL DEFAULT FALSE,
  upi_vpa                      TEXT
                               CHECK (upi_vpa IS NULL OR upi_vpa ~ '^[a-zA-Z0-9.\-_]{2,}@[a-zA-Z]{2,}$'),
  upi_payee_name               TEXT,
  receipt_header               TEXT NOT NULL DEFAULT '',
  receipt_footer               TEXT NOT NULL DEFAULT 'Thank you! Visit again.',
  print_upi_qr                 BOOLEAN NOT NULL DEFAULT TRUE,
  auto_print_kot               BOOLEAN NOT NULL DEFAULT TRUE,
  auto_print_bill              BOOLEAN NOT NULL DEFAULT FALSE,
  receipt_show_hsn             BOOLEAN NOT NULL DEFAULT FALSE,
  receipt_show_breakup         BOOLEAN NOT NULL DEFAULT TRUE,
  bill_copies                  SMALLINT NOT NULL DEFAULT 1 CHECK (bill_copies BETWEEN 1 AND 3),
  kot_show_guest_name          BOOLEAN NOT NULL DEFAULT FALSE,
  require_void_reason          BOOLEAN NOT NULL DEFAULT TRUE,
  custom_charges               JSONB NOT NULL DEFAULT '[]'::jsonb,
  inventory_mode               TEXT NOT NULL DEFAULT 'DISABLED'
                               CHECK (inventory_mode IN ('DISABLED', 'TRACKED')),
  inventory_deduction_mode     TEXT NOT NULL DEFAULT 'ON_SALE_ASYNC'
                               CHECK (inventory_deduction_mode IN ('ON_SALE_ASYNC', 'EOD_THEORETICAL', 'MANUAL_AUDIT_ONLY')),
  auto_unavailable_on_zero_stock BOOLEAN NOT NULL DEFAULT FALSE,
  inventory_blind_count        BOOLEAN NOT NULL DEFAULT TRUE,
  inventory_default_storage_areas JSONB NOT NULL DEFAULT '["Dry Store","Walk-in Cooler","Freezer","Kitchen Line","Bar","Packaging"]'::jsonb,
  inventory_allow_negative_stock BOOLEAN NOT NULL DEFAULT TRUE,
  inventory_eod_last_run_date  DATE,
  price_alert_threshold_bps    INTEGER NOT NULL DEFAULT 1000
                               CHECK (price_alert_threshold_bps BETWEEN 0 AND 10000),
  version                      BIGINT NOT NULL DEFAULT 1 CHECK (version >= 1),
  updated_at                   TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (outlet_id, tenant_id) REFERENCES outlets(id, tenant_id) ON DELETE CASCADE,
  CHECK (kds_overdue_minutes >= kds_warning_minutes)
);
CREATE TRIGGER trg_outlet_settings_updated_at
  BEFORE UPDATE ON outlet_settings FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE order_channels (
  id               UUID PRIMARY KEY DEFAULT uuidv7(),
  tenant_id        UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  code             TEXT NOT NULL CHECK (code = upper(code)),
  label            TEXT NOT NULL,
  requires_table   BOOLEAN NOT NULL DEFAULT FALSE,
  requires_address BOOLEAN NOT NULL DEFAULT FALSE,
  requires_phone   BOOLEAN NOT NULL DEFAULT FALSE,
  is_active        BOOLEAN NOT NULL DEFAULT TRUE,
  display_order    SMALLINT NOT NULL DEFAULT 0,
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, code)
);
CREATE TRIGGER trg_order_channels_updated_at
  BEFORE UPDATE ON order_channels FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE outlet_order_channels (
  outlet_id          UUID NOT NULL,
  order_channel_code TEXT NOT NULL CHECK (order_channel_code = upper(order_channel_code)),
  tenant_id          UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  is_enabled         BOOLEAN NOT NULL DEFAULT TRUE,
  display_order      SMALLINT NOT NULL DEFAULT 1,
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (outlet_id, order_channel_code),
  FOREIGN KEY (outlet_id, tenant_id) REFERENCES outlets(id, tenant_id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, order_channel_code) REFERENCES order_channels(tenant_id, code) ON DELETE CASCADE
);
CREATE INDEX idx_outlet_order_channels_tenant ON outlet_order_channels(tenant_id, outlet_id);
CREATE TRIGGER trg_outlet_order_channels_updated_at
  BEFORE UPDATE ON outlet_order_channels FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE payment_methods (
  id                 UUID PRIMARY KEY DEFAULT uuidv7(),
  tenant_id          UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  code               TEXT NOT NULL CHECK (code = upper(code)),
  name               TEXT NOT NULL,
  is_credit_account  BOOLEAN NOT NULL DEFAULT FALSE,
  requires_reference BOOLEAN NOT NULL DEFAULT FALSE,
  requires_customer  BOOLEAN NOT NULL DEFAULT FALSE,
  is_active          BOOLEAN NOT NULL DEFAULT TRUE,
  display_order      SMALLINT NOT NULL DEFAULT 0,
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, code)
);
CREATE TRIGGER trg_payment_methods_updated_at
  BEFORE UPDATE ON payment_methods FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE outlet_payment_methods (
  outlet_id           UUID NOT NULL,
  payment_method_code TEXT NOT NULL CHECK (payment_method_code = upper(payment_method_code)),
  tenant_id           UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  is_enabled          BOOLEAN NOT NULL DEFAULT TRUE,
  display_order       SMALLINT NOT NULL DEFAULT 1,
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (outlet_id, payment_method_code),
  FOREIGN KEY (outlet_id, tenant_id) REFERENCES outlets(id, tenant_id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, payment_method_code) REFERENCES payment_methods(tenant_id, code) ON DELETE CASCADE
);
CREATE INDEX idx_outlet_payment_methods_tenant ON outlet_payment_methods(tenant_id, outlet_id);
CREATE TRIGGER trg_outlet_payment_methods_updated_at
  BEFORE UPDATE ON outlet_payment_methods FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE kitchen_stations (
  id            UUID PRIMARY KEY DEFAULT uuidv7(),
  tenant_id     UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  outlet_id     UUID NOT NULL,
  code          TEXT NOT NULL CHECK (code = upper(code)),
  name          TEXT NOT NULL,
  display_order SMALLINT NOT NULL DEFAULT 0,
  is_active     BOOLEAN NOT NULL DEFAULT TRUE,
  version       BIGINT NOT NULL DEFAULT 1 CHECK (version >= 1),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (outlet_id, code),
  FOREIGN KEY (outlet_id, tenant_id) REFERENCES outlets(id, tenant_id) ON DELETE CASCADE
);
CREATE TRIGGER trg_kitchen_stations_updated_at
  BEFORE UPDATE ON kitchen_stations FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE cancellation_reasons (
  id            UUID PRIMARY KEY DEFAULT uuidv7(),
  tenant_id     UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  reason        TEXT NOT NULL,
  display_order SMALLINT NOT NULL DEFAULT 0,
  is_active     BOOLEAN NOT NULL DEFAULT TRUE,
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, reason)
);
CREATE TRIGGER trg_cancellation_reasons_updated_at
  BEFORE UPDATE ON cancellation_reasons FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE cooking_instruction_presets (
  id            UUID PRIMARY KEY DEFAULT uuidv7(),
  tenant_id     UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  outlet_id     UUID,
  label         TEXT NOT NULL,
  display_order SMALLINT NOT NULL DEFAULT 0,
  is_active     BOOLEAN NOT NULL DEFAULT TRUE,
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (outlet_id, tenant_id) REFERENCES outlets(id, tenant_id) ON DELETE CASCADE
);
CREATE INDEX idx_cooking_presets_tenant_outlet ON cooking_instruction_presets(tenant_id, outlet_id);
CREATE TRIGGER trg_cooking_instruction_presets_updated_at
  BEFORE UPDATE ON cooking_instruction_presets FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- =====================================================================
-- Direct Per-Outlet Access & Additive Permissions
-- (Single universal identity in `users` + Argon2id hash in `auth_accounts`;
--  `users.is_owner` grants implicit full access on all outlets;
--  `users.can_access_multiple_outlets` gates multi-outlet visibility;
--  `web.access` gates dashboard login; `pos.access` gates POS hash sync.)
-- =====================================================================

CREATE TABLE user_outlet_access (
  id                 UUID PRIMARY KEY DEFAULT uuidv7(),
  tenant_id          UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  user_id            UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  outlet_id          UUID NOT NULL,
  title              TEXT NOT NULL DEFAULT 'Staff' CHECK (char_length(btrim(title)) BETWEEN 1 AND 64),
  max_discount_bps   INTEGER NOT NULL DEFAULT 0 CHECK (max_discount_bps BETWEEN 0 AND 10000),
  max_void_minor     BIGINT NOT NULL DEFAULT 0 CHECK (max_void_minor >= 0),
  is_active          BOOLEAN NOT NULL DEFAULT TRUE,
  updated_by_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  version            BIGINT NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, outlet_id),
  UNIQUE (user_id, outlet_id, tenant_id),
  UNIQUE (id, tenant_id),
  FOREIGN KEY (outlet_id, tenant_id) REFERENCES outlets(id, tenant_id) ON DELETE CASCADE
);
CREATE INDEX idx_user_outlet_access_tenant ON user_outlet_access(tenant_id);
CREATE INDEX idx_user_outlet_access_outlet ON user_outlet_access(outlet_id);
CREATE TRIGGER trg_user_outlet_access_updated_at
  BEFORE UPDATE ON user_outlet_access FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE user_outlet_permissions (
  user_id         UUID NOT NULL,
  outlet_id       UUID NOT NULL,
  permission_code TEXT NOT NULL CHECK (char_length(btrim(permission_code)) BETWEEN 1 AND 64),
  tenant_id       UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  PRIMARY KEY (user_id, outlet_id, permission_code),
  FOREIGN KEY (user_id, outlet_id, tenant_id)
    REFERENCES user_outlet_access(user_id, outlet_id, tenant_id)
    ON DELETE CASCADE
);
CREATE INDEX idx_user_outlet_permissions_tenant ON user_outlet_permissions(tenant_id);

-- =====================================================================
-- Floorplan: Sections & Dining Tables
-- =====================================================================

CREATE TABLE floor_sections (
  id            UUID PRIMARY KEY DEFAULT uuidv7(),
  tenant_id     UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  outlet_id     UUID NOT NULL,
  name          TEXT NOT NULL CHECK (char_length(btrim(name)) >= 1),
  display_order SMALLINT NOT NULL DEFAULT 1,
  is_active     BOOLEAN NOT NULL DEFAULT TRUE,
  version       BIGINT NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (outlet_id, name),
  UNIQUE (id, tenant_id, outlet_id),
  FOREIGN KEY (outlet_id, tenant_id) REFERENCES outlets(id, tenant_id) ON DELETE CASCADE
);
CREATE INDEX idx_floor_sections_outlet ON floor_sections(outlet_id, display_order);
CREATE UNIQUE INDEX idx_floor_sections_outlet_lower_name
  ON floor_sections(outlet_id, lower(btrim(name)));
CREATE INDEX idx_floor_sections_outlet_active_order
  ON floor_sections(outlet_id, is_active, display_order);
CREATE TRIGGER trg_floor_sections_updated_at
  BEFORE UPDATE ON floor_sections FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE dining_tables (
  id            UUID PRIMARY KEY DEFAULT uuidv7(),
  tenant_id     UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  outlet_id     UUID NOT NULL,
  section_id    UUID,
  table_code    TEXT NOT NULL CHECK (char_length(btrim(table_code)) >= 1),
  seat_capacity SMALLINT CHECK (seat_capacity IS NULL OR seat_capacity BETWEEN 1 AND 500),
  display_order SMALLINT NOT NULL DEFAULT 1,
  is_active     BOOLEAN NOT NULL DEFAULT TRUE,
  version       BIGINT NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (outlet_id, table_code),
  FOREIGN KEY (outlet_id, tenant_id) REFERENCES outlets(id, tenant_id) ON DELETE CASCADE,
  FOREIGN KEY (section_id, tenant_id, outlet_id) REFERENCES floor_sections(id, tenant_id, outlet_id) ON DELETE RESTRICT,
  CONSTRAINT chk_dining_tables_code_normalized
    CHECK (table_code = upper(btrim(table_code)) AND char_length(table_code) BETWEEN 1 AND 16)
);
CREATE INDEX idx_dining_tables_outlet_section ON dining_tables(outlet_id, section_id, display_order);
CREATE INDEX idx_dining_tables_outlet_active_order
  ON dining_tables(outlet_id, is_active, display_order);
CREATE TRIGGER trg_dining_tables_updated_at
  BEFORE UPDATE ON dining_tables FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- =====================================================================
-- Outlet-Owned Flat 1-Level Menu Architecture (Direct GST Slabs)
-- =====================================================================

CREATE TABLE menu_categories (
  id                      UUID PRIMARY KEY DEFAULT uuidv7(),
  tenant_id               UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  outlet_id               UUID NOT NULL,
  name                    TEXT NOT NULL CHECK (char_length(btrim(name)) >= 1),
  description             TEXT NOT NULL DEFAULT '',
  image_url               TEXT,
  default_kitchen_station TEXT,
  default_gst_rate_bps    INTEGER CHECK (default_gst_rate_bps IS NULL OR default_gst_rate_bps BETWEEN 0 AND 10000),
  availability_schedule   JSONB,
  display_order           SMALLINT NOT NULL DEFAULT 1,
  is_active               BOOLEAN NOT NULL DEFAULT TRUE,
  version                 BIGINT NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at              TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at              TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (id, tenant_id, outlet_id),
  FOREIGN KEY (outlet_id, tenant_id) REFERENCES outlets(id, tenant_id) ON DELETE CASCADE
);
CREATE INDEX idx_menu_categories_outlet ON menu_categories(outlet_id, display_order);
CREATE TRIGGER trg_menu_categories_updated_at
  BEFORE UPDATE ON menu_categories FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE menu_items (
  id                    UUID PRIMARY KEY DEFAULT uuidv7(),
  tenant_id             UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  outlet_id             UUID NOT NULL,
  category_id           UUID NOT NULL,
  name                  TEXT NOT NULL CHECK (char_length(btrim(name)) >= 1),
  short_code            TEXT,
  kot_print_name        TEXT,
  barcode               TEXT,
  mrp_minor             BIGINT CHECK (mrp_minor IS NULL OR mrp_minor >= 0),
  description           TEXT NOT NULL DEFAULT '',
  image_url             TEXT,
  item_kind             TEXT NOT NULL DEFAULT 'PREPARED' CHECK (item_kind IN ('PREPARED', 'PACKAGED')),
  dietary_type          TEXT NOT NULL DEFAULT 'VEG' CHECK (dietary_type IN ('VEG', 'NON_VEG', 'EGG')),
  tags                  TEXT[] NOT NULL DEFAULT '{}'::text[],
  order_types           TEXT[] NOT NULL DEFAULT ARRAY['DINE_IN', 'TAKEAWAY', 'DELIVERY']::text[]
                        CHECK (cardinality(order_types) >= 1),
  prep_time_minutes     SMALLINT CHECK (prep_time_minutes IS NULL OR prep_time_minutes BETWEEN 0 AND 240),
  allow_decimals        BOOLEAN NOT NULL DEFAULT FALSE,
  unit_label            TEXT NOT NULL DEFAULT 'pcs' CHECK (char_length(btrim(unit_label)) >= 1),
  base_price_minor      BIGINT NOT NULL DEFAULT 0 CHECK (base_price_minor >= 0),
  packing_charge_minor  BIGINT NOT NULL DEFAULT 0 CHECK (packing_charge_minor >= 0),
  packing_charge_mode   TEXT NOT NULL DEFAULT 'PER_ITEM' CHECK (packing_charge_mode IN ('PER_ITEM', 'FLAT')),
  gst_rate_bps          INTEGER NOT NULL DEFAULT 500 CHECK (gst_rate_bps BETWEEN 0 AND 10000),
  is_tax_inclusive      BOOLEAN,
  hsn_sac_code          TEXT,
  kitchen_station       TEXT NOT NULL DEFAULT 'KITCHEN',
  availability_schedule JSONB,
  has_variations        BOOLEAN NOT NULL DEFAULT FALSE,
  is_favorite           BOOLEAN NOT NULL DEFAULT FALSE,
  is_discountable       BOOLEAN NOT NULL DEFAULT TRUE,
  is_open_price         BOOLEAN NOT NULL DEFAULT FALSE,
  is_available          BOOLEAN NOT NULL DEFAULT TRUE,
  auto_turn_on_at       TIMESTAMPTZ,
  direct_inventory_item_id UUID,
  display_order         SMALLINT NOT NULL DEFAULT 1,
  is_active             BOOLEAN NOT NULL DEFAULT TRUE,
  version               BIGINT NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (id, tenant_id, outlet_id),
  FOREIGN KEY (outlet_id, tenant_id) REFERENCES outlets(id, tenant_id) ON DELETE CASCADE,
  FOREIGN KEY (category_id, tenant_id, outlet_id) REFERENCES menu_categories(id, tenant_id, outlet_id) ON DELETE RESTRICT
);
CREATE INDEX idx_menu_items_outlet_cat ON menu_items(outlet_id, category_id, display_order);
CREATE UNIQUE INDEX idx_menu_items_outlet_short_code
  ON menu_items(outlet_id, lower(short_code))
  WHERE short_code IS NOT NULL AND is_active = TRUE;
CREATE UNIQUE INDEX idx_menu_items_outlet_barcode
  ON menu_items(outlet_id, lower(barcode))
  WHERE barcode IS NOT NULL AND is_active = TRUE;
CREATE INDEX idx_menu_items_outlet_active_avail ON menu_items(outlet_id, is_active, is_available);
CREATE INDEX idx_menu_items_favorites ON menu_items(outlet_id, display_order) WHERE is_favorite = TRUE AND is_active = TRUE;
CREATE INDEX idx_menu_items_tags_gin ON menu_items USING gin(tags);
CREATE INDEX idx_menu_items_unavailable_expiry ON menu_items(auto_turn_on_at) WHERE is_available = FALSE AND auto_turn_on_at IS NOT NULL;
CREATE TRIGGER trg_menu_items_updated_at
  BEFORE UPDATE ON menu_items FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE menu_item_variations (
  id                   UUID PRIMARY KEY DEFAULT uuidv7(),
  tenant_id            UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  outlet_id            UUID NOT NULL,
  menu_item_id         UUID NOT NULL,
  name                 TEXT NOT NULL CHECK (char_length(btrim(name)) >= 1),
  short_code           TEXT,
  barcode              TEXT,
  mrp_minor            BIGINT CHECK (mrp_minor IS NULL OR mrp_minor >= 0),
  price_minor          BIGINT NOT NULL CHECK (price_minor >= 0),
  packing_charge_minor BIGINT CHECK (packing_charge_minor IS NULL OR packing_charge_minor >= 0),
  gst_rate_bps         INTEGER CHECK (gst_rate_bps IS NULL OR gst_rate_bps BETWEEN 0 AND 10000),
  kitchen_station      TEXT,
  is_default           BOOLEAN NOT NULL DEFAULT FALSE,
  is_available         BOOLEAN NOT NULL DEFAULT TRUE,
  auto_turn_on_at      TIMESTAMPTZ,
  is_active            BOOLEAN NOT NULL DEFAULT TRUE,
  display_order        SMALLINT NOT NULL DEFAULT 1,
  version              BIGINT NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (id, tenant_id, outlet_id),
  FOREIGN KEY (menu_item_id, tenant_id, outlet_id) REFERENCES menu_items(id, tenant_id, outlet_id) ON DELETE CASCADE
);
CREATE INDEX idx_menu_item_variations_item ON menu_item_variations(menu_item_id, display_order);
CREATE INDEX idx_menu_item_variations_outlet ON menu_item_variations(outlet_id);
CREATE UNIQUE INDEX idx_menu_item_variations_one_default
  ON menu_item_variations(menu_item_id)
  WHERE is_default = TRUE AND is_active = TRUE;
CREATE UNIQUE INDEX idx_menu_item_variations_outlet_short_code
  ON menu_item_variations(outlet_id, lower(short_code))
  WHERE short_code IS NOT NULL AND is_active = TRUE;
CREATE UNIQUE INDEX idx_menu_item_variations_outlet_barcode
  ON menu_item_variations(outlet_id, lower(barcode))
  WHERE barcode IS NOT NULL AND is_active = TRUE;
CREATE INDEX idx_menu_item_variations_unavailable_expiry ON menu_item_variations(auto_turn_on_at) WHERE is_available = FALSE AND auto_turn_on_at IS NOT NULL;
CREATE TRIGGER trg_menu_item_variations_updated_at
  BEFORE UPDATE ON menu_item_variations FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE addon_groups (
  id           UUID PRIMARY KEY DEFAULT uuidv7(),
  tenant_id    UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  outlet_id    UUID NOT NULL,
  name         TEXT NOT NULL CHECK (char_length(btrim(name)) >= 1),
  is_required  BOOLEAN NOT NULL DEFAULT FALSE,
  max_choices  SMALLINT CHECK (max_choices IS NULL OR max_choices >= 1),
  allow_repeat BOOLEAN NOT NULL DEFAULT FALSE,
  is_active    BOOLEAN NOT NULL DEFAULT TRUE,
  version      BIGINT NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (id, tenant_id, outlet_id),
  FOREIGN KEY (outlet_id, tenant_id) REFERENCES outlets(id, tenant_id) ON DELETE CASCADE
);
CREATE INDEX idx_addon_groups_outlet ON addon_groups(outlet_id, name);
CREATE UNIQUE INDEX idx_addon_groups_outlet_lower_name
  ON addon_groups(outlet_id, lower(btrim(name)))
  WHERE is_active = TRUE;
CREATE TRIGGER trg_addon_groups_updated_at
  BEFORE UPDATE ON addon_groups FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE addon_options (
  id              UUID PRIMARY KEY DEFAULT uuidv7(),
  tenant_id       UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  outlet_id       UUID NOT NULL,
  addon_group_id  UUID NOT NULL,
  name            TEXT NOT NULL CHECK (char_length(btrim(name)) >= 1),
  dietary_type    TEXT NOT NULL DEFAULT 'VEG' CHECK (dietary_type IN ('VEG', 'NON_VEG', 'EGG')),
  price_minor     BIGINT NOT NULL DEFAULT 0 CHECK (price_minor >= 0),
  is_default      BOOLEAN NOT NULL DEFAULT FALSE,
  is_available    BOOLEAN NOT NULL DEFAULT TRUE,
  auto_turn_on_at TIMESTAMPTZ,
  is_active       BOOLEAN NOT NULL DEFAULT TRUE,
  display_order   SMALLINT NOT NULL DEFAULT 1,
  version         BIGINT NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (id, tenant_id, outlet_id),
  FOREIGN KEY (addon_group_id, tenant_id, outlet_id) REFERENCES addon_groups(id, tenant_id, outlet_id) ON DELETE CASCADE
);
CREATE INDEX idx_addon_options_group ON addon_options(addon_group_id, display_order);
CREATE INDEX idx_addon_options_outlet ON addon_options(outlet_id);
CREATE UNIQUE INDEX idx_addon_options_group_lower_name
  ON addon_options(addon_group_id, lower(btrim(name)))
  WHERE is_active = TRUE;
CREATE INDEX idx_addon_options_unavailable_expiry ON addon_options(auto_turn_on_at) WHERE is_available = FALSE AND auto_turn_on_at IS NOT NULL;
CREATE TRIGGER trg_addon_options_updated_at
  BEFORE UPDATE ON addon_options FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE menu_item_addon_groups (
  id                     UUID PRIMARY KEY DEFAULT uuidv7(),
  tenant_id              UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  outlet_id              UUID NOT NULL,
  menu_item_id           UUID NOT NULL,
  menu_item_variation_id UUID,
  addon_group_id         UUID NOT NULL,
  display_order          SMALLINT NOT NULL DEFAULT 1,
  created_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (menu_item_id, tenant_id, outlet_id) REFERENCES menu_items(id, tenant_id, outlet_id) ON DELETE CASCADE,
  FOREIGN KEY (menu_item_variation_id, tenant_id, outlet_id) REFERENCES menu_item_variations(id, tenant_id, outlet_id) ON DELETE CASCADE,
  FOREIGN KEY (addon_group_id, tenant_id, outlet_id) REFERENCES addon_groups(id, tenant_id, outlet_id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX idx_menu_item_addon_groups_unique
  ON menu_item_addon_groups(
    menu_item_id,
    COALESCE(menu_item_variation_id, '00000000-0000-0000-0000-000000000000'::uuid),
    addon_group_id
  );
CREATE INDEX idx_menu_item_addon_groups_item ON menu_item_addon_groups(menu_item_id, display_order);
CREATE INDEX idx_menu_item_addon_groups_group ON menu_item_addon_groups(addon_group_id);

CREATE TABLE menu_item_price_overrides (
  id                     UUID PRIMARY KEY DEFAULT uuidv7(),
  tenant_id              UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  outlet_id              UUID NOT NULL,
  menu_item_id           UUID NOT NULL,
  menu_item_variation_id UUID,
  section_id             UUID,
  channel_code           TEXT CHECK (channel_code IS NULL OR channel_code = upper(channel_code)),
  price_minor            BIGINT NOT NULL CHECK (price_minor >= 0),
  updated_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (menu_item_id, tenant_id, outlet_id) REFERENCES menu_items(id, tenant_id, outlet_id) ON DELETE CASCADE,
  FOREIGN KEY (menu_item_variation_id, tenant_id, outlet_id) REFERENCES menu_item_variations(id, tenant_id, outlet_id) ON DELETE CASCADE,
  FOREIGN KEY (section_id, tenant_id, outlet_id) REFERENCES floor_sections(id, tenant_id, outlet_id) ON DELETE CASCADE,
  CHECK (section_id IS NOT NULL OR channel_code IS NOT NULL)
);
CREATE UNIQUE INDEX idx_menu_item_price_overrides_unique
  ON menu_item_price_overrides(
    outlet_id,
    menu_item_id,
    COALESCE(menu_item_variation_id, '00000000-0000-0000-0000-000000000000'::uuid),
    COALESCE(section_id, '00000000-0000-0000-0000-000000000000'::uuid),
    COALESCE(channel_code, '')
  );
CREATE INDEX idx_menu_item_price_overrides_outlet ON menu_item_price_overrides(outlet_id, menu_item_id);
CREATE INDEX idx_menu_item_price_overrides_section ON menu_item_price_overrides(section_id) WHERE section_id IS NOT NULL;
CREATE INDEX idx_menu_item_price_overrides_var ON menu_item_price_overrides(menu_item_variation_id) WHERE menu_item_variation_id IS NOT NULL;
CREATE TRIGGER trg_menu_item_price_overrides_updated_at
  BEFORE UPDATE ON menu_item_price_overrides FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE discounts (
  id                        UUID PRIMARY KEY DEFAULT uuidv7(),
  tenant_id                 UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  outlet_id                 UUID NOT NULL,
  name                      TEXT NOT NULL CHECK (char_length(btrim(name)) >= 1),
  discount_type             TEXT NOT NULL CHECK (discount_type IN ('PERCENT_BPS', 'FLAT_MINOR')),
  value                     BIGINT NOT NULL CHECK (value > 0),
  max_discount_minor        BIGINT CHECK (max_discount_minor IS NULL OR max_discount_minor >= 0),
  min_order_minor           BIGINT NOT NULL DEFAULT 0 CHECK (min_order_minor >= 0),
  order_types               TEXT[] NOT NULL DEFAULT ARRAY['DINE_IN', 'TAKEAWAY', 'DELIVERY']::text[]
                            CHECK (cardinality(order_types) >= 1),
  schedule                  JSONB,
  requires_manager_approval BOOLEAN NOT NULL DEFAULT FALSE,
  is_active                 BOOLEAN NOT NULL DEFAULT TRUE,
  version                   BIGINT NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at                TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at                TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (id, tenant_id, outlet_id),
  FOREIGN KEY (outlet_id, tenant_id) REFERENCES outlets(id, tenant_id) ON DELETE CASCADE
);
CREATE INDEX idx_discounts_outlet ON discounts(outlet_id, is_active, name);
CREATE TRIGGER trg_discounts_updated_at
  BEFORE UPDATE ON discounts FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- =====================================================================
-- POS Operational Data (Offline-First Synced from Master Station)
-- =====================================================================

CREATE TABLE customers (
  id                   UUID PRIMARY KEY DEFAULT uuidv7(),
  tenant_id            UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  outlet_id            UUID NOT NULL,
  display_name         TEXT NOT NULL CHECK (char_length(btrim(display_name)) >= 1),
  phone                TEXT NOT NULL,
  email                CITEXT,
  gstin                TEXT CHECK (gstin IS NULL OR gstin ~ '^[0-9A-Z]{15}$'),
  credit_limit_minor   BIGINT NOT NULL DEFAULT 0 CHECK (credit_limit_minor >= 0),
  credit_balance_minor BIGINT NOT NULL DEFAULT 0,
  is_credit_allowed    BOOLEAN NOT NULL DEFAULT FALSE,
  is_blocked           BOOLEAN NOT NULL DEFAULT FALSE,
  notes                TEXT NOT NULL DEFAULT '',
  created_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (id, tenant_id, outlet_id),
  FOREIGN KEY (outlet_id, tenant_id) REFERENCES outlets(id, tenant_id) ON DELETE CASCADE
);
CREATE INDEX idx_customers_outlet_phone ON customers(outlet_id, phone);
CREATE TRIGGER trg_customers_updated_at
  BEFORE UPDATE ON customers FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE customer_ledger_entries (
  id              UUID PRIMARY KEY DEFAULT uuidv7(),
  tenant_id       UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  outlet_id       UUID NOT NULL,
  customer_id     UUID NOT NULL,
  entry_type      TEXT NOT NULL CHECK (entry_type IN ('DEBIT_SALE', 'CREDIT_PAYMENT', 'ADJUSTMENT')),
  amount_minor    BIGINT NOT NULL CHECK (entry_type = 'ADJUSTMENT' OR amount_minor > 0),
  reference_id    UUID,
  notes           TEXT NOT NULL DEFAULT '',
  created_by_name TEXT NOT NULL DEFAULT '',
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (customer_id, tenant_id, outlet_id) REFERENCES customers(id, tenant_id, outlet_id) ON DELETE CASCADE
);
CREATE INDEX idx_customer_ledger_entries_customer ON customer_ledger_entries(customer_id, created_at DESC);

CREATE TABLE reservations (
  id           UUID PRIMARY KEY DEFAULT uuidv7(),
  tenant_id    UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  outlet_id    UUID NOT NULL,
  guest_name   TEXT NOT NULL,
  guest_phone  TEXT NOT NULL DEFAULT '',
  party_size   SMALLINT NOT NULL DEFAULT 2 CHECK (party_size > 0),
  reserved_for TIMESTAMPTZ NOT NULL,
  table_id     UUID,
  status       TEXT NOT NULL DEFAULT 'BOOKED' CHECK (status IN ('BOOKED', 'SEATED', 'COMPLETED', 'CANCELLED', 'NO_SHOW')),
  notes        TEXT NOT NULL DEFAULT '',
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (outlet_id, tenant_id) REFERENCES outlets(id, tenant_id) ON DELETE CASCADE
);
CREATE INDEX idx_reservations_outlet_time ON reservations(outlet_id, reserved_for DESC);
CREATE TRIGGER trg_reservations_updated_at
  BEFORE UPDATE ON reservations FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE waitlist_entries (
  id                  UUID PRIMARY KEY DEFAULT uuidv7(),
  tenant_id           UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  outlet_id           UUID NOT NULL,
  guest_name          TEXT NOT NULL,
  guest_phone         TEXT NOT NULL DEFAULT '',
  party_size          SMALLINT NOT NULL DEFAULT 2 CHECK (party_size > 0),
  quoted_wait_minutes SMALLINT NOT NULL DEFAULT 15 CHECK (quoted_wait_minutes >= 0),
  table_id            UUID,
  status              TEXT NOT NULL DEFAULT 'WAITING' CHECK (status IN ('WAITING', 'SEATED', 'LEFT', 'CANCELLED')),
  notes               TEXT NOT NULL DEFAULT '',
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (outlet_id, tenant_id) REFERENCES outlets(id, tenant_id) ON DELETE CASCADE
);
CREATE INDEX idx_waitlist_outlet_status ON waitlist_entries(outlet_id, status, created_at DESC);
CREATE TRIGGER trg_waitlist_updated_at
  BEFORE UPDATE ON waitlist_entries FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE orders (
  id                   UUID PRIMARY KEY DEFAULT uuidv7(),
  tenant_id            UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  outlet_id            UUID NOT NULL,
  station_id           UUID,
  order_number         TEXT NOT NULL,
  order_channel_code   TEXT NOT NULL DEFAULT 'DINE_IN' CHECK (order_channel_code = upper(order_channel_code)),
  table_id             UUID,
  table_code           TEXT,
  customer_id          UUID,
  guest_name           TEXT NOT NULL DEFAULT '',
  guest_phone          TEXT NOT NULL DEFAULT '',
  delivery_address     TEXT NOT NULL DEFAULT '',
  status               TEXT NOT NULL DEFAULT 'OPEN' CHECK (status IN ('HOLD', 'OPEN', 'BILLED', 'CLOSED', 'CANCELLED')),
  parent_order_id      UUID,
  merged_into_order_id UUID,
  discount_minor       BIGINT NOT NULL DEFAULT 0 CHECK (discount_minor >= 0),
  charges_minor        BIGINT NOT NULL DEFAULT 0 CHECK (charges_minor >= 0),
  applied_charges      JSONB NOT NULL DEFAULT '[]'::jsonb,
  packing_waived       BOOLEAN NOT NULL DEFAULT FALSE,
  estimate_print_count INTEGER NOT NULL DEFAULT 0 CHECK (estimate_print_count >= 0),
  notes                   TEXT NOT NULL DEFAULT '',
  created_by_name         TEXT NOT NULL DEFAULT '',
  source_app_version      TEXT,
  source_protocol_version INTEGER,
  created_at              TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (outlet_id, order_number),
  UNIQUE (id, tenant_id, outlet_id),
  FOREIGN KEY (outlet_id, tenant_id) REFERENCES outlets(id, tenant_id) ON DELETE CASCADE,
  FOREIGN KEY (station_id) REFERENCES outlet_master_stations(id) ON DELETE SET NULL
);
CREATE INDEX idx_orders_outlet_status ON orders(outlet_id, status, updated_at DESC);
CREATE INDEX idx_orders_table_active ON orders(table_id) WHERE table_id IS NOT NULL AND status IN ('HOLD', 'OPEN', 'BILLED');
CREATE INDEX idx_orders_customer ON orders(customer_id) WHERE customer_id IS NOT NULL;
CREATE TRIGGER trg_orders_updated_at
  BEFORE UPDATE ON orders FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE order_items (
  id                            UUID PRIMARY KEY DEFAULT uuidv7(),
  tenant_id                     UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  outlet_id                     UUID NOT NULL,
  order_id                      UUID NOT NULL,
  menu_item_id                  UUID,
  menu_item_variation_id        UUID,
  variation_name                TEXT,
  item_name                     TEXT NOT NULL,
  category_name                 TEXT NOT NULL DEFAULT '',
  dietary_type                  TEXT NOT NULL DEFAULT 'VEG' CHECK (dietary_type IN ('VEG', 'NON_VEG', 'EGG')),
  kitchen_station               TEXT NOT NULL DEFAULT 'KITCHEN',
  unit_price_minor              BIGINT NOT NULL CHECK (unit_price_minor >= 0),
  packing_charge_minor          BIGINT NOT NULL DEFAULT 0 CHECK (packing_charge_minor >= 0),
  packing_charge_mode           TEXT NOT NULL DEFAULT 'PER_ITEM' CHECK (packing_charge_mode IN ('PER_ITEM', 'FLAT')),
  quantity_thousandths          INTEGER NOT NULL CHECK (quantity_thousandths >= 0),
  tax_rate_bps                  INTEGER NOT NULL DEFAULT 0 CHECK (tax_rate_bps BETWEEN 0 AND 10000),
  is_tax_inclusive              BOOLEAN,
  is_discountable               BOOLEAN NOT NULL DEFAULT TRUE,
  selected_modifiers            JSONB NOT NULL DEFAULT '[]'::jsonb,
  note                          TEXT NOT NULL DEFAULT '',
  is_complimentary              BOOLEAN NOT NULL DEFAULT FALSE,
  kitchen_status                TEXT NOT NULL DEFAULT 'STAGED'
                                CHECK (kitchen_status IN ('STAGED', 'PENDING', 'PREPARING', 'READY', 'SERVED', 'VOID')),
  void_reason                   TEXT,
  approved_by_name              TEXT,
  kot_id                        UUID,
  created_at                    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at                    TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (order_id, tenant_id, outlet_id) REFERENCES orders(id, tenant_id, outlet_id) ON DELETE CASCADE
);
CREATE INDEX idx_order_items_order ON order_items(order_id);
CREATE INDEX idx_order_items_kot ON order_items(kot_id) WHERE kot_id IS NOT NULL;
CREATE INDEX idx_order_items_outlet_created ON order_items(outlet_id, created_at DESC);
CREATE INDEX idx_order_items_menu_item ON order_items(menu_item_id) WHERE menu_item_id IS NOT NULL;
CREATE TRIGGER trg_order_items_updated_at
  BEFORE UPDATE ON order_items FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE kitchen_order_tickets (
  id              UUID PRIMARY KEY DEFAULT uuidv7(),
  tenant_id       UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  outlet_id       UUID NOT NULL,
  order_id        UUID NOT NULL,
  kot_number      TEXT NOT NULL,
  station_code    TEXT NOT NULL DEFAULT 'KITCHEN' CHECK (station_code = upper(station_code)),
  kot_type        TEXT NOT NULL CHECK (kot_type IN ('NEW', 'ADDON', 'VOID')),
  kitchen_status  TEXT NOT NULL DEFAULT 'PENDING' CHECK (kitchen_status IN ('PENDING', 'PREPARING', 'READY', 'SERVED', 'VOID')),
  reprint_count   INTEGER NOT NULL DEFAULT 0 CHECK (reprint_count >= 0),
  items           JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_by_name TEXT NOT NULL DEFAULT '',
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (outlet_id, kot_number),
  FOREIGN KEY (order_id, tenant_id, outlet_id) REFERENCES orders(id, tenant_id, outlet_id) ON DELETE CASCADE
);
CREATE INDEX idx_kot_outlet_created ON kitchen_order_tickets(outlet_id, created_at DESC);
CREATE INDEX idx_kot_order ON kitchen_order_tickets(order_id);
CREATE INDEX idx_kot_station_status ON kitchen_order_tickets(outlet_id, station_code, kitchen_status, created_at DESC)
  WHERE kitchen_status IN ('PENDING', 'PREPARING', 'READY');
CREATE INDEX idx_kot_active_status ON kitchen_order_tickets(outlet_id, kitchen_status, created_at DESC)
  WHERE kitchen_status IN ('PENDING', 'PREPARING', 'READY');

CREATE TABLE invoices (
  id                  UUID PRIMARY KEY DEFAULT uuidv7(),
  tenant_id           UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  outlet_id           UUID NOT NULL,
  order_id            UUID NOT NULL,
  invoice_number      TEXT NOT NULL,
  invoice_type        TEXT NOT NULL DEFAULT 'BILL_OF_SUPPLY'
                      CHECK (invoice_type IN ('TAX_INVOICE', 'BILL_OF_SUPPLY', 'CREDIT_NOTE')),
  subtotal_minor      BIGINT NOT NULL DEFAULT 0 CHECK (subtotal_minor >= 0),
  discount_minor      BIGINT NOT NULL DEFAULT 0 CHECK (discount_minor >= 0),
  charges_minor       BIGINT NOT NULL DEFAULT 0 CHECK (charges_minor >= 0),
  charges_breakdown   JSONB NOT NULL DEFAULT '[]'::jsonb,
  tax_minor           BIGINT NOT NULL DEFAULT 0 CHECK (tax_minor >= 0),
  round_off_minor     BIGINT NOT NULL DEFAULT 0,
  grand_total_minor   BIGINT NOT NULL DEFAULT 0 CHECK (grand_total_minor >= 0),
  paid_minor          BIGINT NOT NULL DEFAULT 0 CHECK (paid_minor >= 0),
  refunded_minor      BIGINT NOT NULL DEFAULT 0 CHECK (refunded_minor >= 0),
  tax_breakdown       JSONB NOT NULL DEFAULT '[]'::jsonb,
  line_items          JSONB NOT NULL DEFAULT '[]'::jsonb,
  status              TEXT NOT NULL DEFAULT 'UNPAID' CHECK (status IN ('UNPAID', 'PARTIAL', 'PAID', 'CANCELLED')),
  tax_regime          TEXT NOT NULL DEFAULT 'GST' CHECK (char_length(btrim(tax_regime)) >= 2),
  seller_tax_snapshot JSONB NOT NULL DEFAULT '{}'::jsonb,
  supply_type         TEXT NOT NULL DEFAULT 'B2C' CHECK (supply_type IN ('B2C', 'B2B')),
  buyer_gstin         TEXT CHECK (buyer_gstin IS NULL OR char_length(btrim(buyer_gstin)) BETWEEN 1 AND 32),
  customer_id         UUID,
  original_invoice_id UUID,
  refund_reason       TEXT,
  reprint_count       INTEGER NOT NULL DEFAULT 0 CHECK (reprint_count >= 0),
  original_printed_at     TIMESTAMPTZ,
  created_by_name         TEXT NOT NULL DEFAULT '',
  source_app_version      TEXT,
  source_protocol_version INTEGER,
  created_at              TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (outlet_id, invoice_number),
  UNIQUE (id, tenant_id, outlet_id),
  FOREIGN KEY (order_id, tenant_id, outlet_id) REFERENCES orders(id, tenant_id, outlet_id) ON DELETE CASCADE,
  FOREIGN KEY (original_invoice_id, tenant_id, outlet_id) REFERENCES invoices(id, tenant_id, outlet_id) ON DELETE RESTRICT
);
CREATE UNIQUE INDEX idx_invoices_one_active_per_order
  ON invoices(order_id)
  WHERE status <> 'CANCELLED' AND invoice_type <> 'CREDIT_NOTE';
CREATE INDEX idx_invoices_original_invoice
  ON invoices(original_invoice_id)
  WHERE original_invoice_id IS NOT NULL;
CREATE INDEX idx_invoices_outlet_created ON invoices(outlet_id, created_at DESC);
CREATE INDEX idx_invoices_outlet_active_created
  ON invoices(outlet_id, created_at DESC)
  INCLUDE (grand_total_minor, tax_minor, discount_minor, charges_minor, supply_type)
  WHERE status <> 'CANCELLED';
CREATE INDEX idx_invoices_order ON invoices(order_id);
CREATE INDEX idx_invoices_customer ON invoices(customer_id) WHERE customer_id IS NOT NULL;
CREATE TRIGGER trg_invoices_updated_at
  BEFORE UPDATE ON invoices FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE payments (
  id              UUID PRIMARY KEY DEFAULT uuidv7(),
  tenant_id       UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  outlet_id       UUID NOT NULL,
  invoice_id      UUID NOT NULL,
  order_id        UUID NOT NULL,
  payment_type    TEXT NOT NULL DEFAULT 'PAYMENT' CHECK (payment_type IN ('PAYMENT', 'REFUND')),
  tender_type     TEXT NOT NULL CHECK (tender_type = upper(tender_type)),
  amount_minor    BIGINT NOT NULL CHECK (amount_minor >= 0),
  tendered_minor  BIGINT CHECK (tendered_minor IS NULL OR tendered_minor >= 0),
  tip_minor       BIGINT NOT NULL DEFAULT 0 CHECK (tip_minor >= 0),
  psp_ref         TEXT,
  customer_id             UUID,
  created_by_name         TEXT NOT NULL DEFAULT '',
  source_app_version      TEXT,
  source_protocol_version INTEGER,
  created_at              TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (invoice_id, tenant_id, outlet_id) REFERENCES invoices(id, tenant_id, outlet_id) ON DELETE CASCADE,
  FOREIGN KEY (order_id, tenant_id, outlet_id) REFERENCES orders(id, tenant_id, outlet_id) ON DELETE CASCADE
);
CREATE INDEX idx_payments_invoice ON payments(invoice_id);
CREATE INDEX idx_payments_order ON payments(order_id);
CREATE INDEX idx_payments_outlet_created ON payments(outlet_id, created_at DESC);

CREATE TABLE sync_event_receipts (
  client_event_id     UUID PRIMARY KEY,
  tenant_id           UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  outlet_id           UUID NOT NULL,
  station_id          UUID NOT NULL,
  event_type          TEXT NOT NULL,
  event_version       SMALLINT,
  app_version         TEXT,
  protocol_version    INTEGER,
  attempt_count       INTEGER NOT NULL DEFAULT 1,
  status              TEXT NOT NULL CHECK (status IN ('ACK', 'DEAD_LETTER')),
  error_message       TEXT,
  payload             JSONB,
  resolved_at         TIMESTAMPTZ,
  resolved_by_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (outlet_id, tenant_id) REFERENCES outlets(id, tenant_id) ON DELETE CASCADE
);
CREATE INDEX idx_sync_event_receipts_outlet ON sync_event_receipts(outlet_id, created_at DESC);
CREATE INDEX idx_sync_event_receipts_dead_letter
  ON sync_event_receipts(tenant_id, outlet_id, updated_at DESC)
  WHERE status = 'DEAD_LETTER';
CREATE TRIGGER trg_sync_event_receipts_updated_at
  BEFORE UPDATE ON sync_event_receipts FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE pos_audit_logs (
  id                      UUID PRIMARY KEY DEFAULT uuidv7(),
  tenant_id               UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  outlet_id               UUID NOT NULL,
  station_id              UUID,
  action                  TEXT NOT NULL,
  entity_type             TEXT NOT NULL,
  entity_id               UUID,
  actor_name              TEXT NOT NULL DEFAULT '',
  approved_by_name        TEXT,
  reason                  TEXT NOT NULL DEFAULT '',
  metadata                JSONB NOT NULL DEFAULT '{}'::jsonb,
  source_app_version      TEXT,
  source_protocol_version INTEGER,
  created_at              TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (outlet_id, tenant_id) REFERENCES outlets(id, tenant_id) ON DELETE CASCADE
);
CREATE INDEX idx_pos_audit_logs_outlet ON pos_audit_logs(outlet_id, created_at DESC);

CREATE TABLE cash_shifts (
  id                  UUID PRIMARY KEY DEFAULT uuidv7(),
  tenant_id           UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  outlet_id           UUID NOT NULL,
  station_id          UUID,
  opened_by_name      TEXT NOT NULL DEFAULT '',
  closed_by_name      TEXT,
  opening_cash_minor  BIGINT NOT NULL DEFAULT 0 CHECK (opening_cash_minor >= 0),
  cash_events         JSONB NOT NULL DEFAULT '[]'::jsonb,
  expected_cash_minor BIGINT,
  counted_cash_minor  BIGINT CHECK (counted_cash_minor IS NULL OR counted_cash_minor >= 0),
  variance_minor      BIGINT,
  status              TEXT NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'CLOSED')),
  opened_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
  closed_at           TIMESTAMPTZ,
  FOREIGN KEY (outlet_id, tenant_id) REFERENCES outlets(id, tenant_id) ON DELETE CASCADE
);
CREATE INDEX idx_cash_shifts_outlet ON cash_shifts(outlet_id, opened_at DESC);
CREATE INDEX idx_cash_shifts_outlet_closed ON cash_shifts(outlet_id, closed_at DESC) WHERE status = 'CLOSED';
CREATE UNIQUE INDEX idx_cash_shifts_one_open_per_outlet ON cash_shifts(outlet_id) WHERE status = 'OPEN';

CREATE TABLE day_end_reports (
  id                    UUID PRIMARY KEY DEFAULT uuidv7(),
  tenant_id             UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  outlet_id             UUID NOT NULL,
  station_id            UUID,
  business_date         DATE NOT NULL,
  bill_count            INTEGER NOT NULL DEFAULT 0 CHECK (bill_count >= 0),
  bill_seq_min          TEXT,
  bill_seq_max          TEXT,
  grand_total_sum_minor BIGINT NOT NULL DEFAULT 0,
  tax_total_minor       BIGINT NOT NULL DEFAULT 0,
  discount_total_minor  BIGINT NOT NULL DEFAULT 0,
  tender_breakdown      JSONB NOT NULL DEFAULT '{}'::jsonb,
  cash_denominations    JSONB NOT NULL DEFAULT '{}'::jsonb,
  expected_cash_minor   BIGINT NOT NULL DEFAULT 0,
  counted_cash_minor    BIGINT NOT NULL DEFAULT 0,
  variance_minor        BIGINT NOT NULL DEFAULT 0,
  closed_by_name        TEXT NOT NULL DEFAULT '',
  created_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (outlet_id, tenant_id) REFERENCES outlets(id, tenant_id) ON DELETE CASCADE
);
CREATE INDEX idx_day_end_reports_outlet ON day_end_reports(outlet_id, created_at DESC);
CREATE INDEX idx_day_end_reports_outlet_bdate ON day_end_reports(outlet_id, business_date DESC);

-- =====================================================================
-- Track 2: Inventory, Recipes (BOM), Wastage, Stock Counts & Procurement
-- =====================================================================

-- =====================================================================
-- Track 2 v2: Decoupled Inventory, DAG Sub-Recipes, Procurement & AP
-- =====================================================================

CREATE TABLE suppliers (
  id                 UUID PRIMARY KEY DEFAULT uuidv7(),
  tenant_id          UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  name               TEXT NOT NULL CHECK (char_length(btrim(name)) >= 1),
  contact_person     TEXT NOT NULL DEFAULT '',
  phone              TEXT NOT NULL DEFAULT '',
  email              CITEXT,
  gstin              TEXT CHECK (gstin IS NULL OR gstin ~ '^[0-9A-Z]{15}$'),
  address            TEXT NOT NULL DEFAULT '',
  payment_terms_days INTEGER NOT NULL DEFAULT 0 CHECK (payment_terms_days BETWEEN 0 AND 365),
  notes              TEXT NOT NULL DEFAULT '',
  is_active          BOOLEAN NOT NULL DEFAULT TRUE,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (id, tenant_id)
);
CREATE UNIQUE INDEX idx_suppliers_tenant_name
  ON suppliers(tenant_id, lower(name)) WHERE is_active = TRUE;
CREATE INDEX idx_suppliers_tenant_active ON suppliers(tenant_id, is_active, name);
CREATE TRIGGER trg_suppliers_updated_at
  BEFORE UPDATE ON suppliers FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE outlet_doc_sequences (
  tenant_id   UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  outlet_id   UUID NOT NULL,
  doc_type    TEXT NOT NULL CHECK (char_length(btrim(doc_type)) >= 2),
  fiscal_year TEXT NOT NULL CHECK (char_length(btrim(fiscal_year)) >= 2),
  last_seq    BIGINT NOT NULL DEFAULT 0 CHECK (last_seq >= 0),
  PRIMARY KEY (outlet_id, doc_type, fiscal_year),
  FOREIGN KEY (outlet_id, tenant_id) REFERENCES outlets(id, tenant_id) ON DELETE CASCADE
);

CREATE TABLE inventory_items (
  id                     UUID PRIMARY KEY DEFAULT uuidv7(),
  tenant_id              UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  outlet_id              UUID NOT NULL,
  sku                    TEXT,
  name                   TEXT NOT NULL CHECK (char_length(btrim(name)) >= 1),
  category               TEXT NOT NULL DEFAULT 'General',
  storage_area           TEXT NOT NULL DEFAULT 'General',
  sort_order             INTEGER NOT NULL DEFAULT 0,
  item_class             TEXT NOT NULL DEFAULT 'RAW'
                         CHECK (item_class IN ('RAW', 'SEMI_FINISHED', 'PACKAGED', 'CONSUMABLE')),
  base_unit_code         TEXT NOT NULL DEFAULT 'g',
  hsn_code               TEXT,
  gst_rate_bps           INTEGER NOT NULL DEFAULT 0 CHECK (gst_rate_bps BETWEEN 0 AND 5000),
  prep_yield_bps         INTEGER NOT NULL DEFAULT 10000 CHECK (prep_yield_bps BETWEEN 1000 AND 10000),
  shelf_life_days        INTEGER CHECK (shelf_life_days IS NULL OR shelf_life_days >= 0),
  track_expiry           BOOLEAN NOT NULL DEFAULT FALSE,
  min_shelf_life_days    INTEGER NOT NULL DEFAULT 0 CHECK (min_shelf_life_days >= 0),
  preferred_supplier_id  UUID,
  current_stock_th       BIGINT NOT NULL DEFAULT 0,
  par_level_th           BIGINT NOT NULL DEFAULT 0 CHECK (par_level_th >= 0),
  reorder_level_th       BIGINT NOT NULL DEFAULT 0 CHECK (reorder_level_th >= 0),
  avg_unit_cost_mp       BIGINT NOT NULL DEFAULT 0 CHECK (avg_unit_cost_mp >= 0),
  last_purchase_cost_mp  BIGINT NOT NULL DEFAULT 0 CHECK (last_purchase_cost_mp >= 0),
  auto_disabled_by_stock BOOLEAN NOT NULL DEFAULT FALSE,
  is_active              BOOLEAN NOT NULL DEFAULT TRUE,
  version                BIGINT NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (id, tenant_id, outlet_id),
  FOREIGN KEY (outlet_id, tenant_id) REFERENCES outlets(id, tenant_id) ON DELETE CASCADE,
  FOREIGN KEY (preferred_supplier_id, tenant_id) REFERENCES suppliers(id, tenant_id) ON DELETE SET NULL
);
CREATE UNIQUE INDEX idx_inventory_items_outlet_name
  ON inventory_items(outlet_id, lower(name)) WHERE is_active = TRUE;
CREATE INDEX idx_inventory_items_outlet_active ON inventory_items(outlet_id, is_active, item_class, category, name);
CREATE TRIGGER trg_inventory_items_updated_at
  BEFORE UPDATE ON inventory_items FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE inventory_item_units (
  id                  UUID PRIMARY KEY DEFAULT uuidv7(),
  tenant_id           UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  outlet_id           UUID NOT NULL,
  inventory_item_id   UUID NOT NULL,
  unit_code           TEXT NOT NULL CHECK (char_length(btrim(unit_code)) >= 1),
  factor_to_base_th   BIGINT NOT NULL CHECK (factor_to_base_th >= 1),
  is_purchase_default BOOLEAN NOT NULL DEFAULT FALSE,
  is_recipe_default   BOOLEAN NOT NULL DEFAULT FALSE,
  is_count_default    BOOLEAN NOT NULL DEFAULT FALSE,
  UNIQUE (inventory_item_id, unit_code),
  FOREIGN KEY (inventory_item_id, tenant_id, outlet_id) REFERENCES inventory_items(id, tenant_id, outlet_id) ON DELETE CASCADE
);
CREATE INDEX idx_inventory_item_units_outlet ON inventory_item_units(outlet_id);

CREATE TABLE recipes (
  id              UUID PRIMARY KEY DEFAULT uuidv7(),
  tenant_id       UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  outlet_id       UUID NOT NULL,
  target_type     TEXT NOT NULL CHECK (target_type IN ('MENU_ITEM', 'VARIATION', 'ADDON_OPTION', 'INVENTORY_ITEM')),
  target_id       UUID NOT NULL,
  yield_qty_th    BIGINT NOT NULL DEFAULT 1000 CHECK (yield_qty_th >= 1),
  yield_unit_code TEXT NOT NULL DEFAULT 'pcs',
  instructions    TEXT NOT NULL DEFAULT '',
  is_active       BOOLEAN NOT NULL DEFAULT TRUE,
  version         BIGINT NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (id, tenant_id, outlet_id),
  FOREIGN KEY (outlet_id, tenant_id) REFERENCES outlets(id, tenant_id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX idx_recipes_outlet_target_active
  ON recipes(outlet_id, target_type, target_id) WHERE is_active = TRUE;
CREATE TRIGGER trg_recipes_updated_at
  BEFORE UPDATE ON recipes FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE recipe_lines (
  recipe_id         UUID NOT NULL,
  inventory_item_id UUID NOT NULL,
  tenant_id         UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  outlet_id         UUID NOT NULL,
  unit_code         TEXT NOT NULL,
  input_qty_th      BIGINT NOT NULL CHECK (input_qty_th > 0),
  base_qty_th       BIGINT NOT NULL CHECK (base_qty_th > 0),
  yield_loss_bps    INTEGER NOT NULL DEFAULT 0 CHECK (yield_loss_bps BETWEEN 0 AND 9000),
  PRIMARY KEY (recipe_id, inventory_item_id),
  FOREIGN KEY (recipe_id, tenant_id, outlet_id) REFERENCES recipes(id, tenant_id, outlet_id) ON DELETE CASCADE,
  FOREIGN KEY (inventory_item_id, tenant_id, outlet_id) REFERENCES inventory_items(id, tenant_id, outlet_id) ON DELETE CASCADE
);
CREATE INDEX idx_recipe_lines_outlet ON recipe_lines(outlet_id);

CREATE TABLE stock_batches (
  id                UUID PRIMARY KEY DEFAULT uuidv7(),
  tenant_id         UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  outlet_id         UUID NOT NULL,
  inventory_item_id UUID NOT NULL,
  batch_code        TEXT NOT NULL CHECK (char_length(btrim(batch_code)) >= 1),
  mfg_date          DATE,
  expiry_date       DATE,
  received_qty_th   BIGINT NOT NULL CHECK (received_qty_th >= 0),
  remaining_qty_th  BIGINT NOT NULL CHECK (remaining_qty_th >= 0),
  unit_cost_mp      BIGINT NOT NULL DEFAULT 0 CHECK (unit_cost_mp >= 0),
  source_type       TEXT NOT NULL DEFAULT 'GRN' CHECK (source_type IN ('GRN', 'PRODUCTION', 'OPENING')),
  source_id         UUID,
  grn_id            UUID,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (id, tenant_id, outlet_id),
  FOREIGN KEY (inventory_item_id, tenant_id, outlet_id) REFERENCES inventory_items(id, tenant_id, outlet_id) ON DELETE CASCADE
);
CREATE INDEX idx_stock_batches_fefo
  ON stock_batches(outlet_id, inventory_item_id, expiry_date ASC NULLS LAST)
  WHERE remaining_qty_th > 0;

CREATE TABLE production_batches (
  id                UUID PRIMARY KEY DEFAULT uuidv7(),
  tenant_id         UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  outlet_id         UUID NOT NULL,
  batch_number      TEXT NOT NULL,
  inventory_item_id UUID NOT NULL,
  output_qty_th     BIGINT NOT NULL CHECK (output_qty_th > 0),
  output_unit_code  TEXT NOT NULL,
  output_base_th          BIGINT NOT NULL CHECK (output_base_th > 0),
  expected_output_base_th BIGINT NOT NULL DEFAULT 0,
  yield_variance_bps      INTEGER NOT NULL DEFAULT 0,
  expiry_date             DATE,
  status                  TEXT NOT NULL DEFAULT 'POSTED' CHECK (status IN ('POSTED', 'VOIDED')),
  total_cost_minor        BIGINT NOT NULL DEFAULT 0 CHECK (total_cost_minor >= 0),
  unit_cost_mp      BIGINT NOT NULL DEFAULT 0 CHECK (unit_cost_mp >= 0),
  notes             TEXT NOT NULL DEFAULT '',
  produced_by       TEXT NOT NULL DEFAULT '',
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (outlet_id, batch_number),
  UNIQUE (id, tenant_id, outlet_id),
  FOREIGN KEY (inventory_item_id, tenant_id, outlet_id) REFERENCES inventory_items(id, tenant_id, outlet_id) ON DELETE RESTRICT
);
CREATE INDEX idx_prod_batches_outlet_created ON production_batches(outlet_id, created_at DESC);

CREATE TABLE production_batch_inputs (
  id                  UUID PRIMARY KEY DEFAULT uuidv7(),
  tenant_id           UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  outlet_id           UUID NOT NULL,
  production_batch_id UUID NOT NULL,
  inventory_item_id   UUID NOT NULL,
  base_qty_th         BIGINT NOT NULL CHECK (base_qty_th > 0),
  cost_minor          BIGINT NOT NULL DEFAULT 0 CHECK (cost_minor >= 0),
  FOREIGN KEY (production_batch_id, tenant_id, outlet_id) REFERENCES production_batches(id, tenant_id, outlet_id) ON DELETE CASCADE,
  FOREIGN KEY (inventory_item_id, tenant_id, outlet_id) REFERENCES inventory_items(id, tenant_id, outlet_id) ON DELETE RESTRICT
);

CREATE TABLE stock_ledger (
  id                UUID PRIMARY KEY DEFAULT uuidv7(),
  tenant_id         UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  outlet_id         UUID NOT NULL,
  idempotency_key   TEXT NOT NULL,
  inventory_item_id UUID NOT NULL,
  movement_type     TEXT NOT NULL CHECK (movement_type IN (
                      'OPENING', 'GRN', 'DIRECT_PURCHASE', 'PURCHASE_RETURN',
                      'SALE_DEPLETION', 'REFUND_RESTOCK',
                      'PRODUCTION_CONSUME', 'PRODUCTION_OUTPUT', 'PRODUCTION_VOID',
                      'WASTAGE', 'COUNT_VARIANCE', 'MANUAL_ADJ'
                    )),
  unit_code         TEXT NOT NULL,
  input_qty_th      BIGINT NOT NULL,
  base_delta_th     BIGINT NOT NULL,
  unit_cost_mp      BIGINT NOT NULL DEFAULT 0,
  total_cost_minor  BIGINT NOT NULL DEFAULT 0,
  batch_id          UUID,
  reference_type    TEXT NOT NULL DEFAULT 'MANUAL',
  reference_id      UUID,
  notes             TEXT NOT NULL DEFAULT '',
  actor_name        TEXT NOT NULL DEFAULT '',
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (outlet_id, idempotency_key),
  FOREIGN KEY (outlet_id, tenant_id) REFERENCES outlets(id, tenant_id) ON DELETE CASCADE,
  FOREIGN KEY (inventory_item_id, tenant_id, outlet_id) REFERENCES inventory_items(id, tenant_id, outlet_id) ON DELETE CASCADE
);
CREATE INDEX idx_stock_ledger_outlet_created ON stock_ledger(outlet_id, created_at DESC);
CREATE INDEX idx_stock_ledger_item_time ON stock_ledger(inventory_item_id, created_at DESC);
CREATE INDEX idx_stock_ledger_type_time ON stock_ledger(outlet_id, movement_type, created_at DESC);

CREATE TABLE wastage_logs (
  id                UUID PRIMARY KEY DEFAULT uuidv7(),
  tenant_id         UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  outlet_id         UUID NOT NULL,
  inventory_item_id UUID,
  menu_item_id      UUID,
  unit_code         TEXT NOT NULL DEFAULT 'g',
  input_qty_th      BIGINT NOT NULL CHECK (input_qty_th > 0),
  base_qty_th       BIGINT NOT NULL CHECK (base_qty_th > 0),
  reason            TEXT NOT NULL CHECK (char_length(btrim(reason)) >= 1),
  cost_minor        BIGINT NOT NULL DEFAULT 0 CHECK (cost_minor >= 0),
  notes             TEXT NOT NULL DEFAULT '',
  actor_name        TEXT NOT NULL DEFAULT '',
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (outlet_id, tenant_id) REFERENCES outlets(id, tenant_id) ON DELETE CASCADE,
  FOREIGN KEY (inventory_item_id, tenant_id, outlet_id) REFERENCES inventory_items(id, tenant_id, outlet_id) ON DELETE RESTRICT,
  CHECK (inventory_item_id IS NOT NULL OR menu_item_id IS NOT NULL)
);
CREATE INDEX idx_wastage_logs_outlet_created ON wastage_logs(outlet_id, created_at DESC);

CREATE TABLE stock_counts (
  id                         UUID PRIMARY KEY DEFAULT uuidv7(),
  tenant_id                  UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  outlet_id                  UUID NOT NULL,
  count_number               TEXT NOT NULL,
  storage_area               TEXT,
  is_blind                   BOOLEAN NOT NULL DEFAULT TRUE,
  count_scope                TEXT NOT NULL DEFAULT 'FULL' CHECK (count_scope IN ('FULL', 'AREA', 'CYCLE')),
  period_start               TIMESTAMPTZ,
  period_end                 TIMESTAMPTZ,
  status                     TEXT NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'POSTED')),
  variance_cost_minor        BIGINT NOT NULL DEFAULT 0,
  unexplained_variance_minor BIGINT NOT NULL DEFAULT 0,
  notes                      TEXT NOT NULL DEFAULT '',
  counted_by                 TEXT NOT NULL DEFAULT '',
  posted_at                  TIMESTAMPTZ,
  created_at                 TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (outlet_id, count_number),
  UNIQUE (id, tenant_id, outlet_id),
  FOREIGN KEY (outlet_id, tenant_id) REFERENCES outlets(id, tenant_id) ON DELETE CASCADE
);
CREATE INDEX idx_stock_counts_outlet_created ON stock_counts(outlet_id, created_at DESC);

CREATE TABLE stock_count_items (
  id                         UUID PRIMARY KEY DEFAULT uuidv7(),
  tenant_id                  UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  outlet_id                  UUID NOT NULL,
  stock_count_id             UUID NOT NULL,
  inventory_item_id          UUID NOT NULL,
  unit_code                  TEXT,
  input_counted_qty_th       BIGINT,
  system_qty_th              BIGINT NOT NULL,
  counted_qty_th             BIGINT NOT NULL CHECK (counted_qty_th >= 0),
  variance_qty_th            BIGINT NOT NULL,
  variance_cost_minor        BIGINT NOT NULL DEFAULT 0,
  theoretical_usage_th       BIGINT NOT NULL DEFAULT 0,
  logged_wastage_th          BIGINT NOT NULL DEFAULT 0,
  unexplained_variance_th    BIGINT NOT NULL DEFAULT 0,
  unexplained_variance_minor BIGINT NOT NULL DEFAULT 0,
  FOREIGN KEY (stock_count_id, tenant_id, outlet_id) REFERENCES stock_counts(id, tenant_id, outlet_id) ON DELETE CASCADE,
  FOREIGN KEY (inventory_item_id, tenant_id, outlet_id) REFERENCES inventory_items(id, tenant_id, outlet_id) ON DELETE CASCADE
);

CREATE TABLE supplier_item_prices (
  id                UUID PRIMARY KEY DEFAULT uuidv7(),
  tenant_id         UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  outlet_id         UUID NOT NULL,
  supplier_id       UUID NOT NULL,
  inventory_item_id UUID NOT NULL,
  unit_code         TEXT NOT NULL,
  unit_cost_minor   BIGINT NOT NULL CHECK (unit_cost_minor >= 0),
  base_unit_cost_mp BIGINT NOT NULL DEFAULT 0 CHECK (base_unit_cost_mp >= 0),
  recorded_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (supplier_id, tenant_id) REFERENCES suppliers(id, tenant_id) ON DELETE CASCADE,
  FOREIGN KEY (inventory_item_id, tenant_id, outlet_id) REFERENCES inventory_items(id, tenant_id, outlet_id) ON DELETE CASCADE
);
CREATE INDEX idx_supplier_item_prices_lookup
  ON supplier_item_prices(outlet_id, supplier_id, inventory_item_id, recorded_at DESC);

CREATE TABLE purchase_orders (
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
CREATE INDEX idx_purchase_orders_outlet_created ON purchase_orders(outlet_id, created_at DESC);
CREATE TRIGGER trg_purchase_orders_updated_at
  BEFORE UPDATE ON purchase_orders FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE purchase_order_items (
  id                UUID PRIMARY KEY DEFAULT uuidv7(),
  tenant_id         UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  outlet_id         UUID NOT NULL,
  po_id             UUID NOT NULL,
  inventory_item_id UUID NOT NULL,
  unit_code         TEXT NOT NULL,
  input_qty_th      BIGINT NOT NULL CHECK (input_qty_th > 0),
  base_qty_th       BIGINT NOT NULL CHECK (base_qty_th > 0),
  received_base_th  BIGINT NOT NULL DEFAULT 0 CHECK (received_base_th >= 0),
  unit_cost_minor   BIGINT NOT NULL DEFAULT 0 CHECK (unit_cost_minor >= 0),
  tax_rate_bps      INTEGER NOT NULL DEFAULT 0 CHECK (tax_rate_bps BETWEEN 0 AND 5000),
  line_total_minor  BIGINT NOT NULL DEFAULT 0 CHECK (line_total_minor >= 0),
  notes             TEXT NOT NULL DEFAULT '',
  FOREIGN KEY (po_id, tenant_id, outlet_id) REFERENCES purchase_orders(id, tenant_id, outlet_id) ON DELETE CASCADE,
  FOREIGN KEY (inventory_item_id, tenant_id, outlet_id) REFERENCES inventory_items(id, tenant_id, outlet_id) ON DELETE RESTRICT
);

CREATE TABLE goods_receipt_notes (
  id                 UUID PRIMARY KEY DEFAULT uuidv7(),
  tenant_id          UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  outlet_id          UUID NOT NULL,
  grn_number         TEXT NOT NULL,
  po_id              UUID,
  supplier_id        UUID,
  is_direct_purchase BOOLEAN NOT NULL DEFAULT FALSE,
  payment_status        TEXT NOT NULL DEFAULT 'UNPAID' CHECK (payment_status IN ('UNPAID', 'PARTIAL', 'PAID')),
  payment_mode          TEXT,
  paid_minor            BIGINT NOT NULL DEFAULT 0 CHECK (paid_minor >= 0),
  due_date              DATE,
  invoice_ref           TEXT NOT NULL DEFAULT '',
  place_of_supply_state TEXT,
  subtotal_minor        BIGINT NOT NULL DEFAULT 0 CHECK (subtotal_minor >= 0),
  discount_minor        BIGINT NOT NULL DEFAULT 0 CHECK (discount_minor >= 0),
  freight_minor         BIGINT NOT NULL DEFAULT 0 CHECK (freight_minor >= 0),
  tax_minor             BIGINT NOT NULL DEFAULT 0 CHECK (tax_minor >= 0),
  cgst_minor            BIGINT NOT NULL DEFAULT 0 CHECK (cgst_minor >= 0),
  sgst_minor            BIGINT NOT NULL DEFAULT 0 CHECK (sgst_minor >= 0),
  igst_minor            BIGINT NOT NULL DEFAULT 0 CHECK (igst_minor >= 0),
  round_off_minor       BIGINT NOT NULL DEFAULT 0,
  total_minor           BIGINT NOT NULL DEFAULT 0 CHECK (total_minor >= 0),
  notes                 TEXT NOT NULL DEFAULT '',
  received_by           TEXT NOT NULL DEFAULT '',
  received_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (outlet_id, grn_number),
  UNIQUE (id, tenant_id, outlet_id),
  FOREIGN KEY (outlet_id, tenant_id) REFERENCES outlets(id, tenant_id) ON DELETE CASCADE,
  FOREIGN KEY (po_id, tenant_id, outlet_id) REFERENCES purchase_orders(id, tenant_id, outlet_id) ON DELETE SET NULL,
  FOREIGN KEY (supplier_id, tenant_id) REFERENCES suppliers(id, tenant_id) ON DELETE RESTRICT
);
CREATE INDEX idx_grn_outlet_received ON goods_receipt_notes(outlet_id, received_at DESC);
CREATE UNIQUE INDEX idx_grn_outlet_supplier_invoice
  ON goods_receipt_notes(outlet_id, supplier_id, lower(btrim(invoice_ref)))
  WHERE supplier_id IS NOT NULL AND char_length(btrim(invoice_ref)) > 0;

CREATE TABLE grn_items (
  id                UUID PRIMARY KEY DEFAULT uuidv7(),
  tenant_id         UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  outlet_id         UUID NOT NULL,
  grn_id             UUID NOT NULL,
  po_item_id         UUID REFERENCES purchase_order_items(id) ON DELETE SET NULL,
  ordered_base_th    BIGINT,
  inventory_item_id  UUID NOT NULL,
  unit_code          TEXT NOT NULL,
  input_qty_th       BIGINT NOT NULL CHECK (input_qty_th > 0),
  base_qty_th        BIGINT NOT NULL CHECK (base_qty_th > 0),
  unit_cost_minor    BIGINT NOT NULL DEFAULT 0 CHECK (unit_cost_minor >= 0),
  discount_minor     BIGINT NOT NULL DEFAULT 0 CHECK (discount_minor >= 0),
  tax_rate_bps       INTEGER NOT NULL DEFAULT 0 CHECK (tax_rate_bps BETWEEN 0 AND 5000),
  cgst_minor         BIGINT NOT NULL DEFAULT 0 CHECK (cgst_minor >= 0),
  sgst_minor         BIGINT NOT NULL DEFAULT 0 CHECK (sgst_minor >= 0),
  igst_minor         BIGINT NOT NULL DEFAULT 0 CHECK (igst_minor >= 0),
  price_variance_bps INTEGER NOT NULL DEFAULT 0,
  batch_code        TEXT,
  expiry_date       DATE,
  line_total_minor  BIGINT NOT NULL DEFAULT 0 CHECK (line_total_minor >= 0),
  FOREIGN KEY (grn_id, tenant_id, outlet_id) REFERENCES goods_receipt_notes(id, tenant_id, outlet_id) ON DELETE CASCADE,
  FOREIGN KEY (inventory_item_id, tenant_id, outlet_id) REFERENCES inventory_items(id, tenant_id, outlet_id) ON DELETE RESTRICT
);

CREATE TABLE purchase_returns (
  id             UUID PRIMARY KEY DEFAULT uuidv7(),
  tenant_id      UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  outlet_id      UUID NOT NULL,
  return_number  TEXT NOT NULL,
  grn_id         UUID,
  supplier_id    UUID NOT NULL,
  subtotal_minor BIGINT NOT NULL DEFAULT 0 CHECK (subtotal_minor >= 0),
  tax_minor      BIGINT NOT NULL DEFAULT 0 CHECK (tax_minor >= 0),
  cgst_minor     BIGINT NOT NULL DEFAULT 0 CHECK (cgst_minor >= 0),
  sgst_minor     BIGINT NOT NULL DEFAULT 0 CHECK (sgst_minor >= 0),
  igst_minor     BIGINT NOT NULL DEFAULT 0 CHECK (igst_minor >= 0),
  total_minor    BIGINT NOT NULL DEFAULT 0 CHECK (total_minor >= 0),
  status         TEXT NOT NULL DEFAULT 'POSTED' CHECK (status IN ('POSTED', 'VOIDED')),
  reason         TEXT NOT NULL DEFAULT '',
  created_by     TEXT NOT NULL DEFAULT '',
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (outlet_id, return_number),
  UNIQUE (id, tenant_id, outlet_id),
  FOREIGN KEY (outlet_id, tenant_id) REFERENCES outlets(id, tenant_id) ON DELETE CASCADE,
  FOREIGN KEY (grn_id, tenant_id, outlet_id) REFERENCES goods_receipt_notes(id, tenant_id, outlet_id) ON DELETE SET NULL,
  FOREIGN KEY (supplier_id, tenant_id) REFERENCES suppliers(id, tenant_id) ON DELETE RESTRICT
);
CREATE INDEX idx_purchase_returns_outlet_created ON purchase_returns(outlet_id, created_at DESC);

CREATE TABLE purchase_return_items (
  id                UUID PRIMARY KEY DEFAULT uuidv7(),
  tenant_id         UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  outlet_id         UUID NOT NULL,
  return_id         UUID NOT NULL,
  inventory_item_id UUID NOT NULL,
  batch_id          UUID,
  unit_code         TEXT NOT NULL,
  input_qty_th      BIGINT NOT NULL CHECK (input_qty_th > 0),
  base_qty_th       BIGINT NOT NULL CHECK (base_qty_th > 0),
  unit_cost_minor   BIGINT NOT NULL DEFAULT 0 CHECK (unit_cost_minor >= 0),
  tax_rate_bps      INTEGER NOT NULL DEFAULT 0 CHECK (tax_rate_bps BETWEEN 0 AND 5000),
  tax_minor         BIGINT NOT NULL DEFAULT 0 CHECK (tax_minor >= 0),
  line_total_minor  BIGINT NOT NULL DEFAULT 0 CHECK (line_total_minor >= 0),
  FOREIGN KEY (return_id, tenant_id, outlet_id) REFERENCES purchase_returns(id, tenant_id, outlet_id) ON DELETE CASCADE,
  FOREIGN KEY (inventory_item_id, tenant_id, outlet_id) REFERENCES inventory_items(id, tenant_id, outlet_id) ON DELETE RESTRICT
);

CREATE TABLE supplier_payments (
  id           UUID PRIMARY KEY DEFAULT uuidv7(),
  tenant_id    UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  outlet_id    UUID NOT NULL,
  supplier_id  UUID NOT NULL,
  grn_id       UUID,
  amount_minor BIGINT NOT NULL CHECK (amount_minor > 0),
  payment_mode TEXT NOT NULL DEFAULT 'BANK',
  reference    TEXT NOT NULL DEFAULT '',
  notes        TEXT NOT NULL DEFAULT '',
  paid_by      TEXT NOT NULL DEFAULT '',
  paid_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (outlet_id, tenant_id) REFERENCES outlets(id, tenant_id) ON DELETE CASCADE,
  FOREIGN KEY (supplier_id, tenant_id) REFERENCES suppliers(id, tenant_id) ON DELETE RESTRICT,
  FOREIGN KEY (grn_id, tenant_id, outlet_id) REFERENCES goods_receipt_notes(id, tenant_id, outlet_id) ON DELETE SET NULL
);
CREATE INDEX idx_supplier_payments_outlet_paid ON supplier_payments(outlet_id, paid_at DESC);

-- Outlet Compliance & Leakage Indexes
CREATE INDEX idx_pos_audit_logs_tenant_action_time
  ON pos_audit_logs(tenant_id, action, created_at DESC);

CREATE INDEX idx_order_items_outlet_leakage
  ON order_items(outlet_id, created_at DESC)
  WHERE kitchen_status = 'VOID' OR is_complimentary = TRUE;

-- =====================================================================
-- Row-Level Security (RLS) — explicit USING and WITH CHECK
-- =====================================================================

DO $$
DECLARE
  tbl TEXT;
BEGIN
  FOREACH tbl IN ARRAY ARRAY[
    'outlets',
    'outlet_licenses',
    'payment_batches',
    'license_transactions',
    'outlet_master_stations',
    'master_station_events',
    'outlet_sync_cursors',
    'outlet_settings',
    'order_channels',
    'outlet_order_channels',
    'payment_methods',
    'outlet_payment_methods',
    'kitchen_stations',
    'cancellation_reasons',
    'cooking_instruction_presets',
    'user_outlet_access',
    'user_outlet_permissions',
    'floor_sections',
    'dining_tables',
    'menu_categories',
    'menu_items',
    'menu_item_variations',
    'addon_groups',
    'addon_options',
    'menu_item_addon_groups',
    'menu_item_price_overrides',
    'discounts',
    'customers',
    'customer_ledger_entries',
    'reservations',
    'waitlist_entries',
    'orders',
    'order_items',
    'kitchen_order_tickets',
    'invoices',
    'payments',
    'sync_event_receipts',
    'pos_audit_logs',
    'cash_shifts',
    'day_end_reports',
    'suppliers',
    'outlet_doc_sequences',
    'inventory_items',
    'inventory_item_units',
    'recipes',
    'recipe_lines',
    'stock_batches',
    'production_batches',
    'production_batch_inputs',
    'stock_ledger',
    'wastage_logs',
    'stock_counts',
    'stock_count_items',
    'supplier_item_prices',
    'purchase_orders',
    'purchase_order_items',
    'goods_receipt_notes',
    'grn_items',
    'purchase_returns',
    'purchase_return_items',
    'supplier_payments'
  ] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', tbl);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', tbl);
    EXECUTE format(
      'CREATE POLICY %I ON %I '
      'USING (current_setting(''app.is_super_admin'', true) = ''true'' OR tenant_id = NULLIF(current_setting(''app.tenant_id'', true), '''')::uuid) '
      'WITH CHECK (current_setting(''app.is_super_admin'', true) = ''true'' OR tenant_id = NULLIF(current_setting(''app.tenant_id'', true), '''')::uuid)',
      tbl || '_isolation',
      tbl
    );
  END LOOP;
END $$;

-- =====================================================================
-- Seed Exact Flat Subscription Plans (No GST, Unlimited Devices)
-- =====================================================================

INSERT INTO license_plans
  (id, code, name, description, price_minor, gst_rate_bps, duration_days, grace_days, sort_order)
VALUES
  (
    '01940000-0000-7000-8000-000000000001',
    'MONTHLY',
    'Monthly Plan',
    '1 month full outlet access with unlimited devices. Flat pricing, no GST.',
    74900,
    0,
    30,
    7,
    1
  ),
  (
    '01940000-0000-7000-8000-000000000002',
    'QUARTERLY',
    'Quarterly Plan',
    '3 months full outlet access with unlimited devices. Save ₹148 vs monthly.',
    209900,
    0,
    90,
    7,
    2
  ),
  (
    '01940000-0000-7000-8000-000000000003',
    'YEARLY',
    'Yearly Plan (1 Month Free)',
    '12 paid months + 1 month free = 13 months total with unlimited devices. Best value.',
    829900,
    0,
    395,
    7,
    3
  )
ON CONFLICT (code) DO NOTHING;

-- =====================================================================
-- Platform-Managed Tax Slabs & Configurable Business Rules
-- (Super Admin editable; synced automatically to all outlets & POS)
-- =====================================================================

CREATE TABLE tax_slabs (
  code           TEXT PRIMARY KEY CHECK (code = upper(btrim(code)) AND char_length(code) BETWEEN 2 AND 32),
  tax_regime     TEXT NOT NULL DEFAULT 'GST' CHECK (tax_regime = upper(btrim(tax_regime)) AND char_length(tax_regime) >= 2),
  label          TEXT NOT NULL CHECK (char_length(btrim(label)) >= 1),
  rate_bps       INTEGER NOT NULL CHECK (rate_bps BETWEEN 0 AND 10000),
  cess_bps       INTEGER NOT NULL DEFAULT 0 CHECK (cess_bps BETWEEN 0 AND 10000),
  components     JSONB NOT NULL DEFAULT '[{"code":"CGST","name":"CGST","share_bps":5000},{"code":"SGST","name":"SGST","share_bps":5000}]'::jsonb,
  is_default     BOOLEAN NOT NULL DEFAULT FALSE,
  effective_from DATE,
  effective_to   DATE,
  sort_order     SMALLINT NOT NULL DEFAULT 0,
  is_active      BOOLEAN NOT NULL DEFAULT TRUE,
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (effective_to IS NULL OR effective_from IS NULL OR effective_to >= effective_from)
);
CREATE UNIQUE INDEX idx_tax_slabs_one_default
  ON tax_slabs(is_default) WHERE is_default = TRUE AND is_active = TRUE;
CREATE TRIGGER trg_tax_slabs_updated_at
  BEFORE UPDATE ON tax_slabs FOR EACH ROW EXECUTE FUNCTION set_updated_at();

INSERT INTO tax_slabs (code, label, rate_bps, cess_bps, components, is_default, sort_order)
VALUES
  ('GST_0',  '0% (Exempt)', 0,    0, '[]'::jsonb, FALSE, 1),
  ('GST_5',  'GST 5%',      500,  0, '[{"code":"CGST","name":"CGST","share_bps":5000},{"code":"SGST","name":"SGST","share_bps":5000}]'::jsonb, TRUE, 2),
  ('GST_12', 'GST 12%',     1200, 0, '[{"code":"CGST","name":"CGST","share_bps":5000},{"code":"SGST","name":"SGST","share_bps":5000}]'::jsonb, FALSE, 3),
  ('GST_18', 'GST 18%',     1800, 0, '[{"code":"CGST","name":"CGST","share_bps":5000},{"code":"SGST","name":"SGST","share_bps":5000}]'::jsonb, FALSE, 4),
  ('GST_28', 'GST 28%',     2800, 0, '[{"code":"CGST","name":"CGST","share_bps":5000},{"code":"SGST","name":"SGST","share_bps":5000}]'::jsonb, FALSE, 5)
ON CONFLICT (code) DO NOTHING;

CREATE TABLE platform_rules (
  rule_key    TEXT PRIMARY KEY CHECK (char_length(btrim(rule_key)) >= 2),
  value       JSONB NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  version     BIGINT NOT NULL DEFAULT 1 CHECK (version >= 1),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TRIGGER trg_platform_rules_updated_at
  BEFORE UPDATE ON platform_rules FOR EACH ROW EXECUTE FUNCTION set_updated_at();

INSERT INTO platform_rules (rule_key, value, description)
VALUES
  ('tax.default_sac_code', '"996331"'::jsonb, 'Fallback HSN/SAC code for prepared restaurant food in GSTR-1'),
  ('tax.gst_states', '{"01":"Jammu & Kashmir","02":"Himachal Pradesh","03":"Punjab","04":"Chandigarh","05":"Uttarakhand","06":"Haryana","07":"Delhi","08":"Rajasthan","09":"Uttar Pradesh","10":"Bihar","11":"Sikkim","12":"Arunachal Pradesh","13":"Nagaland","14":"Manipur","15":"Mizoram","16":"Tripura","17":"Meghalaya","18":"Assam","19":"West Bengal","20":"Jharkhand","21":"Odisha","22":"Chhattisgarh","23":"Madhya Pradesh","24":"Gujarat","26":"Dadra & Nagar Haveli and Daman & Diu","27":"Maharashtra","28":"Andhra Pradesh (Old)","29":"Karnataka","30":"Goa","31":"Lakshadweep","32":"Kerala","33":"Tamil Nadu","34":"Puducherry","35":"Andaman & Nicobar Islands","36":"Telangana","37":"Andhra Pradesh","38":"Ladakh","97":"Other Territory"}'::jsonb, 'Official GSTN state and UT codes'),
  ('tax.registration_rules', '{"REGULAR":{"label":"Regular GST (Tax Invoice)","short_label":"Regular GST","document_type":"TAX_INVOICE","document_title":"TAX INVOICE","collects_tax":true,"prefix":"INV"},"COMPOSITION":{"label":"Composition Scheme (Bill of Supply)","short_label":"Composition","document_type":"BILL_OF_SUPPLY","document_title":"BILL OF SUPPLY","collects_tax":false,"prefix":"BOS"},"UNREGISTERED":{"label":"Unregistered (Bill of Supply)","short_label":"Unregistered","document_type":"BILL_OF_SUPPLY","document_title":"BILL OF SUPPLY","collects_tax":false,"prefix":"BOS"}}'::jsonb, 'Document type and tax-collection behavior per GST registration type'),
  ('billing.rounding_modes', '[{"code":"NEAREST_WHOLE","label":"Nearest ₹1 (Recommended)","short_label":"Nearest ₹1","step_minor":100},{"code":"NONE","label":"Exact paise (No rounding)","short_label":"Exact paise","step_minor":0}]'::jsonb, 'Available grand-total rounding modes and rounding steps in paise'),
  ('billing.invoice_rule46_max_length', '16'::jsonb, 'Recommended max invoice number length (GST Rule 46 warning threshold)'),
  ('billing.invoice_template_max_length', '24'::jsonb, 'Hard max length for invoice number template string'),
  ('catalog.tags', '[{"code":"JAIN","label":"Jain"},{"code":"VEGAN","label":"Vegan"},{"code":"SPICY","label":"Spicy"},{"code":"MILD","label":"Mild"},{"code":"GLUTEN_FREE","label":"Gluten Free"},{"code":"BESTSELLER","label":"Bestseller"},{"code":"CHEF_SPECIAL","label":"Chef Special"},{"code":"NEW","label":"New"},{"code":"CONTAINS_NUTS","label":"Contains Nuts"},{"code":"DAIRY","label":"Dairy"}]'::jsonb, 'Allowed dish tags across web and POS'),
  ('catalog.units', '["pcs","plate","kg","g","l","ml","portion","box"]'::jsonb, 'Allowed menu item unit labels'),
  ('catalog.dietary_types', '[{"code":"VEG","label":"Veg"},{"code":"NON_VEG","label":"Non-Veg"},{"code":"EGG","label":"Egg"}]'::jsonb, 'Allowed dietary classifications'),
  ('catalog.item_kinds', '[{"code":"PREPARED","label":"Prepared Food"},{"code":"PACKAGED","label":"Packaged / MRP"}]'::jsonb, 'Allowed menu item kinds for HSN/SAC classification'),
  ('floorplan.limits', '{"max_seat_capacity":50,"max_service_charge_bps":2500,"max_bulk_batch":50,"max_bulk_action_ids":200}'::jsonb, 'Operational limits for dining sections and tables'),
  ('kds.limits', '{"warning_min":1,"warning_max":240,"overdue_min":1,"overdue_max":360}'::jsonb, 'Allowed KDS warning and overdue minute bounds'),
  ('licensing.payment_modes', '["UPI","NEFT","IMPS","CARD","CASH","RAZORPAY","ADMIN_COMP"]'::jsonb, 'Allowed SaaS subscription payment modes'),
  ('inventory.wastage_reasons', '["SPOILAGE","OVER_PREP","DROPPED","EXPIRED","STAFF_MEAL","OTHER"]'::jsonb, 'Allowed wastage log reason codes'),
  ('menu.addon_max_quantity_per_option', '20'::jsonb, 'Maximum selectable quantity per add-on option')
ON CONFLICT (rule_key) DO NOTHING;
