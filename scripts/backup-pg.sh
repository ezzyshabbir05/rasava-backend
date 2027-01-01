#!/usr/bin/env bash
set -euo pipefail

# Nightly PostgreSQL 19 backup script (03:00 AM IST = 21:30 UTC)
# Crontab:
#   30 21 * * * /opt/rasava/backend/scripts/backup-pg.sh >> /var/log/rasava-backup.log 2>&1

BACKUP_DIR="${BACKUP_DIR:-/opt/rasava/backups}"
CONTAINER_NAME="${CONTAINER_NAME:-rasava-pg19}"
DB_NAME="${POSTGRES_DB:-rasava_pos}"
DB_USER="${POSTGRES_USER:-rasava}"
RETENTION_DAYS="${RETENTION_DAYS:-30}"

mkdir -p "$BACKUP_DIR"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
OUT_FILE="${BACKUP_DIR}/${DB_NAME}-${STAMP}.sql.gz"

docker exec "$CONTAINER_NAME" pg_dump -U "$DB_USER" -d "$DB_NAME" --no-owner --clean --if-exists | gzip -9 > "$OUT_FILE"
find "$BACKUP_DIR" -name "${DB_NAME}-*.sql.gz" -type f -mtime "+${RETENTION_DAYS}" -delete
echo "[$(date -u)] Backup saved -> ${OUT_FILE}"
