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
- A local playback and download log, described below.

## Playback log

The page records playback and segment download events for the current session in
`player/src/instrumentation/`. It only listens to media element, page visibility,
and dash.js events, so the stock dash.js quality selection is unchanged.

Playback events are `startup`, `user_pause`, `seek`, `background`, and
`rebuffer`, each with a `start` and an `end` record. An interval that is cut
short by something else, such as a pause during a stall, ends with phase
`cancel` and a `reason`. Waiting before the first frame counts as startup, and
waiting while paused, seeking, or in a hidden tab is not a rebuffer. The
startup end record carries `attemptToFirstFrameMs`. The log also records
quality changes and quality samples with representation id, height, and
bitrate, and the summary includes `playedDurationMs`.

Each DASH segment request gets one download record with `runId`, `segmentId`,
`segmentNumber`, `representationId`, `mediaType` (`video`, `audio`, or `init`),
`policyVersion` (`stock-dashjs-5.3.0`), `modelVersion` (null for stock),
`requestedBytes`, `predictedMs` (null for stock), `requestStartMs`,
`completionMs`, `durationMs`, `transferredBytes`, and `status`. Requested sizes
come from the packaged `segments.json` when it loads. The status is one of:

- `completed`: the segment arrived.
- `failed`: the request ended with an error.
- `aborted`: a seek, source change, or page unload cancelled the request.
- `abandoned`: dash.js dropped the request to switch quality.

`durationMs` is only set for completed downloads. Requests that did not finish
keep `durationMs` null and report the time until they stopped in `elapsedMs`,
so they are never counted as zero-duration downloads.

Standard playback uses the progressive MP4, which the browser loads with range
requests outside dash.js, so it has playback events but no segment download
records. Its `policyVersion` is `progressive-mp4`.

Times are milliseconds from `performance.now()`. The log stays in memory and is
also saved to `localStorage` under `bufferless.log.<runId>`, keeping the five
most recent runs. If saving fails, for example because storage is full or
disabled, the error is ignored and playback continues.

To read the log:

- `window.__bufferlessLog.getLog()` returns the session log object, and
  `toJSON()` and `toJSONL()` return it serialized.
- The **Download playback log** link under the player saves it as JSONL.

Nothing is sent over the network except the one request for `segments.json`.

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
