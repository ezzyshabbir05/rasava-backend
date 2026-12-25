#!/usr/bin/env bash
set -euo pipefail

# =====================================================================
# Rasava POS Backend — Dev Full Reset Script
# Wipes the PostgreSQL 19 volume, rebuilds `rasava-api`, runs clean
# migrations (`0001_init_core.sql`), and re-bootstraps SUPER_ADMIN.
#
# Usage (from /opt/rasava on VPS):
#   chmod +x reset-dev.sh
#   ./reset-dev.sh          # interactive confirmation
#   ./reset-dev.sh --yes    # skip confirmation prompt
#
# Optional: set ALLOW_RESET=1 or pass --yes for CI/non-interactive runs.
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

if [[ "$AUTO_YES" -ne 1 ]]; then
  echo "WARNING: This will PERMANENTLY DELETE all data in PostgreSQL volume 'pg19_data'"
  echo "         and rebuild/restart rasava-pg19 + rasava-api."
  read -r -p "Type 'RESET' to continue: " CONFIRM
  if [[ "$CONFIRM" != "RESET" ]]; then
    echo "Aborted."
    exit 1
  fi
fi

echo "[1/4] Stopping stack and deleting PostgreSQL volume..."
docker compose down -v --remove-orphans

echo "[2/4] Rebuilding and starting rasava-pg19 + rasava-api..."
docker compose up -d --build

echo "[3/4] Waiting for rasava-api healthcheck..."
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

echo "[4/4] Verifying API readiness..."
docker exec rasava-api curl -fsS http://127.0.0.1:8080/readyz
echo ""
docker compose ps
echo "Done. Clean database initialized with seeded plans and bootstrapped SUPER_ADMIN."
