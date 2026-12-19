# Bufferless Deployment Runbook (Cloudflare Pages + R2)

This runbook documents the static Cloudflare Pages + R2 deployment path for Bufferless.
Production deploys are an explicit maintainer action and must not run automatically without approval.

## Architecture

- **Static app**: Cloudflare Pages serves `player/dist` over HTTPS, including `_headers` and `release-config.json`.
- **Media storage**: Cloudflare R2 serves MPEG-DASH manifests, segments, `segments.json`, and `progressive.mp4` over HTTPS with Range requests and CORS enabled.
- **No backend required for v1**: Watching does not require an account, telemetry consent, or a collection endpoint.

## Immutable Versioned Media Prefix Convention

Store media objects under an immutable version prefix so CDN and browser caches never serve mixed encodes:

```text
<clip>/<version>/manifest.mpd
<clip>/<version>/segments.json
<clip>/<version>/progressive.mp4
<clip>/<version>/init-video-*.m4s
<clip>/<version>/init-audio.m4s
<clip>/<version>/chunk-360p-*.m4s
<clip>/<version>/chunk-480p-*.m4s
<clip>/<version>/chunk-720p-*.m4s
<clip>/<version>/chunk-audio-*.m4s
```

Example: `big-buck-bunny/v1/chunk-720p-00001.m4s`.

When re-encoding a clip, publish to a new version prefix (for example `v2/`) instead of overwriting segments in place.

## Cache-Control Rules

- **Immutable assets & segments** (`Cache-Control: public, max-age=31536000, immutable`):
  - `/assets/*` (content-hashed Vite JS/CSS bundles)
  - `/models/*` (versioned model weights)
  - R2 `*.m4s` segments and `progressive.mp4` under `<clip>/<version>/`
- **Short-TTL manifests, reports & release config** (`Cache-Control: public, max-age=60, must-revalidate`):
  - `/release-config.json`
  - `manifest.mpd` and `segments.json`
  - `/replays/*` and `/results-data/*`
- **Security headers** on all routes:
  - `X-Content-Type-Options: nosniff`
  - `Referrer-Policy: strict-origin-when-cross-origin`

## Step-by-Step Deployment (Manual Maintainer Action)

### 1. Local pre-deploy verification

```bash
pnpm build
node deploy/verify-deploy-config.mjs --dist player/dist --media-dir /path/to/packaged-media
```

### 2. Configure Cloudflare R2 bucket and CORS

1. Create an R2 bucket (for example `bufferless-media`) and attach a custom HTTPS domain (for example `https://media.example.com`).
2. Update `AllowedOrigins` in `deploy/r2-cors.json` to match your production Pages domain(s).
3. Apply the CORS policy:

```bash
wrangler r2 bucket cors set bufferless-media --file deploy/r2-cors.json
```

### 3. Upload packaged media to R2

Upload versioned segments with immutable caching and manifests with a short TTL:

```bash
# Immutable segments and progressive MP4
wrangler r2 object put bufferless-media/big-buck-bunny/v1/progressive.mp4 \
  --file /path/to/big-buck-bunny/progressive.mp4 \
  --content-type video/mp4 \
  --cache-control "public, max-age=31536000, immutable"

# Repeat for all *.m4s segments under big-buck-bunny/v1/ with:
#   --cache-control "public, max-age=31536000, immutable"

# Short-TTL manifest and segment index
wrangler r2 object put bufferless-media/big-buck-bunny/v1/manifest.mpd \
  --file /path/to/big-buck-bunny/manifest.mpd \
  --content-type application/dash+xml \
  --cache-control "public, max-age=60, must-revalidate"

wrangler r2 object put bufferless-media/big-buck-bunny/v1/segments.json \
  --file /path/to/big-buck-bunny/segments.json \
  --content-type application/json \
  --cache-control "public, max-age=60, must-revalidate"
```

### 4. Build and deploy the static app to Cloudflare Pages

Set `VITE_MEDIA_BASE_URL` to your R2 custom domain (including the versioned base if clips are grouped under a version) before building:

```bash
VITE_MEDIA_BASE_URL="https://media.example.com" pnpm --filter @bufferless/player build
wrangler pages deploy player/dist --project-name bufferless
```

## Independent `release-config.json` Rollback (No Full Site Rebuild)

`player/public/release-config.json` ships with safe defaults:

```json
{
  "publicDefaultPolicy": "a",
  "mlEnabled": false,
  "killSwitch": false,
  "pilot": {
    "enabled": false,
    "mlShare": 0.1,
    "minBenchmarkPassed": true,
    "minShadowPassed": true,
    "errorGuardrailMaxRate": 0.05
  }
}
```

To disable ML or an active pilot immediately without rebuilding the application bundle:

1. Host `/release-config.json` behind a Cloudflare Pages Function / Worker route backed by R2 or KV (or overwrite the single static `release-config.json` object in R2 when proxied at `/release-config.json`).
2. Set `"killSwitch": true`, `"mlEnabled": false`, and `"pilot": { ..., "enabled": false }` with `Cache-Control: public, max-age=60, must-revalidate`.
3. Because the player fetches `/release-config.json` with `cache: "no-store"` and a 500 ms timeout, every new page load falls back to stock Policy A within at most 60 seconds (or immediately on cache purge) without redeploying `player/dist`.

## Post-Deploy Verification Checklist

- [ ] `https://<pages-domain>/` loads over HTTPS with zero console or page errors.
- [ ] `curl -I https://<pages-domain>/release-config.json` returns `Cache-Control: public, max-age=60, must-revalidate`, `X-Content-Type-Options: nosniff`, and `mlEnabled: false`.
- [ ] `curl -I https://<pages-domain>/assets/<bundle>.js` returns `Cache-Control: public, max-age=31536000, immutable`.
- [ ] `curl -I -H "Origin: https://<pages-domain>" -H "Range: bytes=0-1023" https://<media-domain>/big-buck-bunny/v1/progressive.mp4` returns `206 Partial Content`, `Content-Range`, `Accept-Ranges: bytes`, and `Access-Control-Allow-Origin`.
- [ ] Desktop Chromium: adaptive playback starts, quality and buffer readouts update, seeks stay in sync, and switching to Standard playback loads `progressive.mp4`.
- [ ] Desktop Chromium: blocking `localStorage` or logging sinks does not interrupt playback.
- [ ] Real-device mobile checks (Android Chrome, iPhone Safari iOS 17.1+) recorded in `docs/browser-support.md` before any mobile or ML-supported claim is published.
