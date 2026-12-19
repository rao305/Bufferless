# Opt-In Shadow-Mode Forecast Evaluation

Shadow mode lets Bufferless evaluate `mlp-v3` download-time forecasts alongside real playback **without changing quality selection**.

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
- **Zero fabricated results**: `reports/benchmark-v3/experiments.json` and `/results.html` keep Real-Network Shadow Testing marked **Not run yet** until a real shadow evaluation is executed and published.
