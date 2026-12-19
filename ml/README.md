# Training and export

Python package for download-time model training, calibration, evaluation, and
versioned export.

Training data for v1 is lab-collected downloads only. See
[ADR 0007](../docs/decisions/0007-training-data.md) and
[ADR 0003](../docs/decisions/0003-inference-runtime.md).

## Lab download datasets

`bufferless_ml.dataset` loads and validates datasets written by the lab
collector (see [lab/README.md](../lab/README.md)).

```bash
python -m bufferless_ml.dataset /workspace/bufferless-data/lab-v1
```

### Splits and labels

- `split_by_trace` and `split_by_trace_stratified` keep every row sharing a
  `trace_key` in a single split (`train`, `calibration`, or `test`).
  Stratifying by `script_name` ensures each network script is represented in
  every split with zero trace or session overlap.
- `regression_rows(rows, media_type="video")` selects completed video downloads
  only. Non-completed rows have `duration_ms: null` and are never treated as
  0 ms labels.

## Training and export

Train the seeded quantile MLP from a versioned config and export the model
bundle:

```bash
python -m bufferless_ml.train \
  --config ml/configs/mlp-v1.json \
  --dataset /workspace/bufferless-data/lab-v1 \
  --output-dir ml/models/mlp-v1
```

Each exported bundle under `ml/models/<model_version>/` contains:

- `weights.json` — versioned TypeScript runtime weights, z-score normalization
  stats (fit on train only), feature schema v1 transforms, and log-space
  calibration offsets.
- `model.onnx` — ONNX interchange and verification artifact (not used as the
  browser runtime), checked with `onnx.checker.check_model` and verified against
  PyTorch via ONNX Runtime.
- `parity_vectors.json` — 32 held-out test-set inputs and expected
  `[p50_ms, p90_ms]` outputs for Python-to-TypeScript numerical parity tests.
- `eval_report.json` — actual evaluation metrics on the held-out calibration
  and test splits, per-script breakdown, and baseline comparisons.

See [ml/models/mlp-v1/README.md](models/mlp-v1/README.md) for the `mlp-v1`
architecture and evaluation summary.
