# Training and export

Python package for download-time model training, evaluation, and export.

The current package only exposes its version so CI can lint, typecheck, and test a real import path. There is no trained model, dataset, or reported metric in this tree.

Training data for v1 is lab-collected downloads only. See [ADR 0007](../docs/decisions/0007-training-data.md).

## Lab download datasets

`bufferless_ml.dataset` loads the datasets written by the lab collector (see
[lab/README.md](../lab/README.md) for the collection command and the row
format).

```bash
python -m bufferless_ml.dataset /workspace/bufferless-data/lab-v1
```

The command validates the dataset and prints a summary with session, trace,
and row counts, status counts by script, tier, and clip, and the median and
90th percentile of completed video download times. It exits with a non-zero
status if validation fails.

Validation checks:

- required fields and their types, known `status`, `media_type`, and
  `sweep_tier` values;
- rows ordered by `session_id` and `seq`, with `seq` running from 1 in each
  session, and one `trace_key` per session;
- `trace_key` equal to `<script_name>:<script_version>:seed-<seed>`, and
  `encode_hash` matching the clip in the manifest;
- `duration_ms` set only when `status` is `completed` and
  `received_bytes == requested_bytes`, and null otherwise;
- history features recomputed from attempts in the same session that ended at
  or before the request started, which catches features that use the current
  or a later download;
- manifest counts matching the rows.

### Splits

`split_by_trace(rows, train=0.6, calibration=0.2, seed=0)` puts every row with
the same `trace_key` in one of `train`, `calibration`, or `test`.
`split_by_session` does the same by `session_id`. Both order groups by a hash
of the seed and the key, so the result does not depend on row order. Split by
trace when sessions from the same script and seed, such as different clips or
tiers, should not be spread across splits.

### Labels

`regression_rows(rows, media_type="video")` returns the completed downloads of
one media type, which are the regression targets. Rows with `status` other
than `completed` have `duration_ms` null; they are left out of the targets and
are never given a 0 ms label. `evaluation_rows(rows)` returns every row,
including failures, timeouts, and aborts, for playback evaluation.
