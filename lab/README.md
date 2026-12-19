# Network lab

The network lab is a local pacing proxy that gives every benchmark run the same
repeatable network. It serves packaged media from a directory, or forwards
requests to a local origin, and limits how fast response bodies are sent.

It listens on `127.0.0.1` only, and an upstream origin must also be on
localhost. It does not change system network settings, so it cannot slow down
other traffic on the machine. Only clients that connect to the proxy are paced.

See [ADR 0004](../docs/decisions/0004-network-lab.md).

## Running

```bash
pnpm install
pnpm --filter @bufferless/lab build

# Serve packaged media from a directory
node lab/dist/cli.js --media-dir /path/to/packaged-media --script steady-constrained --seed 1

# Or proxy a local origin, such as the player's preview server
node lab/dist/cli.js --upstream http://127.0.0.1:4173 --port 8787
```

`BUFFERLESS_MEDIA_DIR` can be used instead of `--media-dir`. Media is served
at the root and also under `/media/`, which matches the path the player's dev
server uses.

| Option                | Meaning                                                        |
| --------------------- | -------------------------------------------------------------- |
| `--media-dir <dir>`   | Directory of packaged media to serve.                          |
| `--upstream <url>`    | Local origin to proxy instead of a directory.                  |
| `--static-dir <dir>`  | Player build served without pacing under `/__lab/static/`.     |
| `--scripts-dir <dir>` | Directory of script JSON files. Defaults to `lab/scripts`.     |
| `--script <name>`     | Script selected at startup.                                    |
| `--seed <n>`          | Seed for that script. Defaults to the script's `default_seed`. |
| `--port <n>`          | Port on `127.0.0.1`. Defaults to 8787. `0` picks a free port.  |
| `--log <file>`        | Write run and request records as JSON lines.                   |
| `--list-scripts`      | Print the available scripts and exit.                          |

## Runs

Selecting a script does not start the trace clock. Media is served without
pacing until a run starts, so a benchmark should start the run explicitly and
use that moment as the trace-start event for every policy.

```bash
curl -X POST http://127.0.0.1:8787/__lab/run/start \
  -H 'content-type: application/json' \
  -d '{"script":"gradual-slowdown","seed":3}'

curl http://127.0.0.1:8787/__lab/status
curl http://127.0.0.1:8787/__lab/scripts
curl -X POST http://127.0.0.1:8787/__lab/run/stop
```

`POST /__lab/run/start` accepts `script` and `seed`. Both are optional if a
script was selected earlier. Starting a run again resets the clock, the token
bucket, and the byte count, and increases `run_id`.

`GET /__lab/status` returns `running`, `script`, `version`,
`schema_version`, `seed`, `run_id`, `elapsed_ms`, `bytes_served`,
`active_requests`, `target_kbps`, and `outage`.

With `--log`, the file gets one `run_start` record per run and one
`request` record per media response. A request record has the method, URL,
range, status, bytes sent, wall-clock start and end, trace start and end in ms,
duration, outcome (`completed`, `aborted`, `dropped`, or `read_error`),
run id, script name, script version, and seed.

## HTTP behavior

- `GET` and `HEAD` are supported. Other methods get 405.
- Single byte ranges are supported, including suffix ranges. A range that
  cannot be satisfied gets 416.
- Every response carries `Cache-Control: no-store` and
  `Access-Control-Allow-Origin: *`, so repeated runs do not reuse cached
  segments and the player can load media from another local port.
- Paths that resolve outside the media directory get 404.

## Shared budget

Each run has one token bucket. Credit is added every 2 ms at the script's rate
for the current trace time. All open media responses draw from that bucket and
are served round-robin in small slices, so two simultaneous requests, such as
an audio segment and a video segment, share the link instead of each getting
the full rate. The bucket holds at most `burst_ms` of credit (50 ms by
default), which bounds bursts after idle periods. No credit builds up during an
outage.

`latency_ms` is a one-way delay added before each response starts.

During an outage the rate is zero. With mode `stall`, open responses stay
open and resume after the outage. With mode `drop`, open responses are
closed and new responses that start during the outage are closed too, so the
client has to request again.

## Network scripts

Scripts live in `lab/scripts` as JSON. Example:

```json
{
  "schema_version": 1,
  "name": "gradual-slowdown",
  "version": "1.0.0",
  "description": "Starts near 6 Mbps, holds, then drops in steps to about 800 kbps.",
  "default_seed": 1,
  "latency_ms": 40,
  "latency_jitter_ms": 0,
  "burst_ms": 50,
  "jitter": { "amplitude": 0.05, "step_ms": 500 },
  "segments": [
    { "duration_ms": 15000, "from_kbps": 6000, "to_kbps": 6000 },
    { "duration_ms": 15000, "to_kbps": 3000 }
  ],
  "after_end": "hold",
  "outages": [{ "start_ms": 20000, "duration_ms": 3000, "mode": "stall" }]
}
```

