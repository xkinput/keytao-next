# Scheme files Worker

`keytao.rea.ink` runs `keytao-next` on ECS behind Caddy with DNS-only DNS records.
All package uploads, private downloads, and internal market file transitions use
`files.keytao.rea.ink`, the Worker's custom domain. The Worker accesses the
private `keytao-scheme-packages` R2 bucket through the `BUCKET` binding and the
public `keytao-public-cdn` R2 bucket through the `CDN` binding (guarded strictly
to `market/` keys). No S3 endpoint or S3 API credentials are used. There are no
CORS endpoints.

## Shared token contract

The shared implementation is `src/token.ts`. The `keytao-next` server uses its
payload encoder and Node `createHmac`; the Worker uses WebCrypto HMAC-SHA256. A token is:

```text
base64url(UTF8(JSON.stringify(claims))).lowercaseHex(HMAC-SHA256(secret, encodedPayload))
```

Base64url has no padding. The signature covers the encoded payload exactly as
transmitted, not decoded or reserialized JSON. The secret is the raw UTF-8
`FILES_SIGNING_SECRET` value on both services; leading/trailing whitespace is
significant. Empty or whitespace-only secrets disable the service. Comparison
examines all 32 signature bytes without an early exit. Claims are:

| Method and path | Claims |
| --- | --- |
| `PUT /u/<token>` | `{op:"put", key, size, sha256, exp}` |
| `GET /d/<token>` | `{op:"get", key, filename, exp}` |
| `POST /internal/head/<token>` | `{op:"head", key, exp}` |
| `POST /internal/delete/<token>` | `{op:"delete", key, exp}` |
| `POST /internal/publish/<token>` | `{op:"publish", key, exp}` (`market/` keys only) |
| `POST /internal/unpublish/<token>` | `{op:"unpublish", key, exp}` (`market/` keys only) |

`exp` is an integer Unix timestamp in seconds and must be strictly later than
the current second. The API issues tokens valid for 600 seconds. Keys must match
either the legacy user package pattern `^scheme-packages/\d+/[0-9a-f-]{36}\.zip$`
or one of the market patterns:

- `market/themes/<uuid>.json` (max 64 KiB)
- `market/keyboards/<uuid>.json` (max 256 KiB)
- `market/schemes/<uuid>.zip` (max 30 MiB)

Upload size is a positive safe integer (and within the market size cap when the
key is under `market/`); SHA-256 is 64 lowercase hex characters. Download
filenames are strings and are escaped for `Content-Disposition`. Tokens are
bearer capabilities; avoid logging their URLs.

Uploads (`PUT /u/<token>`) write to `BUCKET`, require `Content-Length` equal to
the signed size, reject a missing length or any `Transfer-Encoding`, and stream
the original request body into R2 with the declared `sha256` and content type
inferred from the key ending (`application/json; charset=utf-8` for `.json`,
`application/zip` for `.zip`). An existing key in `BUCKET` (or in `CDN` for
`market/` keys) returns 409. In addition to the
existence check, `onlyIf: {etagDoesNotMatch: "*"}` prevents concurrent requests
from overwriting a key. Successful writes return 201; a checksum rejected by R2
cannot produce a successful response.

Downloads (`GET /d/<token>`) stream `BUCKET`'s body with content type by ending,
object length and attachment filename. Missing downloads or head objects return
404. Head returns JSON `{size, sha256}` from `BUCKET` (falling back to `CDN`
for `market/` keys), using the stored R2 checksum; a missing checksum fails closed.

For `market/` keys, the private `BUCKET` keeps the master copy until the row is
really deleted (`delete` / garbage collection):
- `publish` copies the object from `BUCKET` to `CDN` (`onlyIf: {etagDoesNotMatch: "*"}`)
  with its verified SHA-256 and content type without deleting it from `BUCKET`.
  Idempotent: if already present in `CDN`, returns 204 without touching `BUCKET`;
  if absent from both, returns 404.
- `unpublish` deletes the public copy from `CDN` and returns 204 while keeping
  the master copy in `BUCKET` (if the object is missing from `BUCKET` for any
  legacy reason, it recovers `CDN -> BUCKET` before deleting from `CDN`; if
  absent from both, returns 404).
- `delete` returns 204 idempotently and removes `market/` keys from both
  `BUCKET` and `CDN` (legacy keys delete from `BUCKET` only).

No key outside the `market/` patterns can touch `CDN`. Invalid authorization
returns 403; unsupported paths or methods return 404. Responses use
`Cache-Control: private, no-store` and `X-Content-Type-Options: nosniff`.

## Deployment

Use an already available, authenticated Wrangler installation and an account
that owns the Cloudflare zone for `rea.ink` and the existing R2 bucket. Run:

```sh
cd workers/scheme-files
wrangler deploy
wrangler secret put FILES_SIGNING_SECRET
```

The secret command prompts for the value; do not put it in command arguments.
The Worker returns 503 between the initial deployment and setting the secret.
`FILES_SIGNING_SECRET` lives in two places and must match identically:
1. The Cloudflare Worker (`wrangler secret put FILES_SIGNING_SECRET` on `keytao-scheme-files`).
2. The ECS server environment file `/opt/keytao/deploy/.env.app` (with optional
   `FILES_BASE_URL=https://files.keytao.rea.ink` and
   `CDN_PUBLIC_BASE_URL=https://dl.keytao.rea.ink`), then recreate `keytao-next`
   via `/opt/keytao/deploy/update.sh`.

Keep `keytao.rea.ink` DNS-only (Grey Cloud) pointing at ECS; the custom-domain
route in `wrangler.toml` configures only `files.keytao.rea.ink`. Neither the
R2 public endpoint nor S3 credentials are needed.

For market deployments, follow the rollout order in [`deploy/README.md`](../../deploy/README.md):
deploy `workers/public-cdn` first, then `workers/scheme-files` (with the `CDN`
binding), and finally `keytao-next` on ECS.

## Local checks and remaining verification

From the repository root, using the existing installed tools:

```sh
pnpm test:unit
pnpm exec tsc --noEmit
pnpm exec tsc --noEmit -p workers/scheme-files/tsconfig.json
pnpm lint
```

The Worker's own TypeScript project uses the standard WebWorker library and a
minimal structural R2 binding interface, so it typechecks without installing
Wrangler or Cloudflare type packages. Unit tests mock R2 and fetch. They do
not verify the deployed binding, Cloudflare routing/TLS, platform handling of
request length, R2 checksum enforcement or atomic write conditions. After
deployment, verify these with a disposable package, including a bad checksum
and a repeated upload. No deployment or live R2 check is part of the local
verification.
