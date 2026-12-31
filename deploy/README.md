# KeyTao Self-Hosted Portable Deployment Stack

Lightweight, portable Docker Compose deployment for `keytao-next` + PostgreSQL 16 + automated daily backups + Caddy automatic HTTPS. Designed for 2 vCPU / 2 GiB RAM servers (such as Aliyun ECS) with zero on-server Next.js compilation.

## Architecture

- **PostgreSQL 16 (`postgres:16-alpine`)**: Single source of truth, tuned for 2 GiB RAM (`512m` limit), bound to `127.0.0.1:5432` by default.
- **Automated Backups (`pg-backup`)**: Daily `pg_dump -Fc` snapshots saved in `./backups/`, keeping the latest 14 days.
- **Web & API (`keytao-next`)**: Prebuilt `linux/amd64` standalone Docker image from GHCR (`ghcr.io/xkinput/keytao-next:latest`), built on GitHub Actions (7 GB RAM) and auto-runs `prisma migrate deploy` on start.
- **Reverse Proxy (`caddy:2-alpine`)**: Automatic Let's Encrypt HTTPS, HTTP/3, zstd/gzip compression, immutable static asset caching.

## DNS Setup (Cloudflare — No NS Migration Needed)

Keep `rea.ink` on Cloudflare:
- `keytao.rea.ink` -> `A` -> `<ECS_PUBLIC_IP>` with **Proxy OFF (DNS Only / Grey Cloud)** so mainland China traffic connects directly without routing overseas through Cloudflare Free tier.
- Keep `keytao.vercel.app` (optional overseas edge) if desired, or point `keytao-bot` (`aliyun-sg`) directly at `https://keytao.rea.ink`.

## Migrating to Any New Server (5 Minutes)

1. Provision Docker + 2 GiB swap on the new Linux host.
2. Copy `deploy/` (or clone repo) into `/opt/keytao/deploy`.
3. Create `.env` (from `.env.example`) and `.env.app` (application secrets without `DATABASE_URL`).
   - For market CDN files and scheme packages, set `FILES_SIGNING_SECRET` in ECS `/opt/keytao/deploy/.env.app` to the same value configured via `wrangler secret put FILES_SIGNING_SECRET` on the Cloudflare `keytao-scheme-files` Worker (optional overrides: `FILES_BASE_URL`, `CDN_PUBLIC_BASE_URL`). Never commit real values.
   - For user input memory sync (`/api/user/input-memory/content`), set `INPUT_MEMORY_KEY` in `/opt/keytao/deploy/.env.app`: generate this key once (`openssl rand -base64 32`), keep it with the backups, and never change it (losing it makes stored memory permanently unreadable; without it `/api/user/input-memory/content` returns `503`).
4. Start PostgreSQL and restore the latest dump from `./backups/`:
   ```bash
   docker compose up -d postgres pg-backup
   DUMP_FILE=./backups/keytao-YYYYMMDD-HHMMSS.dump ./migrate-from-neon.sh
   ```
5. Start web + Caddy:
   ```bash
   docker compose pull && docker compose up -d
   ```
6. Update the DNS `A` record to the new server IP.

## Rolling Update

```bash
cd /opt/keytao/deploy && ./update.sh
```

## Market Schemes & Public Files: Going Online and Rollback

### Pre-cutover Checks

1. **Verify `FILES_SIGNING_SECRET` matches identically in both places:**
   - Cloudflare Worker `keytao-scheme-files` (`wrangler secret put FILES_SIGNING_SECRET`).
   - ECS `/opt/keytao/deploy/.env.app` (and confirm `FILES_BASE_URL` / `CDN_PUBLIC_BASE_URL` are unset or set to `https://files.keytao.rea.ink` / `https://dl.keytao.rea.ink`).
   - If `FILES_SIGNING_SECRET` is missing on ECS, all market uploads, content-changing `PATCH`, and file-backed moderation return `503 unavailable`.
2. **Check pre-existing market items in PostgreSQL:**
   ```bash
   docker exec keytao-postgres psql -U keytao -d keytao -c 'SELECT COUNT(*) FROM market_items;'
   ```
   - Confirm the count is `0`. Pre-existing rows do not automatically receive a `market_files` row or public CDN `fileUrl` (released Apps continue reading `/content`, but new Apps that load themes/keyboards from `fileUrl` only will not be able to load items without `market_files` unless backfilled first).

