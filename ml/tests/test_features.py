from __future__ import annotations

import math
from typing import Any

import numpy as np
import pytest

from bufferless_ml.features import (
    FEATURE_NAMES,
    FEATURE_SCHEMA_VERSION,
    FEATURE_TRANSFORMS,
    Normalizer,
    extract_features,
    split_by_trace_stratified,
)


def _sample_row(**overrides: Any) -> dict[str, Any]:
    row: dict[str, Any] = {
        "session_id": "clip/480p/steady-fast:1.0.0:seed-1",
        "trace_key": "steady-fast:1.0.0:seed-1",
        "script_name": "steady-fast",
        "requested_bytes": 250_000,
        "received_bytes": 250_000,
        "status": "completed",
        "duration_ms": 400.0,
        "elapsed_ms": 400.0,
        "request_end_ms": 1400.0,
        "http_status": 200,
        "history_count": 3,
        "recent_bytes": [100_000, 200_000, 300_000],
        "recent_durations_ms": [150.0, 250.0, 350.0],
        "recent_throughput_kbps": 6000.0,
        "last_throughput_kbps": 6857.14,
        "recent_throughput_std_kbps": 420.5,
        "last_completed_age_ms": 12.5,
        "recent_failure_count": 1,
    }
    row.update(overrides)
    return row


def test_feature_schema_metadata_matches() -> None:
    assert FEATURE_SCHEMA_VERSION == 1
    assert len(FEATURE_TRANSFORMS) == len(FEATURE_NAMES)
    assert [t["name"] for t in FEATURE_TRANSFORMS] == list(FEATURE_NAMES)


def test_extract_features_ignores_post_request_fields() -> None:
    base = _sample_row()
    mutated = _sample_row(
        duration_ms=999_999.0,
        elapsed_ms=999_999.0,
        received_bytes=0,
        status="failed",
        http_status=503,
        request_end_ms=999_999.0,
    )
    assert extract_features(base) == extract_features(mutated)


def test_extract_features_lag_alignment_and_cold_start() -> None:
    row = _sample_row()
    vec = extract_features(row)
    assert len(vec) == len(FEATURE_NAMES)
    idx = {name: i for i, name in enumerate(FEATURE_NAMES)}
    # Newest sample (300_000 bytes, 350.0 ms) goes to lag_1.
    assert math.isclose(vec[idx["recent_bytes_lag_1_log"]], math.log1p(300_000))
    assert math.isclose(vec[idx["recent_bytes_lag_3_log"]], math.log1p(100_000))
    assert vec[idx["recent_bytes_lag_4_log"]] == 0.0
    assert vec[idx["recent_bytes_lag_5_log"]] == 0.0
    assert math.isclose(vec[idx["recent_duration_ms_lag_1_log"]], math.log1p(350.0))
    assert math.isclose(vec[idx["recent_window_fill"]], 3.0 / 5.0)
    assert vec[idx["has_history"]] == 1.0
    assert vec[idx["has_naive_duration"]] == 1.0
    assert math.isclose(
        vec[idx["naive_duration_ms_log"]],
        math.log1p(250_000 * 8.0 / 6000.0),
    )

    cold = _sample_row(
        history_count=0,
        recent_bytes=[],
        recent_durations_ms=[],
        recent_throughput_kbps=None,
        last_throughput_kbps=None,
        recent_throughput_std_kbps=None,
        last_completed_age_ms=None,
        recent_failure_count=0,
    )
    cold_vec = extract_features(cold)
    assert cold_vec[idx["has_history"]] == 0.0
    assert cold_vec[idx["has_throughput_std"]] == 0.0
    assert cold_vec[idx["has_last_completed_age"]] == 0.0
    assert cold_vec[idx["has_naive_duration"]] == 0.0
    assert cold_vec[idx["naive_duration_ms_log"]] == 0.0
    assert cold_vec[idx["recent_window_fill"]] == 0.0


def test_extract_features_validation() -> None:
    with pytest.raises(ValueError, match="requested_bytes"):
        extract_features(_sample_row(requested_bytes=0))
    with pytest.raises(ValueError, match="same length"):
        extract_features(_sample_row(recent_bytes=[100], recent_durations_ms=[]))


def test_normalizer_handles_constant_feature() -> None:
    n_features = len(FEATURE_NAMES)
    matrix = np.zeros((4, n_features), dtype=np.float32)
    matrix[:, 0] = [1.0, 2.0, 3.0, 4.0]
    matrix[:, 1] = 5.0  # constant column
    norm = Normalizer.fit(matrix, std_floor=1e-6)
    assert norm.std[1] == 1.0
    transformed = norm.transform_batch(matrix)
    assert np.all(np.isfinite(transformed))
    assert np.allclose(transformed[:, 1], 0.0)


def test_stratified_trace_split_has_no_overlap() -> None:
    rows: list[dict[str, Any]] = []
    for script in ("steady-fast", "outage", "recovery"):
        for seed in range(1, 7):
            trace_key = f"{script}:1.0.0:seed-{seed}"
            for tier in ("360p", "720p"):
                rows.append(
                    {
                        "script_name": script,
                        "trace_key": trace_key,
                        "session_id": f"clip/{tier}/{trace_key}",
                    }
                )
    splits = split_by_trace_stratified(rows, train=4 / 6, calibration=1 / 6, seed=42)
    train_traces = {r["trace_key"] for r in splits["train"]}
    cal_traces = {r["trace_key"] for r in splits["calibration"]}
    test_traces = {r["trace_key"] for r in splits["test"]}

    assert len(train_traces) == 12
    assert len(cal_traces) == 3
    assert len(test_traces) == 3
    assert not (train_traces & cal_traces)
    assert not (train_traces & test_traces)
    assert not (cal_traces & test_traces)

    for split_name in ("train", "calibration", "test"):
        scripts_present = {r["script_name"] for r in splits[split_name]}
        assert scripts_present == {"steady-fast", "outage", "recovery"}
