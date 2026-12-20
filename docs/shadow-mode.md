# Opt-In Shadow-Mode Forecast Evaluation

Shadow mode lets Bufferless evaluate `mlp-v5` download-time forecasts alongside real playback **without changing quality selection**.

> **Honesty rule**: Shadow mode measures forecast accuracy and runtime overhead only; it cannot prove stall reduction.

## How It Works

- **Opt-in only**: Disabled by default. Enable locally or during a real-network check via `?shadow=1` or the **Shadow forecast (opt-in)** toggle on the Watch page.
- **Stock dash.js stays 100% in charge**: Shadow mode never installs a custom quality rule or modifies dash.js ABR settings.
- **Strict chunk pairing**: Predictions are run in the background Web Worker using only causal prior download history and paired exclusively against the actual download duration of the exact video chunk that stock dash.js requested.
- **Measured metrics**:
  - Matched chunk count (`matchedChunks`)
  - p50 forecast error (`p50MaeMs`, `p50MedAeMs`)
  - p90 interval coverage (`p90Coverage`)
  - Worker inference latency overhead (`inferenceMs.p50`, `p95`, `max`)
- **Zero fabricated results**: `reports/benchmark-v5/experiments.json` and `/results.html` kept Real-Network Shadow Testing marked **Not run yet** until the `shadow-v1` evaluation below was executed and published.

## Real-Network Evaluation (`shadow-v1`)

On 2026-12-19, two shadow-mode sessions ran against the live deployment with headless desktop Chrome:

| Session        | URL                                                  | Playback | Seeks                          | Policy in charge  |
| -------------- | ---------------------------------------------------- | -------- | ------------------------------ | ----------------- |
| Big Buck Bunny | `https://bufferless.pages.dev/?shadow=1`             | ~110 s   | 2 (at ~40 s and ~75 s of wall) | Stock dash.js (A) |
| Sintel         | `https://bufferless.pages.dev/?clip=sintel&shadow=1` | ~110 s   | 2 (to 300 s and 600 s)         | Stock dash.js (A) |

Measured results, read from `window.__bufferlessShadow.flush()` and `getRecords()` after each session:

| Session        | Matched chunks | p50 MAE  | p50 median AE | p90 coverage | Inference p50 / p95 / max |
| -------------- | -------------- | -------- | ------------- | ------------ | ------------------------- |
| Big Buck Bunny | 97             | 130.5 ms | 111.9 ms      | 85.6%        | 2.1 / 3.8 / 4.3 ms        |
| Sintel         | 142            | 147.3 ms | 85.9 ms       | 77.5%        | 1.9 / 3.2 / 6.0 ms        |
| **Combined**   | **239**        | 140.5 ms | 96.0 ms       | 80.8%        | 2.0 / 3.5 / 6.0 ms        |

Network environment: headless desktop Chrome on a Linux host with an unshaped AT&T (AS7018) internet connection, over public HTTPS to Cloudflare Pages and the public R2 media bucket. This is not a mobile, congested, or throttled network, so the download times are mostly short and the errors above mostly reflect how well the model predicts fast downloads. No chunks were skipped, and neither session logged console errors or failed requests.

Device check: Rohit (`rao305`) also played both clips with `?shadow=1` on an iPhone 17 Pro (iOS 27.2.1, Safari). No shadow summary was exported from the phone, so no device metrics are reported.

Honesty notes:

- Shadow mode measures forecast accuracy and inference overhead only; it cannot prove stall reduction.
- Stock dash.js stayed in charge in both sessions (`policy: "a"`, `customQualityRule: null`, `mlActive: false`).
- Worker inference latency here (about 2 ms p50) is the end-to-end round trip through the background worker on this host, not the bare model runtime.
- The full artifact, including every matched record, is `reports/shadow-v1/shadow-summary.json`. `/results` reads it through `reports/benchmark-v5/experiments.json`.
