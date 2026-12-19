# Controlled A/B/C Benchmark (benchmark-v1)

All results in this directory come from **controlled network replay** (local userspace pacing proxy in `@bufferless/lab` + headless desktop Chromium). They are not real-network shadow testing or live viewer A/B evidence.

## Files

- `dev-manifest.json` — Development split manifest (unseen seed `101`, 2 clips x 6 scripts x 4 arms = 48 runs).
- `dev-runs.json` — Compact per-run metrics from the development split.
- `gates.json` — Frozen release gates set after inspecting `dev` and committed before running `holdout`.
- `holdout-manifest.json` — Frozen holdout split manifest (unseen seeds `201, 202`, 2 clips x 6 scripts x 4 arms = 96 runs; strictly separated from `lab-v1` training seeds `1..6`).
- `holdout-runs.json` — Compact per-run metrics from the single holdout evaluation.
- `scorecard.md` & `scorecard.json` — Generated benchmark scorecard with playback metrics, model diagnostics, trace-level paired bootstrap 95% confidence intervals, failure accounting, and gate verdicts.

## Regenerate Scorecard

Regenerate `scorecard.md` and `scorecard.json` from the saved run files in one command:

```bash
pnpm scorecard
# or directly:
pnpm --filter @bufferless/lab scorecard -- --dir ../reports/benchmark-v1
```

The command is deterministic: the scorecard timestamp is taken from the saved
inputs (the latest run `executedAtIso`, or the gates `frozenAtIso` when no runs
exist) and the output is formatted with the repository Prettier configuration,
so regenerating from unchanged inputs leaves no diff.

## Re-run Benchmark Splits

Build the player and run a manifest against packaged media:

```bash
pnpm build
pnpm --filter @bufferless/lab benchmark -- \
  --manifest ../reports/benchmark-v1/dev-manifest.json \
  --media-dir /workspace/bufferless-media-out \
  --app-dir ../player/dist \
  --raw-dir /workspace/bufferless-data/benchmark-v1 \
  --out-dir ../reports/benchmark-v1
```
