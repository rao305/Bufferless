# Player

Vite and TypeScript web app for the Bufferless watch page.

The watch page plays Big Buck Bunny with stock dash.js 5.3.0. dash.js is pinned to
exactly `5.3.0`. Policy A is stock dash.js and is the default. Policy B uses the
Bufferless quality controller with a recent-throughput estimate. There is no
model code in this app yet.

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

## Quality policies

The policy is picked from the `policy` query parameter. The watch page controls
do not show it.

- `/` or `/?policy=a`: policy A, stock dash.js 5.3.0. No custom rules are
  registered and no settings are changed. `policyVersion` is
  `stock-dashjs-5.3.0` and `predictedMs` is null.
- `/?policy=b`: policy B, the Bufferless controller with the recent-throughput
  estimate. `policyVersion` is `policy-b-throughput-v1`.

Unknown values fall back to policy A. Standard playback (progressive MP4) is
unchanged and keeps `policyVersion` `progressive-mp4`.

Policy B registers `BufferlessQualityRule` with
`addABRCustomRule('qualitySwitchRules', ...)` before `initialize`, then sets
the built-in `throughputRule`, `bolaRule`, `insufficientBufferRule`, and
`switchHistoryRule` to `active: false`. It also sets
`initialBitrate.video` to 1 kbps so the first segment is the lowest tier.
`abandonRequestsRule` is left at the dash.js default for every policy. In
dash.js 5.3.0 a custom rule is created as `rule(context).create()` and must
implement `getSwitchRequest(rulesContext)`, returning a `SwitchRequest` whose
`representation` is the chosen representation. There is no `getMaxIndex` hook
in this version.

The controller in `player/src/policy/controller.ts` asks a
`DownloadTimeEstimator` for the download time of each video tier. Policy B uses
`RecentThroughputEstimator`, the harmonic mean of the last five completed video
segment downloads, which needs at least two samples. Policy C will use the same
controller with a learned estimator passed through the adapter's `estimator`
option.

Candidate sizes come from `segments.json` for the next segment, estimated from
the end of the buffered range. If the index is not loaded or has no entry, the
size is `bitrate * segmentDuration / 8`.

At each decision the controller:

1. Chooses the lowest tier with reason `conservative_start` until two video
   downloads have completed.
2. Chooses the lowest tier with reason `no_throughput_estimate` if the
   estimator returns nothing.
3. Chooses the lowest tier with reason `low_buffer` if the playable buffer is
   under 2 s.
4. Otherwise picks the highest tier whose predicted download time fits in
   `playableBuffer - 1 s`. If no tier fits, it picks the lowest tier with
   reason `safety_margin`.
5. Holds an upward switch with reason `switch_cooldown` until the higher tier
   has been chosen on two decisions in a row and at least 4 s have passed since
   the last upward switch. Downward switches happen immediately.

The rule only decides video quality. Audio is left to dash.js.

### Policy fields in the log

The session log and its JSONL header include `policyConfig`, with the selected
policy, `policyVersion`, the custom rule name, the estimator, the built-in
rules that were disabled, and the ABR rule settings read back from
`player.getSettings()`. `policyConfig.abrRules.abandonRequestsRule` records
whether the abandon rule is active, its priority, and its parameters, so runs
can check that it is the same across policies. `policyConfig` is null until a
dash.js player is configured.

Each controller decision adds a `quality_decision` record with the chosen
representation, the previous representation, the reason, `predictedMs` for the
chosen tier, the playable buffer, the available time after the safety margin,
the history length, and the candidate size, size source, prediction, and fit
result for every tier.

Video download records carry the `predictedMs` the controller estimated for
that representation in its latest decision. Downloads during the conservative
start, and audio and init downloads, have `predictedMs` null. `modelVersion`
stays null for policies A and B.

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
