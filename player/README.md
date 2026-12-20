# Player

Vite and TypeScript web app for the Bufferless watch page.

The watch page plays Big Buck Bunny with stock dash.js 5.3.0. dash.js is pinned to
exactly `5.3.0`. Policy A is stock dash.js and is the public default. Policy B
uses the Bufferless quality controller with a recent-throughput estimate. Policy C
uses the exact same quality controller backed by `mlp-v1` p90 download-time
estimates running in a Web Worker, gated behind `/release-config.json`.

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
- `/?policy=c` (or `/?policy=c&ml=1` when `mlEnabled: false` in release config):
  policy C, the exact same Bufferless controller backed by `LearnedDownloadTimeEstimator`
  using `mlp-v1` conservative `p90Ms` download-time estimates. `policyVersion` is
  `policy-c-mlp-v1` and `modelVersion` is `mlp-v1` (or `null` on fallback).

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
segment downloads, which needs at least two samples. Policy C uses the exact same `QualityController` and dash.js 5.3.0 rule
configuration as Policy B, passing `LearnedDownloadTimeEstimator` through the
adapter's `estimator` option. Because dash.js's `getSwitchRequest()` is
synchronous, `PolicyAdapter.prewarm()` prewarms the Web Worker across candidate
video tiers and quantized `last_completed_age_ms` buckets (500 ms steps) whenever
download history or segment sizes update. If the worker is not ready, fails, or
misses cache, the estimator never blocks the request: it falls back immediately
to `RecentThroughputEstimator` and records `reason: "model_fallback"` and
`modelVersion: null`.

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

## Model inference

`player/src/inference/` runs the `mlp-v1` download-time model in the browser
with plain TypeScript. There is no ONNX Runtime or WASM.

- `weights.ts` parses `ml/models/mlp-v1/weights.json` and checks the weights
  schema version, `model_version`, and `feature_schema_version` together. It
  also checks the feature names and their order, the normalization stats
  (`std > 0`), layer shapes and activations, and the output head. Callers can
  pass `expectedModelVersion`, `expectedFeatureSchemaVersion`, and
  `maxModelAgeMs`. Rejections return `schema_mismatch`, `stale_model`, or
  `invalid_weights`; the client reports `invalid_weights` as
  `schema_mismatch`.
- `features.ts` is a port of `ml/src/bufferless_ml/features.py`: feature schema
  v1 with 23 features, the last five completed downloads aligned newest first,
  and the same `log1p` transforms. NaN, infinite, negative, or missing inputs
  return an error instead of a vector. `buildDecisionTimeInputs()` builds the
  inputs from download history the same way `expected_features()` does in
  `ml/src/bufferless_ml/dataset.py`.
- `mlp.ts` runs z-score normalization, the dense layers with ReLU, and the
  monotonic log-ms head with calibration offsets, so `p90Ms >= p50Ms > 0`.
- `worker.ts` holds the model and answers prediction requests inside a
  dedicated module worker.
- `client.ts` is the `InferenceClient`. `start()` fetches the weights and
  starts the worker in the background. `predict(input, { deadlineMs })` waits
  at most the deadline (20 ms by default). `predictNow(input)` is synchronous:
  it returns the cached prediction for the same inputs, or a fallback, and
  schedules the worker request on a miss. `prewarm()` schedules predictions
  ahead of time. Neither call throws or waits on loading.

Fallback reasons are `not_ready`, `stale_model`, `schema_mismatch`,
`invalid_input`, `worker_error`, and `deadline_exceeded`. A prediction that
misses its deadline still finishes in the worker and is cached for later
calls. After a worker crash, in-flight requests fall back with
`worker_error` and the client starts a new worker, up to three times.
`getStats()` reports prediction and cache hit counts, fallback counts by
reason, worker restarts, and decision latency (p50, p95, max).

The watch page calls `schedulePageInference()` in `page.ts`. After the
page's `load` event it loads the client chunk, which starts the worker and
fetches `/models/mlp-v1/weights.json`. Playback does not wait for any of
this. The client is available as `window.__bufferlessInference` for tests.
`?modelUrl=` overrides the weights URL for testing load failures. The Vite
plugin in `vite.config.ts` serves `ml/models` under `/models` in dev and
preview and copies `weights.json` to `dist/models/mlp-v1/` in the build.

### Python parity

`tests/inference-parity.test.ts` loads `ml/models/mlp-v1/weights.json` and the
32 held-out rows in `parity_vectors.json`. The tolerance is relative 1e-5 or
absolute 1e-3 ms, whichever is met. Results:

- Raw features and normalized features match Python exactly (max absolute
  difference 0).
- p50 and p90: max relative difference 8.5e-7, max absolute difference
  0.0021 ms. The relative difference is well inside 1e-5. The largest absolute
  difference is on the largest prediction and matches the pure-Python
  reference difference against PyTorch in `ml/models/mlp-v1/README.md`.
- The Playwright test gets the same differences from the real worker in
  desktop Chromium.

### Bundle size and latency

Measured on the production build in desktop Chromium (Playwright, headless)
on this Linux machine. Gzip sizes use Node's `zlib.gzipSync` at level 9, the
same as the Playwright bundle test:

| File                          |     Raw | Gzip (level 9) |
| ----------------------------- | ------: | -------------: |
| Main entry before this change | 896,380 |        271,794 |
| Main entry after this change  | 898,123 |        272,580 |
| Inference client chunk        |   8,334 |          2,890 |
| Inference worker chunk        |   8,041 |          2,781 |
| `models/mlp-v1/weights.json`  | 102,147 |         38,291 |

