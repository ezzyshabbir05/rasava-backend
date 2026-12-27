#!/usr/bin/env bash
set -euo pipefail

# =====================================================================
# Rasava POS Backend — Dev Full Reset Script
# Wipes the PostgreSQL 19 volume, rebuilds `rasava-api`, runs clean
# migrations, re-bootstraps SUPER_ADMIN, and seeds a ready-to-use
# restaurant via the Admin-only `/api/v1/admin/restaurants` endpoint
# (with active license + auto-created Owner POS staff account + temp password).
#
# Usage (from /opt/rasava on VPS):
#   chmod +x reset-dev.sh
#   ./reset-dev.sh          # interactive confirmation
#   ./reset-dev.sh --yes    # skip confirmation prompt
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
  echo "[5/5] SKIP_SEED=1 set — skipping demo restaurant seed."
  docker compose ps
  exit 0
fi

ADMIN_EMAIL="$(read_env_var BOOTSTRAP_ADMIN_EMAIL)"
ADMIN_PASSWORD="$(read_env_var BOOTSTRAP_ADMIN_PASSWORD)"
if [[ -z "$ADMIN_EMAIL" || -z "$ADMIN_PASSWORD" ]]; then
  echo "WARNING: BOOTSTRAP_ADMIN_EMAIL / BOOTSTRAP_ADMIN_PASSWORD not set; skipping demo restaurant seed."
  docker compose ps
  exit 0
fi

SEED_BUSINESS_NAME="${SEED_BUSINESS_NAME:-Rasava Demo Kitchen}"
SEED_OWNER_NAME="${SEED_OWNER_NAME:-Demo Owner}"
SEED_OWNER_EMAIL="${SEED_OWNER_EMAIL:-owner@rasava.in}"
SEED_OWNER_PHONE="${SEED_OWNER_PHONE:-9876543210}"
SEED_CITY="${SEED_CITY:-Bengaluru}"
SEED_STATE="${SEED_STATE:-Karnataka}"
SEED_PLAN_CODE="${SEED_PLAN_CODE:-YEARLY}"

echo "[5/5] Logging in as Super Admin and onboarding demo restaurant (${SEED_PLAN_CODE})..."

ADMIN_LOGIN_PAYLOAD="$(printf '{"email":"%s","password":"%s"}' \
  "$(json_escape "$ADMIN_EMAIL")" \
  "$(json_escape "$ADMIN_PASSWORD")")"

ADMIN_RESP="$(printf '%s' "$ADMIN_LOGIN_PAYLOAD" | docker exec -i rasava-api curl -fsS -X POST http://127.0.0.1:8080/api/v1/auth/login \
  -H 'Content-Type: application/json' \
  --data-binary @-)"

ADMIN_TOKEN="$(json_str_field "$ADMIN_RESP" "access_token")"
if [[ -z "$ADMIN_TOKEN" ]]; then
  echo "ERROR: Failed to log in as BOOTSTRAP_ADMIN_EMAIL (${ADMIN_EMAIL})." >&2
  exit 1
fi

CREATE_PAYLOAD="$(printf '{"business_name":"%s","owner_name":"%s","phone":"%s","email":"%s","city":"%s","state_name":"%s","plan_code":"%s","is_complimentary":true,"notes":"Dev reset seed restaurant"}' \
  "$(json_escape "$SEED_BUSINESS_NAME")" \
  "$(json_escape "$SEED_OWNER_NAME")" \
  "$(json_escape "$SEED_OWNER_PHONE")" \
  "$(json_escape "$SEED_OWNER_EMAIL")" \
  "$(json_escape "$SEED_CITY")" \
  "$(json_escape "$SEED_STATE")" \
  "$(json_escape "$SEED_PLAN_CODE")")"

CREATE_RESP="$(printf '%s' "$CREATE_PAYLOAD" | docker exec -i rasava-api curl -fsS -X POST http://127.0.0.1:8080/api/v1/admin/restaurants \
  -H "Authorization: Bearer ${ADMIN_TOKEN}" \
  -H 'Content-Type: application/json' \
  --data-binary @-)"

OUTLET_CODE="$(json_str_field "$CREATE_RESP" "outlet_code")"
TEMP_PASS="$(json_str_field "$CREATE_RESP" "temp_password")"
STAFF_USER="$(json_str_field "$CREATE_RESP" "staff_username")"
STAFF_PASS="$(json_str_field "$CREATE_RESP" "staff_password")"
LICENSE_STATUS="$(json_str_field "$CREATE_RESP" "status")"

docker compose ps
echo ""
echo "====================================================================="
echo "Clean database initialized & demo restaurant onboarded:"
echo "  Owner Email : ${SEED_OWNER_EMAIL}"
echo "  Temp Pass   : ${TEMP_PASS}  (triggers first-login Setup Wizard)"
echo "  POS User    : ${STAFF_USER}"
echo "  POS Pass    : ${STAFF_PASS}"
echo "  Outlet Code : ${OUTLET_CODE}"
echo "  License     : ${SEED_PLAN_CODE} / ${LICENSE_STATUS}"
echo "====================================================================="