### Deploy Order (Strict)

1. **Deploy `workers/public-cdn` (`dl.keytao.rea.ink`):**
   ```bash
   cd workers/public-cdn && wrangler deploy
   ```
   Enables `/market/*` serving with 1-hour cache (`public, max-age=3600, s-maxage=3600`) and `nosniff`. No impact on existing `/releases/app/*` or `/schemes/*`.
2. **Deploy `workers/scheme-files` (`files.keytao.rea.ink`):**
   ```bash
   cd workers/scheme-files && wrangler deploy
   ```
   Adds the `CDN` (`keytao-public-cdn`) binding and `/internal/publish`, `/internal/unpublish`, and dual-bucket market `/internal/delete` (keeping the master copy in private `BUCKET` until deletion). Keeps the existing `FILES_SIGNING_SECRET`. No impact on legacy `scheme-packages/*`.
3. **Deploy `keytao-next` on ECS:**
   Merge to `main` (runs `.github/workflows/docker-deploy.yml` -> GHCR -> `/opt/keytao/deploy/update.sh`), or run `/opt/keytao/deploy/update.sh` directly.
   - `update.sh` stops the old `keytao-next` container before starting the new one.
   - `scripts/docker-entrypoint.sh` runs `prisma migrate deploy` before `node server.js` opens port 3000.
   - **Migration note:** `origin/main` (`d5d46c9`) already has `20261230150000_raise_transform_limits` applied, without `20261230130000_add_market_downloads_and_likes` or `20261230140000_add_market_schemes_and_files`. Deploying this release cleanly applies both earlier-timestamped additive migrations (`20261230130000` and `20261230140000`) in one pass.

### Rollback (Way Back)

1. **Before rolling `keytao-next` back to an earlier image (`d5d46c9` / `51355d8`), check for `'scheme'` rows:**
   ```bash
   docker exec keytao-postgres psql -U keytao -d keytao -c "SELECT id, name, status FROM market_items WHERE kind = 'scheme';"
   ```
   Older server images do not know the `'scheme'` enum value and query all rows (including `HIDDEN`) in `/mine` and admin.
2. **If any `'scheme'` rows exist, delete them and clean up their R2 objects first** (hiding is not enough):
   - Collect their `storageKey`s from `market_files`, delete those objects from both `keytao-public-cdn` and `keytao-scheme-packages`, then delete the `'scheme'` rows from `market_items` (and their detached `market_files` rows).
3. **Roll back the `keytao-next` container on ECS:**
   Pin `KEYTAO_NEXT_IMAGE` in `/opt/keytao/deploy/.env` to the previous image digest/tag and recreate only `keytao-next`:
   ```bash
   cd /opt/keytao/deploy && docker compose up -d --no-deps --force-recreate keytao-next
   ```
   Themes and keyboards created on the new server still have their full JSON in `market_items.content`, so the previous server continues serving `/content`.
4. **Do not revert database migrations:** PostgreSQL enum values cannot be dropped in place, and once no `'scheme'` rows exist, the added nullable columns, `market_downloads`, and `market_files` tables are harmless to the older server.
5. **Workers:** Both `public-cdn` and `scheme-files` remain backward compatible with legacy traffic and can stay deployed or be rolled back independently via `wrangler rollback`.

## Cloud Memory & Package Kind: Rollback

1. **Before rolling `keytao-next` back to an earlier image (`origin/main`), check for `theme` / `keyboard` rows:**
   ```bash
   docker exec keytao-postgres psql -U keytao -d keytao -c "SELECT id, kind, \"storageKey\" FROM \"scheme_packages\" WHERE kind <> 'scheme';"
   ```
   The older `GET /api/user/scheme-packages` does not filter by `kind`, so any `theme` or `keyboard` rows would be returned to Apps as Rime schemes.
2. **If any rows exist, delete their objects from the private R2 bucket (`keytao-scheme-packages`) and remove the rows (or do not roll back past this release):**
   ```bash
   docker exec keytao-postgres psql -U keytao -d keytao -c "DELETE FROM \"scheme_packages\" WHERE kind <> 'scheme';"
   ```
3. **Keep the schema additive:** leave `user_input_memories`, `storage_deletions`, and `scheme_packages.kind` (default `'scheme'`) in place — the older image ignores the new tables and inserts `scheme` rows safely.
