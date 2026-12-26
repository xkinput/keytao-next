# KeyTao Public CDN Worker (`dl.keytao.rea.ink`)

Read-only Cloudflare Worker + R2 public distribution layer for:
- `keytao-app` cross-platform release installers & auto-update index (`/releases/app/index.json`, `/releases/app/<tag>/<filename>`)
- In-app Rime schemes, addons, grammar/reranker language models, and recommended Git templates (`/schemes/manifest.json`, `/schemes/packages/...`)

This bucket (`keytao-public-cdn`) is isolated from private user cloud backups (`keytao-scheme-packages` on `files.keytao.rea.ink`). All writes occur out-of-band via authenticated R2 S3 credentials in `keytao-app` GitHub Actions (`release.yml` and `sync-cdn.yml`); the Worker strictly allows `GET`, `HEAD`, and `OPTIONS` only.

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
