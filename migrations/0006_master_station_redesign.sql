-- =====================================================================
-- Rasava POS Cloud — Master Station Pairing & Identity Redesign (RFC 8628)
-- Strictly 1 permanent Master Billing Station per outlet.
-- Cloud has ZERO tables, enums, routes, or access over secondary devices
-- (Secondary PCs, Captain apps, KDS are managed 100% locally on LAN).
-- =====================================================================

-- 1. Single Master Station lifecycle enums
CREATE TYPE station_status AS ENUM ('UNPAIRED', 'ACTIVE', 'REVOKED');
CREATE TYPE pairing_request_status AS ENUM ('PENDING', 'APPROVED', 'REJECTED', 'EXPIRED', 'CONSUMED');

-- 2. Permanent outlet Master Station identity (EXACTLY 1 row per outlet forever)
CREATE TABLE outlet_master_stations (
  id                    UUID PRIMARY KEY,
  tenant_id             UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  outlet_id             UUID UNIQUE NOT NULL REFERENCES outlets(id) ON DELETE CASCADE,
  station_code          TEXT NOT NULL,            -- Permanent, e.g. MS-OUT001
  display_name          TEXT NOT NULL DEFAULT 'Main Billing Counter',
  status                station_status NOT NULL DEFAULT 'UNPAIRED',
  pairing_generation    INTEGER NOT NULL DEFAULT 0, -- Increments on every link/re-link
  device_pubkey_b64     TEXT,                     -- NULL when UNPAIRED/REVOKED
  hardware_id_hash      TEXT,                     -- Active PC salted SHA-256 hash
  last_hardware_id_hash TEXT,                     -- Remembered after revoke/unlink for "Same PC" badge
  hostname              TEXT,
  os_info               TEXT,
  app_version           TEXT,
  last_ip               TEXT,
  last_seen_at          TIMESTAMPTZ,
  paired_at             TIMESTAMPTZ,
  revoked_at            TIMESTAMPTZ,
  revoked_reason        TEXT,
  created_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, station_code)
);
CREATE UNIQUE INDEX idx_oms_active_pubkey
  ON outlet_master_stations(device_pubkey_b64)
  WHERE status = 'ACTIVE' AND device_pubkey_b64 IS NOT NULL;
CREATE TRIGGER trg_oms_updated_at BEFORE UPDATE ON outlet_master_stations
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- 3. Rotating opaque bearer token (1 row while ACTIVE, deleted on revoke/unlink)
CREATE TABLE master_station_tokens (
  station_id             UUID PRIMARY KEY REFERENCES outlet_master_stations(id) ON DELETE CASCADE,
  token_hash             TEXT UNIQUE NOT NULL,
  prev_token_hash        TEXT UNIQUE,
  prev_token_grace_until TIMESTAMPTZ,
  rotated_at             TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 4. RFC 8628 PC-Initiated Pairing Requests (6-char code + QR -> Web approves)
CREATE TABLE pairing_requests (
  id                  UUID PRIMARY KEY,
  user_code_hash      TEXT UNIQUE NOT NULL,       -- SHA-256 of normalized 6-char code (e.g. K7M4PX)
  user_code_masked    TEXT NOT NULL,              -- e.g. K7M-*** (for audit logs)
  poll_secret_hash    TEXT UNIQUE NOT NULL,       -- SHA-256 of 256-bit secret held ONLY by PC
  device_pubkey_b64   TEXT NOT NULL,
  hardware_id_hash    TEXT,
  hostname            TEXT,
  os_info             TEXT,
  app_version         TEXT,
  ip_address          TEXT,
  status              pairing_request_status NOT NULL DEFAULT 'PENDING',
  approved_tenant_id  UUID REFERENCES tenants(id) ON DELETE CASCADE,
  approved_outlet_id  UUID REFERENCES outlets(id) ON DELETE CASCADE,
  approved_by         UUID REFERENCES users(id),
  approved_at         TIMESTAMPTZ,
  is_same_hardware    BOOLEAN,
  replaced_generation INTEGER,
  rejected_reason     TEXT,
  expires_at          TIMESTAMPTZ NOT NULL,
  consumed_at         TIMESTAMPTZ,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_pairing_requests_active
  ON pairing_requests(status, expires_at)
  WHERE status IN ('PENDING', 'APPROVED');

-- 5. Immutable Station Lifecycle History
CREATE TABLE master_station_events (
  id                 UUID PRIMARY KEY,
  tenant_id          UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  outlet_id          UUID NOT NULL REFERENCES outlets(id) ON DELETE CASCADE,
  station_id         UUID NOT NULL REFERENCES outlet_master_stations(id) ON DELETE CASCADE,
  event_type         TEXT NOT NULL CHECK (event_type IN (
                       'PAIRED', 'RECONNECTED_SAME_PC', 'HARDWARE_REPLACED',
                       'UNLINKED', 'REVOKED', 'TOKEN_ROTATED', 'RENAMED'
                     )),
  pairing_generation INTEGER NOT NULL,
  hostname           TEXT,
  hardware_id_hash   TEXT,
  ip_address         TEXT,
  actor_user_id      UUID,
  actor_role         TEXT,
  reason             TEXT,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_mse_outlet_time ON master_station_events(outlet_id, created_at DESC);

-- 6. Persistent Rate-Limiting Log
CREATE TABLE pairing_attempts (
  id           UUID PRIMARY KEY,
  action       TEXT NOT NULL,                     -- INIT | LOOKUP | APPROVE | POLL
  ip_address   TEXT NOT NULL,
  code_prefix  TEXT,
  outcome      TEXT NOT NULL,
  outlet_id    UUID,
  attempted_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_pairing_attempts_ip_time ON pairing_attempts(action, ip_address, attempted_at DESC);
CREATE INDEX idx_pairing_attempts_time ON pairing_attempts(attempted_at DESC);

-- 7. Backfill 1 permanent station row per existing outlet
INSERT INTO outlet_master_stations (id, tenant_id, outlet_id, station_code, display_name, status)
SELECT gen_random_uuid(), o.tenant_id, o.id, 'MS-' || o.outlet_code, 'Main Billing Counter', 'UNPAIRED'
FROM outlets o
ON CONFLICT (outlet_id) DO NOTHING;

-- 8. Row-Level Security (RLS) on tenant-scoped tables
ALTER TABLE outlet_master_stations ENABLE ROW LEVEL SECURITY;
ALTER TABLE master_station_events ENABLE ROW LEVEL SECURITY;

CREATE POLICY oms_isolation ON outlet_master_stations
  USING (
    current_setting('app.is_super_admin', true) = 'true'
    OR tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  );

CREATE POLICY mse_isolation ON master_station_events
  USING (
    current_setting('app.is_super_admin', true) = 'true'
    OR tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid
  );

-- 9. Drop legacy multi-device tables & enums completely (zero legacy)
DROP TABLE IF EXISTS sync_code_attempts;
DROP TABLE IF EXISTS sync_codes;
DROP TABLE IF EXISTS device_tokens;
DROP TABLE IF EXISTS devices;
DROP TYPE IF EXISTS sync_code_status;
DROP TYPE IF EXISTS device_status;
DROP TYPE IF EXISTS device_role;
