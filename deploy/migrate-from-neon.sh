#!/usr/bin/env bash
# Dump a remote PostgreSQL database (e.g. Neon) and restore it into the local
# Docker PostgreSQL 16 container in this deploy stack.
#
# Usage:
#   SOURCE_DATABASE_URL="postgresql://..." ./migrate-from-neon.sh
# or from an existing .dump / .sql file:
#   DUMP_FILE="./backups/neon.dump" ./migrate-from-neon.sh
set -euo pipefail

cd "$(dirname "$0")"
set -a
source .env
set +a

mkdir -p ./backups
TS="$(date +%Y%m%d-%H%M%S)"
DUMP_FILE="${DUMP_FILE:-./backups/neon-migration-${TS}.dump}"

if [ -n "${SOURCE_DATABASE_URL:-}" ]; then
  echo "[migrate] Dumping source database to ${DUMP_FILE}..."
  docker run --rm -v "$PWD/backups:/backups" postgres:16-alpine \
    pg_dump -Fc --no-owner --no-acl "$SOURCE_DATABASE_URL" -f "/backups/$(basename "$DUMP_FILE")"
fi

if [ ! -f "$DUMP_FILE" ]; then
  echo "[migrate] Dump file not found: $DUMP_FILE" >&2
  exit 1
fi

echo "[migrate] Ensuring local keytao-postgres is healthy..."
docker compose up -d postgres
until docker exec keytao-postgres pg_isready -U "${POSTGRES_USER:-keytao}" -d "${POSTGRES_DB:-keytao}" >/dev/null 2>&1; do
  sleep 1
done

echo "[migrate] Restoring ${DUMP_FILE} into keytao-postgres..."
if [[ "$DUMP_FILE" == *.sql ]]; then
  docker exec -i keytao-postgres psql -v ON_ERROR_STOP=1 -U "${POSTGRES_USER:-keytao}" -d "${POSTGRES_DB:-keytao}" < "$DUMP_FILE"
else
  docker exec -i keytao-postgres pg_restore --clean --if-exists --no-owner --no-acl -U "${POSTGRES_USER:-keytao}" -d "${POSTGRES_DB:-keytao}" < "$DUMP_FILE"
fi

echo "[migrate] Verifying core table row counts..."
docker exec keytao-postgres psql -U "${POSTGRES_USER:-keytao}" -d "${POSTGRES_DB:-keytao}" -c "
  SELECT 'users' AS tbl, count(*) FROM users
  UNION ALL SELECT 'phrases', count(*) FROM phrases
  UNION ALL SELECT 'batches', count(*) FROM batches
  UNION ALL SELECT 'pull_requests', count(*) FROM pull_requests;
"
echo "[migrate] Done!"
