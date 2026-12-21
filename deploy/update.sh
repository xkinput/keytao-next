#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")"

echo "[deploy] Pulling latest keytao-next image..."
docker compose pull keytao-next

echo "[deploy] Recreating keytao-next and caddy..."
docker compose up -d --no-deps --force-recreate keytao-next
docker compose up -d caddy

echo "[deploy] Waiting for health check..."
for i in $(seq 1 30); do
  if docker exec keytao-next curl -fsS http://127.0.0.1:3000/login >/dev/null 2>&1; then
    echo "[deploy] keytao-next is healthy!"
    docker image prune -f --filter "until=72h" >/dev/null || true
    exit 0
  fi
  sleep 2
done

echo "[deploy] Health check timed out. Recent logs:" >&2
docker logs --tail 60 keytao-next >&2
exit 1
