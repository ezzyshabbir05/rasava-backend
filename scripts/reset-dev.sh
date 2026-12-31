#!/usr/bin/env bash
set -euo pipefail

# Rasava VPS Stack — Clean Dev Reset
# Wipes the PostgreSQL 19 volume, applies the clean consolidated 0001_baseline_schema.sql,
# provisions the non-superuser `rasava_app` role (FORCE RLS), seeds demo outlets/menu/accounts,
# and rebuilds/starts the 2-container stack (`postgres` + `web`).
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

set -a
# shellcheck disable=SC1091
source .env
set +a

PG_USER="${POSTGRES_USER:-rasava}"
PG_DB="${POSTGRES_DB:-rasava_pos}"
SUPER_DB_URL="postgres://${PG_USER}:${POSTGRES_PASSWORD}@postgres:5432/${PG_DB}"

echo "Wiping PostgreSQL 19 volume..."
docker compose down -v
docker compose up -d postgres

echo "Waiting for PostgreSQL 19 to become healthy..."
until docker compose exec -T postgres pg_isready -U "$PG_USER" -d "$PG_DB" >/dev/null 2>&1; do
  sleep 2
done

echo "Rebuilding web image..."
docker compose build web

echo "Applying clean baseline migration (0001_baseline_schema.sql)..."
docker compose run --rm \
  -e DATABASE_URL="$SUPER_DB_URL" \
  -v "${VPS_DIR}/web/src/db:/app/db:ro" \
  web \
  node --experimental-strip-types /app/db/migrate.ts

if [[ -n "${APP_DB_PASSWORD:-}" ]]; then
  echo "Provisioning non-superuser rasava_app role (FORCE RLS)..."
  docker compose exec -T postgres psql -U "$PG_USER" -d "$PG_DB" \
    -v app_password="'${APP_DB_PASSWORD}'" \
    < scripts/init-app-role.sql
else
  echo "NOTE: Set APP_DB_PASSWORD in .env to auto-provision rasava_app via init-app-role.sql."
fi

echo "Seeding tenant, 2 outlets (IND1, KOR1), defaults, floorplan, menu & universal accounts..."
docker compose run --rm \
  -e DATABASE_URL="$SUPER_DB_URL" \
  -v "${VPS_DIR}/web/src:/app/src:ro" \
  web \
  node --experimental-strip-types /app/src/db/seed.ts

echo "Starting postgres + web..."
docker compose up -d

echo "Done! Stack status:"
docker compose ps
