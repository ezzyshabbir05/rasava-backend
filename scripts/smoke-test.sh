#!/usr/bin/env bash
# Rasava Cloud API — Live Integration Smoke Test
# Usage: bash backend/scripts/smoke-test.sh [https://api.rasava.in]
set -euo pipefail

API="${1:-https://api.rasava.in}"
TS="$(date +%s)"
PASS="SmokeTest@12345"

echo "1) Health & Readiness..."
curl -fsS "$API/healthz" | grep -q '"status":"ok"'
curl -fsS "$API/readyz" | grep -q '"status":"ready"'
curl -fsS "$API/api/v1/time" | grep -q '"server_unix"'
echo "   OK"

echo "2) Register Tenant A & Tenant B..."
REG_A=$(curl -fsS -c /tmp/rasava_a.jar -X POST "$API/api/v1/auth/register" \
  -H 'Content-Type: application/json' \
  -d "{\"business_name\":\"Smoke A\",\"full_name\":\"Owner A\",\"email\":\"smoke_a_${TS}@example.in\",\"phone\":\"9876543210\",\"password\":\"${PASS}\",\"outlet_name\":\"Outlet A\",\"address_line1\":\"12 MG Road\",\"city\":\"Bengaluru\",\"state_name\":\"Karnataka\",\"pincode\":\"560001\",\"gstin\":\"29ABCDE1234F1Z5\"}")
TOKEN_A=$(echo "$REG_A" | python3 -c "import sys,json; print(json.load(sys.stdin)['access_token'])")

OUTLET_A=$(curl -fsS -H "Authorization: Bearer $TOKEN_A" "$API/api/v1/outlets" | python3 -c "import sys,json; print(json.load(sys.stdin)[0]['id'])")

REG_B=$(curl -fsS -c /tmp/rasava_b.jar -X POST "$API/api/v1/auth/register" \
  -H 'Content-Type: application/json' \
  -d "{\"business_name\":\"Smoke B\",\"full_name\":\"Owner B\",\"email\":\"smoke_b_${TS}@example.in\",\"phone\":\"9876543211\",\"password\":\"${PASS}\",\"outlet_name\":\"Outlet B\",\"address_line1\":\"44 Anna Salai\",\"city\":\"Chennai\",\"state_name\":\"Tamil Nadu\",\"pincode\":\"600002\"}")
TOKEN_B=$(echo "$REG_B" | python3 -c "import sys,json; print(json.load(sys.stdin)['access_token'])")
echo "   OK (Outlet A: $OUTLET_A)"

echo "3) Verify RLS Isolation (Tenant B cannot read Outlet A)..."
STATUS_RLS=$(curl -s -o /dev/null -w "%{http_code}" -H "Authorization: Bearer $TOKEN_B" "$API/api/v1/outlets/$OUTLET_A/license")
test "$STATUS_RLS" -eq 404 -o "$STATUS_RLS" -eq 403
echo "   OK (HTTP $STATUS_RLS)"

echo "4) Verify Compliance Lock (Owner cannot alter Legal Name / GSTIN)..."
STATUS_LOCK=$(curl -s -o /dev/null -w "%{http_code}" -X PATCH "$API/api/v1/outlets/$OUTLET_A" \
  -H "Authorization: Bearer $TOKEN_A" -H 'Content-Type: application/json' \
  -d '{"legal_name":"Tampered Entity Ltd"}')
test "$STATUS_LOCK" -eq 403
echo "   OK (HTTP 403 COMPLIANCE_LOCKED)"

echo "5) Verify Single Cookie Refresh (rasava_rt)..."
curl -fsS -b /tmp/rasava_a.jar -X POST "$API/api/v1/auth/refresh" | grep -q '"access_token"'
rm -f /tmp/rasava_a.jar /tmp/rasava_b.jar
echo "   OK"

echo "ALL SMOKE TESTS PASSED!"
