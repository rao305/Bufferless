# Player

Vite and TypeScript web app for the Bufferless watch page.

The watch page plays Big Buck Bunny with stock dash.js 5.3.0. dash.js is pinned to
exactly `5.3.0`. There are no custom quality rules or model code in this app.

## Features

- Play/pause, seek bar, mute, volume, and fullscreen controls.
- Playback selector with **Auto quality** (stock dash.js) and **Standard playback**
  (progressive MP4). Switching modes keeps the current position and play state.
- Readout of the current mode, current quality, and seconds buffered ahead.
- Browsers without Media Source Extensions or ManagedMediaSource get the
  progressive MP4 automatically, labeled **Standard playback**. The selector is
  disabled in that case.
- If dash.js reports an error during adaptive playback, the page switches to
  standard playback and says so.
- CC BY 3.0 attribution for Big Buck Bunny.
- No telemetry and no consent prompt.

## Media URLs

The page loads `/media/big-buck-bunny/manifest.mpd` and
`/media/big-buck-bunny/progressive.mp4` by default. Set `VITE_MEDIA_BASE_URL` to
serve media from another base URL.

For local development and preview, `media-server.ts` is a Vite plugin that serves
`/media/*` from a directory on disk, with byte-range support so seeking works in
the progressive MP4. The directory is `BUFFERLESS_MEDIA_DIR` if set, otherwise
`/workspace/bufferless-media-out` or `../media/out`, whichever exists. Requests
outside that directory are rejected.

## Commands

Run from the repository root after `pnpm install`.

```bash
pnpm --filter @bufferless/player dev        # dev server
pnpm --filter @bufferless/player preview    # serve the production build
pnpm test                                   # Vitest unit tests
pnpm build                                  # typecheck and production build
```

## Browser tests

The Playwright tests run against the production build in desktop Chromium and use
the real packaged Big Buck Bunny files. They are kept out of `pnpm test` and CI
because they need the packaged media.

```bash
pnpm --filter @bufferless/player exec playwright install chromium   # if needed
BUFFERLESS_MEDIA_DIR=/path/to/packaged-media pnpm --filter @bufferless/player test:e2e
```

Set `PLAYWRIGHT_CHROMIUM_PATH` to use a specific Chrome or Chromium binary. If it
is not set and `/opt/google/chrome/chrome` exists, that binary is used.

## Browser support

Desktop Chromium is the tested target. Nothing here is labeled as supported on
phones, and no device checks have been recorded. See
[ADR 0008](../docs/decisions/0008-browser-support.md).
