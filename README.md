# b2-media-worker

A lightweight, zero-runtime-dependency Cloudflare Worker that serves files from any **private Backblaze B2 S3-compatible bucket** as a public CDN proxy.

It signs upstream `GET` and `HEAD` requests with **AWS SigV4** via the Web Crypto API (`crypto.subtle`), strips internal S3/B2 headers, supports `Range` and conditional requests, and caches public responses on Cloudflare's edge (`caches.default`).

## Configuration

### Non-secret variables (`wrangler.toml` `[vars]`)

| Variable | Description | Default |
| --- | --- | --- |
| `S3_ENDPOINT` | Backblaze B2 S3 endpoint (`https://` optional) | `https://s3.eu-central-003.backblazeb2.com` |
| `S3_REGION` | Bucket region (auto-inferred from B2 host if omitted) | `eu-central-003` |
| `S3_BUCKET` | Private Backblaze B2 bucket name | `travelbuddy-media` |
| `CACHE_CONTROL_DEFAULT` | Fallback `Cache-Control` if B2 object omits it | `public, max-age=3600` |
| `CORS_ALLOW_ORIGIN` | `Access-Control-Allow-Origin` header | `*` |
| `ALLOWED_PREFIXES` | Optional comma-separated allowed key prefixes | `""` (allow all) |
| `DENIED_PREFIXES` | Optional comma-separated blocked key prefixes | `""` (block none) |

### Secrets

Never commit Backblaze credentials to `wrangler.toml`.

- **Local development (`wrangler dev`)**:
  ```bash
  cp .dev.vars.example .dev.vars
  # Edit .dev.vars with your S3_ACCESS_KEY and S3_SECRET_KEY
  ```
- **Production (`wrangler deploy`)**:
  ```bash
  npx wrangler secret put S3_ACCESS_KEY
  npx wrangler secret put S3_SECRET_KEY
  ```

## Development & Deployment

```bash
npm install
npm run typecheck
npm test
npm run dev       # Local Cloudflare Worker at http://localhost:8787
npm run deploy    # Deploy to Cloudflare Workers
```

## Reusing for Any Private Backblaze Bucket

1. Update `S3_ENDPOINT`, `S3_REGION`, and `S3_BUCKET` in `wrangler.toml` (or deploy multiple Wrangler environments).
2. Set `S3_ACCESS_KEY` and `S3_SECRET_KEY` using `wrangler secret put`.
3. Requests to `https://<your-worker>/<path/to/object>` map directly to `GET <S3_ENDPOINT>/<S3_BUCKET>/<path/to/object>`.

## Using with TravelBuddy (`apps/api`)

Once deployed, set `CDN_BASE_URL` in your TravelBuddy API environment to your Worker URL (without a trailing slash):

```env
CDN_BASE_URL=https://b2-media-worker.<your-subdomain>.workers.dev
```

Optionally, set `DENIED_PREFIXES = "uploads/raw/"` in `wrangler.toml` so unprocessed uploads cannot be fetched publicly while `photos/` and `avatars/` variants remain accessible.
