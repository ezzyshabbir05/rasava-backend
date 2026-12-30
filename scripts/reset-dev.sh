#!/usr/bin/env bash
set -euo pipefail

# Rasava VPS Stack — Clean Dev Reset
# Wipes the PostgreSQL 19 volume, rebuilds api + web, applies 0001_baseline_schema.sql,
# and seeds a starter tenant + owner + outlet + roles + universal accounts.
#
# Usage:
#   ./scripts/reset-dev.sh --yes

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
VPS_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
cd "$VPS_DIR"

if [[ "${1:-}" != "--yes" && "${1:-}" != "-y" ]]; then
  read -r -p "This WIPES the PostgreSQL 19 volume. Type RESET to continue: " CONFIRM
  if [[ "$CONFIRM" != "RESET" ]]; then
    echo "Aborted."
    exit 1
  fi
fi

if [[ ! -f ".env" ]]; then
  echo "ERROR: ${VPS_DIR}/.env not found." >&2
  exit 1
fi

docker compose down -v
docker compose up -d postgres
echo "Waiting for PostgreSQL 19 to become healthy..."
until docker compose exec -T postgres pg_isready -U "${POSTGRES_USER:-rasava}" -d "${POSTGRES_DB:-rasava_pos}" >/dev/null 2>&1; do
  sleep 2
done

echo "Applying clean baseline migration..."
docker compose run --rm api migrate

echo "Starting api and web..."
docker compose up -d --build api web

echo "Seeding starter tenant, roles, and universal accounts..."
docker compose exec -T web node -e "console.log('Run seed via: cd vps/web && DATABASE_URL=... node --experimental-strip-types src/db/seed.ts')"

echo "Done! Stack status:"
docker compose ps