The main entry grows by 1,743 bytes raw and 786 bytes gzipped for the
background loader. The client and worker chunks together are 5,671 bytes
gzipped, and with `weights.json` the total is about 44 KB gzipped, compared
with about 3.8 MB gzipped for the ONNX Runtime Web WASM build.

Decision latency over 200 calls on the 32 parity inputs, after 20 warm-up
calls:

| Path                                       | p50 ms | p95 ms | max ms |
| ------------------------------------------ | -----: | -----: | -----: |
| `predict()`, round trip through the worker |    0.1 |    0.6 |    4.9 |
| `predictNow()`, cached, synchronous        |    0.0 |    0.0 |    0.1 |

The async round trip p95 of 0.6 ms is well under the provisional 20 ms
budget. Results vary slightly between runs; an earlier run measured p95
0.7 ms and max 3.3 ms. Timings use `performance.now()` in the page, which rounds to 0.1 ms.

Only desktop Chromium has been measured. No mobile browser has been checked,
and no browser is labeled as supported for ML inference.

## Release config and kill switch

`player/public/release-config.json` (served at `/release-config.json` with
`cache: "no-store"`) controls whether ML is active globally:

- `publicDefaultPolicy`: default policy when `?policy=` is omitted (`"a"` until
  benchmark gates pass).
- `mlEnabled`: `false` by default. When `false`, `?policy=c` falls back to
  Policy A and the page does not load the inference worker or `weights.json`.
  Local lab and benchmark runs can opt in with `?policy=c&ml=1`.
- `killSwitch`: when `true`, hard-disables ML globally even if `?ml=1` is passed.

To roll back Policy C in production, set `"killSwitch": true` (or
`"mlEnabled": false` with `"publicDefaultPolicy": "a"`) in `/release-config.json`.
Default Policy A and Policy B visits never fetch `weights.json` or start the worker.

## Decision inspector

The watch page includes an optional **Decision inspector** toggle below the
readout, collapsed by default.

- Under Policy B and Policy C, opening the inspector shows the latest decision:
  active policy/model, chosen tier, decision reason, playable buffer and safety
  margin, and per-tier download-time estimates (`p50` and `p90` for Policy C,
  recent-throughput estimate for Policy B).
- Once the requested tier's segment download finishes, the inspector displays
  the observed download time alongside its estimate **only for the tier that was
  actually requested**. Unrequested tiers are explicitly marked `Not requested`
  and never display a measured outcome.
- Under Policy A or Standard playback, the inspector states that stock or
  standard playback is active and no custom controller decisions are being made.

## Compare page

`/compare.html` replays recorded benchmark-v5 holdout runs side by side, with
Stock (dash.js 5.3.0) and Bufferless (Policy C, mlp-v5) labeled. Both panes and
the charts follow one shared replay clock. Each pane shows the progressive MP4
of the clip at the media time that run had reached at that moment, so startup
delay, stalls, and failures appear as they were recorded. The page does not
start two live adaptive streams over the visitor's connection, and it says so.

The replay files live in `public/replays/`. `index.json` lists the scenarios in
the picker, and each recorded scenario has one trace file with:

- Metadata: clip, network script and version, seed, split, benchmark commit,
  model version, policy versions, run status, and
  `evidenceType: "controlled_network_replay"`.
- Playable buffer over time, reconstructed from the recorded completion time of
  each segment download and the packaged segment timeline. For Policy C runs
  this matches the buffer the controller logged at each decision to within
  about 0.1 s.
- The rendered video quality over time, from the recorded quality change events.
- Video segment downloads with observed durations, plus the p50 and p90
  download-time predictions Bufferless logged for the requested tier.
- Startup timing, rebuffer intervals, and the failure time for runs that failed.

Scenarios listed without recorded runs show a "Not run yet" message and no
numbers.

## Results page

`/results.html` reports the published experiments, split into three separate
evidence tiers:

1. **Controlled Network Replay**: the benchmark-v5 results. It shows the holdout
   gate verdict, provenance (benchmark commit, model version and weights hash,
   Chromium version, gate freeze time, and sample sizes), the frozen gate
   results, aggregate metrics for arms A, B, C, and lowest, paired differences
   with 95% bootstrap confidence intervals, and model accuracy. The holdout
   split is shown first, with the development split available as a secondary
   view, and each can be narrowed to the unstable scripts. The individual runs
   and failures explorer lists every run in the selected split with filters for
   status, arm, script, and clip. Runs whose scenario has a recorded replay link
   to `/compare.html`.
2. **Real-Network Shadow Testing**: shows the `shadow-v1` results from
   `reports/shadow-v1/shadow-summary.json` (matched chunks, p50 forecast error,
   p90 coverage, and inference overhead per session and combined).
3. **Live Viewer A/B Pilot**: shows "Not run yet" because no pilot has been run.

The page reads `reports/benchmark-v5/experiments.json`, which declares the
status of each tier, together with `scorecard.json`, `holdout-runs.json`,
`dev-runs.json`, and `gates.json`. The Vite config serves these files at
`/results-data/` in dev and preview and copies them to `dist/results-data/` on
build, so the page always shows the committed artifacts and the repository
keeps a single copy of them. A tier marked `unrun` shows no numbers.

Regenerate the replay files from the saved raw benchmark logs:

```bash
pnpm --filter @bufferless/lab replays -- \
  --raw-dir /path/to/benchmark-v5/raw/raw \
  --runs ../reports/benchmark-v5/holdout-runs.json \
  --media-dir /path/to/packaged-media \
  --out-dir ../player/public/replays
```

The command is deterministic, so rerunning it on the same logs leaves no diff.
The raw logs are kept outside the repository.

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
