# mlp-v1

Download-time quantile MLP trained on `lab-v1` (`/workspace/bufferless-data/lab-v1`).

## Architecture and schema

- **Model version**: `mlp-v1`
- **Feature schema version**: `1` (23 decision-time features, history window `K = 5`, newest-first lag alignment)
- **Network**: `23 -> 64 -> 32 -> 2` with ReLU hidden activations (3,682 parameters)
- **Output head**: monotonic log-millisecond parameterization (`log_p50 = clamp(z0, -10, 12)`, `log_p90 = clamp(log_p50 + softplus(clamp(z1, -10, 12)), -10, 12)`, exponentiated to ms) with split-conformal log-space calibration offset applied to `p90`. Guarantees `p90_ms >= p50_ms > 0`.
- **Loss**: combined pinball loss in log-ms space for `q = 0.50` and `q = 0.90`.
- **Seed**: `42` (config `ml/configs/mlp-v1.json`).

## Splits (`lab-v1`, completed video downloads)

Stratified by `script_name` at the `trace_key` level (zero trace or session overlap):

| Split       | Traces | Sessions | Completed video rows |
| ----------- | -----: | -------: | -------------------: |
| Train       |     24 |      144 |               10,717 |
| Calibration |      6 |       36 |                2,673 |
| Test        |      6 |       36 |                2,675 |

## Evaluation results (from `eval_report.json`)

### Calibration and test summary

| Split                    | p50 MAE (ms) | p50 MedAE (ms) | p50 RMSE (ms) | p50 pinball (ms) | p90 pinball (ms) | p50 coverage | p90 coverage |
| ------------------------ | -----------: | -------------: | ------------: | ---------------: | ---------------: | -----------: | -----------: |
| Calibration (raw)        |        40.00 |           3.52 |        243.80 |            20.00 |            15.94 |       46.65% |       89.79% |
| Calibration (calibrated) |        40.00 |           3.52 |        243.80 |            20.00 |            15.93 |       46.65% |       90.05% |
| Test (raw)               |        40.84 |           3.68 |        247.02 |            20.42 |            16.10 |       49.08% |       88.04% |
| Test (calibrated)        |        40.84 |           3.68 |        247.02 |            20.42 |            16.10 |       49.08% |       88.49% |

Split-conformal calibration offset fit on the calibration set: `log_offset_p90 = 0.000675` (multiplicative scale `1.000675x`), `log_offset_p50 = 0.0`. Non-crossing violations: `0`.

### Test breakdown by network script

| Script               |  Rows | p50 MAE (ms) | p50 MedAE (ms) | p90 pinball (ms) | p50 coverage | p90 coverage |
| -------------------- | ----: | -----------: | -------------: | ---------------: | -----------: | -----------: |
| `steady-fast`        | 1,482 |         4.09 |           1.79 |             1.03 |       47.84% |       88.12% |
| `gradual-slowdown`   |   371 |        19.59 |          11.71 |             5.72 |       54.72% |       90.57% |
| `outage`             |   278 |       151.61 |          14.63 |            69.56 |       50.36% |       92.45% |
| `repeated-dips`      |   261 |       138.70 |          24.43 |            62.04 |       48.28% |       77.39% |
| `recovery`           |   167 |        43.32 |          21.88 |             9.27 |       50.30% |       94.01% |
| `steady-constrained` |   116 |        89.07 |          31.17 |            20.12 |       43.97% |       93.97% |

### Baseline comparison on the held-out test set

Evaluated on the exact same test rows where each baseline produces an estimate:

| Estimator                                               | Test rows | p50 MAE (ms) | p50 MedAE (ms) | p50 RMSE (ms) | p50 pinball (ms) | p90 pinball (ms) | p90 coverage |
| ------------------------------------------------------- | --------: | -----------: | -------------: | ------------: | ---------------: | ---------------: | -----------: |
| Policy B (`RecentThroughputEstimator`, `min_samples=2`) |     2,603 |        62.09 |           5.82 |        262.40 |            31.05 |            34.38 |       49.67% |
| `mlp-v1` on Policy B rows                               |     2,603 |        37.66 |           3.55 |        238.75 |            18.83 |            15.13 |       88.40% |
| Harmonic throughput (`min_samples=1`)                   |     2,639 |       124.75 |           6.48 |        479.90 |            62.37 |            39.93 |       53.35% |
| `mlp-v1` on harmonic rows                               |     2,639 |        37.46 |           3.61 |        237.15 |            18.73 |            15.05 |       88.44% |

## Verification

- ONNX Runtime vs PyTorch max relative diff: `1.02e-7` (max abs diff `0.000031 ms`)
- Pure-Python reference vs PyTorch max relative diff: `8.55e-7` (max abs diff `0.00214 ms`)