- Rates are in kbps, where 1 kbps = 1000 bits per second.
- Each segment runs for `duration_ms`. The rate moves linearly from
  `from_kbps` to `to_kbps`. If `from_kbps` is omitted, it is the previous
  segment's `to_kbps`. The first segment must set `from_kbps`.
- `after_end` is `hold` (stay at the last rate) or `loop` (start over,
  outages included).
- `jitter.amplitude` multiplies the rate by a seeded value between
  `1 - amplitude` and `1 + amplitude`, redrawn every `step_ms`.
- `latency_jitter_ms` adds a seeded delay between 0 and that value to each
  response.
- `outages` lists windows with no throughput. `mode` is `stall` or
  `drop`.
- Unknown fields and invalid values are rejected when scripts are loaded.

The same script name, version, and seed always produce the same rate schedule
and latency sequence. Change `version` whenever a script's behavior changes,
and record the name, version, and seed with every run.

| Script               | Behavior                                                                                      |
| -------------------- | --------------------------------------------------------------------------------------------- |
| `steady-fast`        | About 20 Mbps, 20 ms latency.                                                                 |
| `steady-constrained` | About 1.5 Mbps, 40 ms latency.                                                                |
| `gradual-slowdown`   | About 6 Mbps, stepping down to about 800 kbps by 55 s.                                        |
| `repeated-dips`      | About 5 Mbps with drops to about 1 Mbps for 5 s every 15 s.                                   |
| `outage`             | About 4 Mbps with a 3 s stall from 20 s to 23 s.                                              |
| `recovery`           | About 3 Mbps, a 4 s drop outage from 15 s to 19 s, then a climb from 500 kbps back to 3 Mbps. |

All six scripts are version `1.0.0` with `default_seed` 1 and 5% jitter.

## Verification

```bash
pnpm --filter @bufferless/lab verify
pnpm --filter @bufferless/lab verify -- --script repeated-dips --seed 4
```

The command starts the proxy on a free loopback port with a 64 MB test file and
checks each script with known-size transfers:

- one stream, compared with the script's average rate over the window;
- two simultaneous streams, where the combined throughput must match the
  script's rate, not twice it;
- later windows for `gradual-slowdown` and `repeated-dips`;
- outage windows, which must deliver no bytes, and recovery afterwards;
- a byte range request.

Rates are measured from bytes received between two points on the trace clock.
The tolerance is +/- 15% of the target. The command exits with a non-zero
status if any check fails. `--json <file>` saves the results.

The unit and integration tests run with `pnpm test`, which CI runs too.

## What not to use for measurement

Chrome DevTools network throttling is fine for development checks in the
browser. It is not used for benchmark measurement, because it does not model a
shared link the same way across runs and is not driven by these scripts.
Benchmark runs go through this proxy.

mahimahi can be used as an optional packet-level cross-check of the proxy. It
is not required to run the lab.

## Limitations

- Pacing happens in user space on loopback, so it shapes application bytes. It
  does not model packet loss, reordering, or TCP congestion control.
- Timing depends on the Node.js timer, which is accurate to a few milliseconds
  on an idle machine. Heavy CPU load on the same machine can lower the
  delivered rate.
- Latency is applied once per response, not per packet.

## Collecting download traces

The collector records real segment downloads through the pacing proxy so the
download-time model can be trained on measured request-to-completion times.
Each session is one clip, one video tier, one script, and one seed. The
collector starts a run on its own `LabServer` on a free loopback port and then
acts like a player filling its buffer: for every 2 s media window it requests
the tier's video segment and the audio segment with the same number at the
same time, so both share the run's token bucket. If a session reaches the end
of the clip, it starts the clip again, wrapping video and audio together so
the pairing holds. It waits for both to finish
before starting the next window. A request that fails, for example because a
`drop` outage closed it, is requested again after `--retry-delay-ms`, and every
attempt is kept as its own row.

```bash
pnpm --filter @bufferless/lab build
pnpm --filter @bufferless/lab collect -- \
  --media-dir /workspace/bufferless-media-out \
  --out-dir /workspace/bufferless-data/lab-v1
```

| Option                  | Meaning                                                                 |
| ----------------------- | ----------------------------------------------------------------------- |
| `--media-dir <dir>`     | Packaged media with one directory per clip (or `BUFFERLESS_MEDIA_DIR`). |
| `--out-dir <dir>`       | Where `manifest.json` and `downloads.jsonl` are written.                |
| `--dataset-version <v>` | Version written to the manifest. Defaults to `lab-v1`.                  |
| `--clips <a,b>`         | Clip ids. Defaults to `big-buck-bunny,sintel`.                          |
| `--scripts <a,b>`       | Script names. Defaults to all six scripts.                              |
| `--tiers <a,b>`         | Video tiers swept separately. Defaults to `360p,480p,720p`.             |
| `--seeds <a,b>`         | Seeds. Defaults to `1,2,3,4,5,6`.                                       |
| `--session-ms <n>`      | Trace time per session before no new window starts. Defaults to 35000.  |
| `--concurrency <n>`     | Sessions collected at the same time. Defaults to 3.                     |
| `--timeout-ms <n>`      | Per-request timeout. Defaults to 30000.                                 |
| `--retry-delay-ms <n>`  | Pause before retrying a failed request. Defaults to 500.                |
| `--scripts-dir <dir>`   | Script directory. Defaults to `lab/scripts`.                            |

