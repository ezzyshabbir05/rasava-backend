#!/usr/bin/env bash
# Rasava Cloud API — Live Integration Smoke Test
# Usage:
#   TENANT_A_EMAIL=... TENANT_A_PASSWORD=... TENANT_B_EMAIL=... TENANT_B_PASSWORD=... \
#     bash backend/scripts/smoke-test.sh [https://api.rasava.in]
set -euo pipefail

API="${1:-https://api.rasava.in}"
JAR_A="$(mktemp /tmp/rasava_a.XXXXXX)"
JAR_B="$(mktemp /tmp/rasava_b.XXXXXX)"
cleanup() {
  rm -f "$JAR_A" "$JAR_B"
}
trap cleanup EXIT

echo "1) Health, Readiness & Time..."
curl -fsS "$API/healthz" | grep -q '"status":"ok"'
curl -fsS "$API/readyz" | grep -q '"status":"ready"'
curl -fsS "$API/api/v1/time" | grep -q '"server_unix"'
echo "   OK"

if [[ -z "${TENANT_A_EMAIL:-}" || -z "${TENANT_A_PASSWORD:-}" || -z "${TENANT_B_EMAIL:-}" || -z "${TENANT_B_PASSWORD:-}" ]]; then
  echo "2) Auth/RLS checks skipped (set TENANT_A_EMAIL/PASSWORD and TENANT_B_EMAIL/PASSWORD to run)."
  exit 0
fi

echo "2) Login Tenant A & Tenant B..."
LOGIN_A=$(curl -fsS -c "$JAR_A" -X POST "$API/api/v1/auth/login" \
  -H 'Content-Type: application/json' \
  -d "{\"email\":\"${TENANT_A_EMAIL}\",\"password\":\"${TENANT_A_PASSWORD}\"}")
TOKEN_A=$(echo "$LOGIN_A" | python3 -c "import sys,json; print(json.load(sys.stdin)['access_token'])")
OUTLET_A=$(curl -fsS -H "Authorization: Bearer $TOKEN_A" "$API/api/v1/outlets" | python3 -c "import sys,json; print(json.load(sys.stdin)[0]['id'])")

LOGIN_B=$(curl -fsS -c "$JAR_B" -X POST "$API/api/v1/auth/login" \
  -H 'Content-Type: application/json' \
  -d "{\"email\":\"${TENANT_B_EMAIL}\",\"password\":\"${TENANT_B_PASSWORD}\"}")
TOKEN_B=$(echo "$LOGIN_B" | python3 -c "import sys,json; print(json.load(sys.stdin)['access_token'])")
echo "   OK (Outlet A: $OUTLET_A)"

echo "3) Verify RLS Isolation (Tenant B cannot read Outlet A)..."
STATUS_RLS=$(curl -s -o /dev/null -w "%{http_code}" -H "Authorization: Bearer $TOKEN_B" "$API/api/v1/outlets/$OUTLET_A/license")
test "$STATUS_RLS" -eq 404 -o "$STATUS_RLS" -eq 403
echo "   OK (HTTP $STATUS_RLS)"

echo "4) Verify Cross-Tenant Analytics Isolation..."
STATUS_HO=$(curl -s -o /dev/null -w "%{http_code}" -H "Authorization: Bearer $TOKEN_B" "$API/api/v1/outlets/$OUTLET_A/reports/gstr1?from=2026-01-01&to=2026-12-31")
test "$STATUS_HO" -eq 404 -o "$STATUS_HO" -eq 403
echo "   OK (HTTP $STATUS_HO)"

echo "5) Verify Single Cookie Refresh (rasava_rt)..."
curl -fsS -b "$JAR_A" -X POST "$API/api/v1/auth/refresh" | grep -q '"access_token"'
echo "   OK"

echo "ALL SMOKE TESTS PASSED!"
