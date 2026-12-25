#!/usr/bin/env bash
set -euo pipefail

# =====================================================================
# Rasava POS Backend — Dev Full Reset Script
# Wipes the PostgreSQL 19 volume, rebuilds `rasava-api`, runs clean
# migrations (`0001_init.sql`, `0002_phase2_catalog_floorplan.sql`),
# re-bootstraps SUPER_ADMIN, and seeds a ready-to-use Tenant + Outlet
# with an ACTIVE license via the real API endpoints.
#
# Usage (from /opt/rasava on VPS):
#   chmod +x reset-dev.sh
#   ./reset-dev.sh          # interactive confirmation
#   ./reset-dev.sh --yes    # skip confirmation prompt
#
# Optional env overrides:
#   SEED_BUSINESS_NAME   (default: "Rasava Demo Kitchen")
#   SEED_OWNER_NAME      (default: "Demo Owner")
#   SEED_OWNER_EMAIL     (default: "owner@rasava.in")
#   SEED_OWNER_PASSWORD  (default: "Owner@12345")
#   SEED_OWNER_PHONE     (default: "9876543210")
#   SEED_OUTLET_NAME     (default: "Main Branch")
#   SEED_OUTLET_CODE     (default: "MAIN")
#   SEED_CITY            (default: "Bengaluru")
#   SEED_STATE           (default: "Karnataka")
#   SEED_PINCODE         (default: "560001")
#   SEED_ADDRESS         (default: "12 MG Road")
#   SEED_PLAN_CODE       (default: "YEARLY"; MONTHLY | QUARTERLY | YEARLY)
#   SKIP_SEED=1          (skip owner/outlet/license seeding)
#   ALLOW_RESET=1        (same as --yes)
# =====================================================================

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

AUTO_YES=0
if [[ "${1:-}" == "--yes" || "${1:-}" == "-y" || "${ALLOW_RESET:-0}" == "1" ]]; then
  AUTO_YES=1
fi

if [[ ! -f ".env" ]]; then
  echo "ERROR: ${SCRIPT_DIR}/.env not found. Aborting." >&2
  exit 1
fi