The default run is 2 clips x 3 tiers x 6 scripts x 6 seeds = 216 sessions.
Each session takes about the session length in real time, because the proxy
paces in real time, so the full run takes roughly 35 minutes at concurrency 4.
Sessions run in separate `LabServer` instances. Measured pacing at concurrency
4 and 6 matched a single session within a fraction of a percent.

Sweeps are per tier on purpose: every tier is downloaded under every script
and seed, so the data is not limited to the tiers one playback policy happened
to choose.

### Dataset format

The output directory has `manifest.json` and `downloads.jsonl`.

`manifest.json` has `schema_version` (1), `dataset_version`, `created_at`,
`collector_version`, `media_dir`, `clips` (clip id, SHA-256 of its
`segments.json`, which is also the encode version, and the tier list),
`scripts` (name, version, seeds), the sweep settings, `session_count`,
`trace_count`, `row_count`, `completed_count`, `non_completed_count`,
`status_counts`, `label_handling_policy`, `split_key`, and
`split_key_documentation`.

`downloads.jsonl` has one row per segment request, ordered by `session_id`
and `seq`:

| Field                                                       | Meaning                                                                                         |
| ----------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| `session_id`                                                | `<clip>/<tier>/<script>:<version>:seed-<seed>`, one per session.                                |
| `trace_key`                                                 | `<script>:<version>:seed-<seed>`. The split key: all rows of a trace stay in one split.         |
| `clip_id`, `encode_hash`                                    | Clip and SHA-256 of its `segments.json`.                                                        |
| `script_name`, `script_version`, `seed`                     | Network script identity.                                                                        |
| `sweep_tier`                                                | Video tier of the session: `360p`, `480p`, or `720p`.                                           |
| `seq`, `window`, `attempt`                                  | Request order in the session, media window, and attempt number for that segment.                |
| `run_elapsed_ms_at_start`, `request_end_ms`                 | Trace time when the request started and when the attempt ended.                                 |
| `media_type`                                                | `video` or `audio`.                                                                             |
| `representation_id`, `segment_index`, `segment_duration_ms` | Requested representation and segment.                                                           |
| `tier_height`, `tier_bitrate_bps`                           | Height (null for audio) and target bitrate of the representation.                               |
| `requested_bytes`, `received_bytes`                         | Size from `segments.json` and body bytes actually received.                                     |
| `http_status`                                               | Response status, or null if no response headers arrived.                                        |
| `status`                                                    | `completed`, `failed`, `timeout`, or `aborted`.                                                 |
| `duration_ms`                                               | Request-to-completion time, only when `status` is `completed` and all bytes arrived; else null. |
| `elapsed_ms`                                                | Time from request start until the attempt ended, for every status.                              |
| `history_count`                                             | Completed video downloads in the session that ended before this request started.                |
| `last_completed_age_ms`                                     | Time since the latest of those finished, or null.                                               |
| `recent_bytes`, `recent_durations_ms`                       | Sizes and durations of up to the last 5 of those video downloads, oldest first.                 |
| `recent_throughput_kbps`                                    | Harmonic mean of their per-download throughputs (`received_bytes * 8 / elapsed_ms`), or null.   |
| `recent_throughput_std_kbps`                                | Population standard deviation of those throughputs, or null with fewer than two.                |
| `last_throughput_kbps`                                      | Throughput of the latest of those video downloads, or null.                                     |
| `recent_failure_count`                                      | Failed, timed-out, or aborted requests among the last 5 attempts that ended before the start.   |

History features only use attempts in the same session that ended at or before
the request started, so they never include the current request or anything
later. Throughput of a download uses its full request-to-completion time,
including the script's latency.

### Labels

`duration_ms` is the label and is set only for completed downloads that
received every byte. Failed, timed-out, and aborted attempts are kept with
`duration_ms` null and their `elapsed_ms`, so playback evaluation can use
them. They are left out of regression targets and are never treated as 0 ms.

Collected datasets are not committed. Keep them outside the repository, for
example under `/workspace/bufferless-data/`.

## Controlled A/B/C benchmark

Run all four arms (`a`, `b`, `c`, and `lowest`) under isolated per-run pacing proxy instances and fresh headless Chromium contexts with cache disabled:

```bash
pnpm build
pnpm --filter @bufferless/lab benchmark -- \
  --manifest ../reports/benchmark-v1/dev-manifest.json \
  --media-dir /path/to/media \
  --app-dir ../player/dist \
  --raw-dir /path/to/raw-output \
  --out-dir ../reports/benchmark-v1
```

Regenerate the benchmark scorecard (`scorecard.md` and `scorecard.json`) from saved inputs:

```bash
pnpm scorecard
```
