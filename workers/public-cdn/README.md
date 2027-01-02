# KeyTao Public CDN Worker (`dl.keytao.rea.ink`)

Read-only Cloudflare Worker + R2 public distribution layer for:
- `keytao-app` cross-platform release installers & auto-update index (`/releases/app/index.json`, `/releases/app/<tag>/<filename>`)
- In-app Rime schemes, addons, grammar/reranker language models, and recommended Git templates (`/schemes/manifest.json`, `/schemes/packages/...`)
- Online market public files (`/market/themes/<uuid>.json`, `/market/keyboards/<uuid>.json`, `/market/schemes/<uuid>.zip`)

Installer downloads are counted here: one empty object per download under `stats/downloads/<Shanghai day>/<client>/<tag>/<file>/<uuid>`. These keys are never public. The site reads one day's counts with `GET /stats/downloads?day=YYYY-MM-DD` and the header `X-Stats-Ingest-Secret` (Worker secret `STATS_INGEST_SECRET`, the same value as on the site). The Worker does not call the site, because the edge often cannot connect to it.

This bucket (`keytao-public-cdn`) is isolated from private user cloud backups (`keytao-scheme-packages` on `files.keytao.rea.ink`). This Worker strictly allows `GET`, `HEAD`, and `OPTIONS` only:
- `/releases/app/*` and `/schemes/*` are written out-of-band via authenticated R2 S3 credentials in `keytao-app` GitHub Actions (`release.yml` and `sync-cdn.yml`), cached as mutable manifests (`max-age=300`) or immutable assets (`max-age=31536000, immutable`).
- `/market/*` keys are published, unpublished, and deleted exclusively by the `keytao-scheme-files` Worker through its `CDN` binding (guarded strictly to the three market key patterns). They are always served with `Cache-Control: public, max-age=3600, s-maxage=3600` (so hidden or deleted items expire within an hour at most) and `X-Content-Type-Options: nosniff`: `.json` as `application/json; charset=utf-8` without `Content-Disposition`, and `.zip` as `application/zip` with `Content-Disposition: attachment; filename="<uuid>.zip"`.

## Rollout Order (Market Files)

Deploy this Worker **before** `workers/scheme-files` and `keytao-next` so `/market/*` URLs are served as soon as new market items are published. See [`deploy/README.md`](../../deploy/README.md) for the full rollout order, pre-cutover DB count check, and rollback steps.

## One-Time Provisioning

1. Create the R2 bucket and deploy the Worker (auto-binds custom domain `dl.keytao.rea.ink` on your `rea.ink` Cloudflare zone):
   ```bash
   cd workers/public-cdn
   npx wrangler r2 bucket create keytao-public-cdn
   npx wrangler deploy
   ```
2. Create an R2 API Token scoped to **Object Read & Write** on `keytao-public-cdn` only, and add the following GitHub Actions secrets in `xkinput/keytao-app`:
   - `R2_ACCOUNT_ID`: Cloudflare account ID
   - `R2_ACCESS_KEY_ID`: R2 S3 Access Key ID
   - `R2_SECRET_ACCESS_KEY`: R2 S3 Secret Access Key
   - (Optional repository variables) `R2_BUCKET_NAME` (defaults to `keytao-public-cdn`), `CDN_PUBLIC_BASE_URL` (defaults to `https://dl.keytao.rea.ink`)
3. Run the `Sync CDN` workflow (`workflow_dispatch`) once in `xkinput/keytao-app` to backfill existing app releases and all in-app schemes/models.