read_env_var() {
  local key="$1"
  local line
  line="$(grep -E "^${key}=" .env | tail -n 1 || true)"
  if [[ -n "$line" ]]; then
    local val="${line#*=}"
    val="${val%$'\r'}"
    if [[ "$val" =~ ^\"(.*)\"$ || "$val" =~ ^\'(.*)\'$ ]]; then
      val="${BASH_REMATCH[1]}"
    fi
    printf '%s' "$val"
  fi
}

json_escape() {
  local s="$1"
  s="${s//\\/\\\\}"
  s="${s//\"/\\\"}"
  s="${s//$'\n'/\\n}"
  s="${s//$'\r'/\\r}"
  s="${s//$'\t'/\\t}"
  printf '%s' "$s"
}

json_str_field() {
  local json="$1"
  local key="$2"
  printf '%s' "$json" \
    | grep -oE "\"${key}\"[[:space:]]*:[[:space:]]*\"[^\"]*\"" \
    | head -n 1 \
    | sed -E 's/.*:[[:space:]]*"([^"]*)"/\1/'
}

if [[ "$AUTO_YES" -ne 1 ]]; then
  echo "WARNING: This will PERMANENTLY DELETE all data in PostgreSQL volume 'pg19_data'"
  echo "         and rebuild/restart rasava-pg19 + rasava-api."
  read -r -p "Type 'RESET' to continue: " CONFIRM
  if [[ "$CONFIRM" != "RESET" ]]; then
    echo "Aborted."
    exit 1
  fi
fi

echo "[1/5] Stopping stack and deleting PostgreSQL volume..."
docker compose down -v --remove-orphans

echo "[2/5] Rebuilding and starting rasava-pg19 + rasava-api..."
docker compose up -d --build

echo "[3/5] Waiting for rasava-api healthcheck..."
for i in $(seq 1 30); do
  STATUS="$(docker inspect --format '{{.State.Health.Status}}' rasava-api 2>/dev/null || echo 'starting')"
  if [[ "$STATUS" == "healthy" ]]; then
    echo "      rasava-api is healthy."
    break
  fi
  if [[ "$i" -eq 30 ]]; then
    echo "ERROR: rasava-api did not become healthy in time (last status: ${STATUS})." >&2
    docker logs --tail 40 rasava-api >&2 || true
    exit 1
  fi
  sleep 2
done

echo "[4/5] Verifying API readiness..."
docker exec rasava-api curl -fsS http://127.0.0.1:8080/readyz
echo ""

if [[ "${SKIP_SEED:-0}" == "1" ]]; then
  echo "[5/5] SKIP_SEED=1 set — skipping demo outlet & license seed."
  docker compose ps
  echo "Done. Clean database initialized with seeded plans and bootstrapped SUPER_ADMIN."
  exit 0
fi

SEED_BUSINESS_NAME="${SEED_BUSINESS_NAME:-Rasava Demo Kitchen}"
SEED_OWNER_NAME="${SEED_OWNER_NAME:-Demo Owner}"
SEED_OWNER_EMAIL="${SEED_OWNER_EMAIL:-owner@rasava.in}"
SEED_OWNER_PASSWORD="${SEED_OWNER_PASSWORD:-Owner@12345}"
SEED_OWNER_PHONE="${SEED_OWNER_PHONE:-9876543210}"
SEED_OUTLET_NAME="${SEED_OUTLET_NAME:-Main Branch}"
SEED_OUTLET_CODE="${SEED_OUTLET_CODE:-MAIN}"
SEED_CITY="${SEED_CITY:-Bengaluru}"
SEED_STATE="${SEED_STATE:-Karnataka}"
SEED_PINCODE="${SEED_PINCODE:-560001}"
SEED_ADDRESS="${SEED_ADDRESS:-12 MG Road}"
SEED_PLAN_CODE="${SEED_PLAN_CODE:-YEARLY}"

echo "[5/5] Seeding demo tenant, outlet (${SEED_OUTLET_NAME}) and ${SEED_PLAN_CODE} license..."

REG_PAYLOAD="$(printf '{"business_name":"%s","full_name":"%s","email":"%s","phone":"%s","password":"%s","outlet_name":"%s","outlet_code":"%s","address_line1":"%s","city":"%s","state_name":"%s","pincode":"%s"}' \
  "$(json_escape "$SEED_BUSINESS_NAME")" \
  "$(json_escape "$SEED_OWNER_NAME")" \
  "$(json_escape "$SEED_OWNER_EMAIL")" \
  "$(json_escape "$SEED_OWNER_PHONE")" \
  "$(json_escape "$SEED_OWNER_PASSWORD")" \
  "$(json_escape "$SEED_OUTLET_NAME")" \
  "$(json_escape "$SEED_OUTLET_CODE")" \
  "$(json_escape "$SEED_ADDRESS")" \
  "$(json_escape "$SEED_CITY")" \
  "$(json_escape "$SEED_STATE")" \
  "$(json_escape "$SEED_PINCODE")")"

REG_RESP="$(printf '%s' "$REG_PAYLOAD" | docker exec -i rasava-api curl -fsS -X POST http://127.0.0.1:8080/api/v1/auth/register \
  -H 'Content-Type: application/json' \
  --data-binary @-)"

OWNER_TOKEN="$(json_str_field "$REG_RESP" "access_token")"
if [[ -z "$OWNER_TOKEN" ]]; then
  echo "ERROR: Failed to obtain owner access token from /api/v1/auth/register." >&2
  echo "Response: ${REG_RESP}" >&2
  exit 1
fi

OUTLETS_RESP="$(docker exec rasava-api curl -fsS -H "Authorization: Bearer ${OWNER_TOKEN}" http://127.0.0.1:8080/api/v1/outlets)"
OUTLET_ID="$(json_str_field "$OUTLETS_RESP" "id")"
if [[ -z "$OUTLET_ID" ]]; then
  echo "ERROR: Failed to read seeded outlet ID from /api/v1/outlets." >&2
  echo "Response: ${OUTLETS_RESP}" >&2
  exit 1
fi

ADMIN_EMAIL="$(read_env_var BOOTSTRAP_ADMIN_EMAIL)"
ADMIN_PASSWORD="$(read_env_var BOOTSTRAP_ADMIN_PASSWORD)"

LICENSE_STATUS="PENDING_ACTIVATION"
VALID_UNTIL=""
RECEIPT_NO=""

if [[ -n "$ADMIN_EMAIL" && -n "$ADMIN_PASSWORD" ]]; then
  ADMIN_LOGIN_PAYLOAD="$(printf '{"email":"%s","password":"%s"}' \
    "$(json_escape "$ADMIN_EMAIL")" \
    "$(json_escape "$ADMIN_PASSWORD")")"

  ADMIN_RESP="$(printf '%s' "$ADMIN_LOGIN_PAYLOAD" | docker exec -i rasava-api curl -fsS -X POST http://127.0.0.1:8080/api/v1/auth/login \
    -H 'Content-Type: application/json' \
    --data-binary @-)"

  ADMIN_TOKEN="$(json_str_field "$ADMIN_RESP" "access_token")"
  if [[ -z "$ADMIN_TOKEN" ]]; then
    echo "ERROR: Failed to log in as BOOTSTRAP_ADMIN_EMAIL (${ADMIN_EMAIL}) to activate license." >&2
    exit 1
  fi

  ACTIVATE_PAYLOAD="$(printf '{"plan_code":"%s","is_comp":true,"payment_mode":"ADMIN_COMP","notes":"Dev reset seed license"}' \
    "$(json_escape "$SEED_PLAN_CODE")")"

  ACTIVATE_RESP="$(printf '%s' "$ACTIVATE_PAYLOAD" | docker exec -i rasava-api curl -fsS -X POST "http://127.0.0.1:8080/api/v1/admin/outlets/${OUTLET_ID}/license/activate" \
    -H "Authorization: Bearer ${ADMIN_TOKEN}" \
    -H 'Content-Type: application/json' \
    -H 'Idempotency-Key: dev-reset-seed-license' \
    --data-binary @-)"

  LICENSE_STATUS="$(json_str_field "$ACTIVATE_RESP" "status")"
  VALID_UNTIL="$(json_str_field "$ACTIVATE_RESP" "valid_until")"
  RECEIPT_NO="$(json_str_field "$ACTIVATE_RESP" "receipt_number")"
  if [[ -z "$LICENSE_STATUS" ]]; then
    echo "WARNING: License activation returned unexpected payload: ${ACTIVATE_RESP}" >&2
    LICENSE_STATUS="UNKNOWN"
  fi
else
  echo "WARNING: BOOTSTRAP_ADMIN_EMAIL or BOOTSTRAP_ADMIN_PASSWORD not set in .env;"
  echo "         seeded outlet remains PENDING_ACTIVATION."
fi

docker compose ps
echo ""
echo "====================================================================="
echo "Clean database initialized & seeded:"
echo "  Owner Email : ${SEED_OWNER_EMAIL}"
echo "  Owner Pass  : ${SEED_OWNER_PASSWORD}"
echo "  Tenant      : ${SEED_BUSINESS_NAME}"
echo "  Outlet      : ${SEED_OUTLET_NAME} (${SEED_OUTLET_CODE}) — ${OUTLET_ID}"
echo "  License     : ${SEED_PLAN_CODE} / ${LICENSE_STATUS}"
if [[ -n "$VALID_UNTIL" ]]; then
  echo "  Valid Until : ${VALID_UNTIL}"
fi
if [[ -n "$RECEIPT_NO" ]]; then
  echo "  Receipt     : ${RECEIPT_NO}"
fi
echo "====================================================================="
