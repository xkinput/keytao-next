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
