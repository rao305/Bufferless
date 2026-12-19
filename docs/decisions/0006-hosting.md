# ADR 0006: Hosting

- Status: Accepted
- Date: 2026-12-19

## Context

v1 is a static app plus a small release config. Media needs HTTPS delivery, range requests, and cache behavior that lets rollback happen without redeploying the whole site.

## Decision

- Host the app on Cloudflare Pages.
- Host media on Cloudflare R2 with CORS for GET/HEAD and Range requests.
- Serve versioned immutable segments.
- Keep manifest and release config on a short TTL.

## Consequences

- Deploy documentation targets Pages and R2.
- Release config can disable ML without a full site redeploy.
- Production deploys remain a maintainer action.
