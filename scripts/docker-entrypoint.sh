#!/bin/sh
set -eu

if [ "${RUN_MIGRATIONS:-1}" = "1" ]; then
  echo "[entrypoint] Running Prisma migrations..."
  NODE_PATH="/app/prisma-cli/node_modules" /app/prisma-cli/node_modules/.bin/prisma migrate deploy
fi

exec node server.js
