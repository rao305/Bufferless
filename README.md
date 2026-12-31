# Bufferless

Bufferless is a browser video player that asks whether predicting the next chunk's download time with a small learned model can cut freezing on unstable connections. It pairs stock [dash.js](https://github.com/Dash-Industry-Forum/dash.js) with an optional ML adaptive-bitrate policy (Policy C) and evaluates that policy in three separate stages: controlled network replay, real-network shadow mode, and a small opt-in A/B pilot.

![Compare page replaying the Big Buck Bunny sharp-cliff trace: Stock dash.js stalls with an empty buffer while Bufferless (Policy C) keeps playing, with the buffer and quality charts below](docs/figures/compare.gif)

**Live demo: [bufferless.pages.dev](https://bufferless.pages.dev)** · [Compare](https://bufferless.pages.dev/compare) · [Results](https://bufferless.pages.dev/results) · [Sintel](https://bufferless.pages.dev/?clip=sintel) · [Shadow mode](https://bufferless.pages.dev/?shadow=1)

The public site plays stock dash.js (Policy A) by default. The model only takes over quality selection when it is explicitly requested, and a kill switch in the release config turns it off everywhere.

**Watch: Sintel playing in Auto quality at 720p**

![Watch page playing Sintel at 720p](docs/assets/watch.png)

## Screenshots

**Compare: stock dash.js vs Policy C (mlp-v5) on the Big Buck Bunny sharp-cliff replay**

![Compare page replaying the sharp-cliff trace, with buffer and quality charts](docs/assets/compare.png)

**Results: holdout gate verdict, frozen gate results (5 of 5 passed), and aggregate results by arm**

![Results page with the holdout gate verdict, frozen gate results, and aggregate results by arm](docs/assets/results.png)

## Key results

| Evidence tier                                 | What ran                                                                                                       | Result                                                                                                                                                                                                                                                                                                                                                                  |
| --------------------------------------------- | -------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. Controlled network replay (`benchmark-v5`) | 128 holdout runs (32 traces x 4 policies) through a userspace pacing proxy, unseen seeds, frozen gates         | Policy C cut stall time on unstable scripts by **71.3%** vs stock dash.js (180.07 s -> 51.62 s). Policy C also stalled less than the EWMA baseline, Policy B (51.62 s vs 53.27 s). Time-weighted bitrate was 1.5% lower than stock, p95 startup was 2 ms faster, and every run completed. All 5 of 5 gates passed. The TypeScript MLP ran at 0.10 ms p95 per inference. |
| 2. Real-network shadow mode (`shadow-v1`)     | 2 sessions on the live site (Big Buck Bunny and Sintel), 239 matched chunks, stock dash.js in charge           | p50 median absolute error **96.0 ms**, p90 interval coverage **80.8%**, worker round-trip latency **3.5 ms** p95, 0 errors. Shadow mode checks forecast accuracy and overhead only; it does not measure stall reduction.                                                                                                                                                |
| 3. Small opt-in A/B pilot (`pilot-v1`)        | 8 maintainer-started sessions on the live site, 4 on Policy A and 4 on Policy C, about 45 s each with one seek | All 8 sessions completed with 0 stalls on both arms. Startup median was 412.6 ms on A and 338.2 ms on C; one Policy A session took 11.3 s to start. With 4 sessions per arm on a fast, unshaped connection, this sample is too small to compare the arms and is not a production result.                                                                                |

Full numbers and per-session detail are on the [Results page](https://bufferless.pages.dev/results) and in [reports/](reports/).

## Two-minute demo

1. **Compare** ([/compare](https://bufferless.pages.dev/compare), about 45 s). Pick `sharp-cliff` on Big Buck Bunny. Stock dash.js keeps a high quality into the bandwidth drop and stalls; Policy C drops quality before the drop and keeps playing. Switch the left side to Policy B to compare the same controller with the EWMA predictor instead of the model.
2. **Results** ([/results](https://bufferless.pages.dev/results), about 45 s). Walk through the holdout gate table, the per-arm aggregates, and the paired differences with bootstrap confidence intervals, then the shadow and pilot sections below them.
3. **Watch with shadow mode** ([/?shadow=1](https://bufferless.pages.dev/?shadow=1), about 30 s). Play a clip and open the shadow panel to see predicted vs observed download times and the running error and coverage numbers.

## How it works

- **Model.** A small MLP predicts the download time (p50 and p90) of each candidate chunk from recent download history and chunk sizes, in the spirit of [Puffer](https://puffer.stanford.edu/) and Fugu (Yan et al., NSDI 2020). It is trained in PyTorch (`ml/`) and exported to JSON weights.
- **Browser inference.** The player runs the MLP in a Web Worker with a hand-written TypeScript forward pass, so there is no ONNX or WASM runtime to download. Parity tests check the TypeScript output against the Python model.
- **Calibration.** The p90 estimate uses split-conformal calibration scaled by recent throughput volatility, and Policy C uses the p90 as its safety margin when choosing a tier.
- **Policies.** Policy A is stock dash.js. Policy B uses the same Bufferless controller with an EWMA throughput estimate. Policy C swaps in the MLP. Comparing B and C isolates what the model adds.
- **Network lab.** `lab/` contains a userspace token-bucket pacing proxy and scripted network traces (sharp cliff, outage, volatile cellular, and others) used to replay the same conditions for every policy.
- **Evaluation discipline.** Benchmark gates were frozen before the holdout ran, holdout seeds were kept out of training, and paired bootstrap confidence intervals are reported per comparison.
- **Deployment.** The site is static on Cloudflare Pages, and the DASH segments are served from Cloudflare R2 with range requests and CORS limited to the site origin.
- **Safety.** `player/public/release-config.json` sets the public default policy, enables or disables ML, and holds the pilot settings and kill switch. If the config cannot be loaded, the player falls back to stock dash.js.

```
player/     Web app: watch, compare, and results pages; policies; inference worker; pilot and shadow logic
media/      DASH packaging and byte-size index
lab/        Userspace pacing proxy, network scripts, benchmark runner
ml/         Training, export, calibration, and evaluation
reports/    Benchmark scorecards, shadow summary, pilot summary
deploy/     R2 CORS rules and deploy config checks
docs/       Spec, architecture, decisions, browser support, media credits
```

## Local development

Requirements: Node.js 22 (`.nvmrc`), pnpm 10.33.4, Python 3.12 (`.python-version`), and FFmpeg for packaging media.

```bash
pnpm install
pnpm test
pnpm lint
pnpm typecheck
pnpm build

# Browser tests (desktop Chromium, needs packaged media)
pnpm --filter @bufferless/player test:e2e

python3 -m venv .venv
. .venv/bin/activate
pip install -e "./ml/[dev]" -e "./media/[dev]"
pytest ml
pytest media
```

The watch page plays packaged media from a local directory served under `/media`. Packaging is documented in [media/README.md](media/README.md).

```bash
export BUFFERLESS_MEDIA_DIR=/path/to/packaged-media
pnpm --filter @bufferless/player dev
```

`VITE_MEDIA_BASE_URL` changes the media base URL, for example to the R2 bucket used by the live site.

### Release config

```json
{
  "publicDefaultPolicy": "a",
  "mlEnabled": false,
  "killSwitch": false,
  "pilot": { "enabled": false, "mlShare": 0.1 }
}
```

- By default, normal visits and `?policy=c` stay on Policy A and never load the model.
- `?policy=c&ml=1` turns on Policy C for local testing while `killSwitch` is `false`.
- `"killSwitch": true` disables ML everywhere, including `?ml=1`, without a code change.

The opt-in pilot assignment, guardrail, and privacy rules are described in [docs/pilot-protocol.md](docs/pilot-protocol.md). The pilot stays disabled on the public site.

## Browser support

Desktop Chromium is the main target. Adaptive playback on iPhone needs iOS 17.1 or later with ManagedMediaSource; where adaptive playback is unsupported, the player serves a progressive MP4 as standard playback. Adaptive playback was checked on an iPhone 17 Pro (iOS 27.2.1, Safari). Android Chrome has not been checked on a real device. See [docs/browser-support.md](docs/browser-support.md).

## Media credits

Big Buck Bunny and Sintel are (c) Blender Foundation, licensed under [CC BY 3.0](https://creativecommons.org/licenses/by/3.0/). See [docs/MEDIA_CREDITS.md](docs/MEDIA_CREDITS.md). The packaged media files are not committed to this repository.

## Documentation

- [Product spec](docs/SPEC.md)
- [Architecture](docs/architecture.md)
- [Decisions](docs/decisions/README.md)
- [Shadow mode](docs/shadow-mode.md)
- [Pilot protocol](docs/pilot-protocol.md)
- [Contributing](CONTRIBUTING.md)

## License

Code is MIT licensed ([LICENSE](LICENSE)). Media stays under its own licenses.
