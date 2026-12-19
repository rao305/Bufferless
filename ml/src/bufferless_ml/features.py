"""Decision-time feature extraction, normalization, and leakage-free splitting.

All features are derived strictly from fields available before a segment request
is dispatched. Post-request outcome fields (duration_ms, elapsed_ms,
received_bytes, status, http_status, request_end_ms) are never read here.
"""

from __future__ import annotations

import math
from collections import defaultdict
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from typing import Any

import numpy as np
from numpy.typing import NDArray

from bufferless_ml.dataset import SPLITS, split_by_trace, split_groups

FEATURE_SCHEMA_VERSION = 1
HISTORY_WINDOW = 5

# Ordered feature names for schema v1. Lag features are aligned newest-first
# (lag_1 is the most recent completed video download, lag_5 is the fifth most
# recent) so the latest observation always occupies the same input slot.
FEATURE_NAMES: tuple[str, ...] = (
    "log_requested_bytes",
    "recent_bytes_lag_1_log",
    "recent_bytes_lag_2_log",
    "recent_bytes_lag_3_log",
    "recent_bytes_lag_4_log",
    "recent_bytes_lag_5_log",
    "recent_duration_ms_lag_1_log",
    "recent_duration_ms_lag_2_log",
    "recent_duration_ms_lag_3_log",
    "recent_duration_ms_lag_4_log",
    "recent_duration_ms_lag_5_log",
    "recent_throughput_kbps_log",
    "last_throughput_kbps_log",
    "recent_throughput_std_kbps_log",
    "has_throughput_std",
    "history_count_log",
    "has_history",
    "recent_window_fill",
    "last_completed_age_ms_log",
    "has_last_completed_age",
    "recent_failure_count",
    "naive_duration_ms_log",
    "has_naive_duration",
)

FEATURE_TRANSFORMS: tuple[dict[str, str], ...] = (
    {
        "name": "log_requested_bytes",
        "source": "requested_bytes",
        "transform": "log1p(max(0, x))",
        "missing": "required (> 0)",
    },
    *(
        {
            "name": f"recent_bytes_lag_{lag}_log",
            "source": f"recent_bytes[-{lag}]",
            "transform": "log1p(max(0, x))",
            "missing": "0.0 when fewer than lag samples",
        }
        for lag in range(1, HISTORY_WINDOW + 1)
    ),
    *(
        {
            "name": f"recent_duration_ms_lag_{lag}_log",
            "source": f"recent_durations_ms[-{lag}]",
            "transform": "log1p(max(0, x))",
            "missing": "0.0 when fewer than lag samples",
        }
        for lag in range(1, HISTORY_WINDOW + 1)
    ),
    {
        "name": "recent_throughput_kbps_log",
        "source": "recent_throughput_kbps",
        "transform": "log1p(max(0, x))",
        "missing": "0.0 when null",
    },
    {
        "name": "last_throughput_kbps_log",
        "source": "last_throughput_kbps",
        "transform": "log1p(max(0, x))",
        "missing": "0.0 when null",
    },
    {
        "name": "recent_throughput_std_kbps_log",
        "source": "recent_throughput_std_kbps",
        "transform": "log1p(max(0, x))",
        "missing": "0.0 when null",
    },
    {
        "name": "has_throughput_std",
        "source": "recent_throughput_std_kbps",
        "transform": "1.0 if not null else 0.0",
        "missing": "0.0",
    },
    {
        "name": "history_count_log",
        "source": "history_count",
        "transform": "log1p(max(0, x))",
        "missing": "required (>= 0)",
    },
    {
        "name": "has_history",
        "source": "history_count",
        "transform": "1.0 if x > 0 else 0.0",
        "missing": "0.0",
    },
    {
        "name": "recent_window_fill",
        "source": "recent_bytes",
        "transform": "min(len(recent_bytes), 5) / 5.0",
        "missing": "0.0",
    },
    {
        "name": "last_completed_age_ms_log",
        "source": "last_completed_age_ms",
        "transform": "log1p(max(0, x))",
        "missing": "0.0 when null",
    },
    {
        "name": "has_last_completed_age",
        "source": "last_completed_age_ms",
        "transform": "1.0 if not null else 0.0",
        "missing": "0.0",
    },
    {
        "name": "recent_failure_count",
        "source": "recent_failure_count",
        "transform": "float(max(0, x))",
        "missing": "required (>= 0)",
    },
    {
        "name": "naive_duration_ms_log",
        "source": "requested_bytes, recent_throughput_kbps",
        "transform": "log1p(requested_bytes * 8.0 / recent_throughput_kbps)",
        "missing": "0.0 when recent_throughput_kbps is null or <= 0",
    },
    {
        "name": "has_naive_duration",
        "source": "recent_throughput_kbps",
        "transform": "1.0 if recent_throughput_kbps > 0 else 0.0",
        "missing": "0.0",
    },
)

DECISION_TIME_INPUT_FIELDS: tuple[str, ...] = (
    "requested_bytes",
    "recent_bytes",
    "recent_durations_ms",
    "recent_throughput_kbps",
    "last_throughput_kbps",
    "recent_throughput_std_kbps",
    "history_count",
    "last_completed_age_ms",
    "recent_failure_count",
)


def _log1p_nonneg(value: float | int | None) -> float:
    if value is None:
        return 0.0
    numeric = float(value)
    if not math.isfinite(numeric) or numeric <= 0.0:
        return 0.0
    return math.log1p(numeric)


def decision_time_inputs(row: Mapping[str, Any]) -> dict[str, Any]:
    """Extracts only the decision-time fields from a dataset row."""
    return {
        "requested_bytes": int(row["requested_bytes"]),
        "recent_bytes": [int(v) for v in row["recent_bytes"][-HISTORY_WINDOW:]],
        "recent_durations_ms": [
            float(v) for v in row["recent_durations_ms"][-HISTORY_WINDOW:]
        ],
        "recent_throughput_kbps": (
            None
            if row["recent_throughput_kbps"] is None
            else float(row["recent_throughput_kbps"])
        ),
        "last_throughput_kbps": (
            None
            if row["last_throughput_kbps"] is None
            else float(row["last_throughput_kbps"])
        ),
        "recent_throughput_std_kbps": (
            None
            if row["recent_throughput_std_kbps"] is None
            else float(row["recent_throughput_std_kbps"])
        ),
        "history_count": int(row["history_count"]),
        "last_completed_age_ms": (
            None
            if row["last_completed_age_ms"] is None
            else float(row["last_completed_age_ms"])
        ),
        "recent_failure_count": int(row["recent_failure_count"]),
    }


def extract_features(row: Mapping[str, Any]) -> list[float]:
    """Extracts the ordered schema-v1 feature vector from decision-time fields."""
    requested_bytes = float(row["requested_bytes"])
    if not math.isfinite(requested_bytes) or requested_bytes <= 0.0:
        raise ValueError(f"requested_bytes must be positive, got {requested_bytes!r}")

    recent_bytes_raw = list(row["recent_bytes"])[-HISTORY_WINDOW:]
    recent_durations_raw = list(row["recent_durations_ms"])[-HISTORY_WINDOW:]
    if len(recent_bytes_raw) != len(recent_durations_raw):
        raise ValueError(
            "recent_bytes and recent_durations_ms must have the same length"
        )

    # Align newest-first so lag_1 is always the most recent completed download.
    bytes_lags = [0.0] * HISTORY_WINDOW
    duration_lags = [0.0] * HISTORY_WINDOW
    for idx, (b_val, d_val) in enumerate(
        zip(
            reversed(recent_bytes_raw),
            reversed(recent_durations_raw),
            strict=True,
        )
    ):
        bytes_lags[idx] = _log1p_nonneg(b_val)
        duration_lags[idx] = _log1p_nonneg(d_val)

    recent_tp = row["recent_throughput_kbps"]
    last_tp = row["last_throughput_kbps"]
    tp_std = row["recent_throughput_std_kbps"]
    history_count = int(row["history_count"])
    last_age = row["last_completed_age_ms"]
    failure_count = int(row["recent_failure_count"])

    has_naive = (
        recent_tp is not None
        and math.isfinite(float(recent_tp))
        and float(recent_tp) > 0.0
    )
    naive_duration_ms_log = (
        math.log1p(requested_bytes * 8.0 / float(recent_tp)) if has_naive else 0.0
    )

    vector = [
        math.log1p(requested_bytes),
        *bytes_lags,
        *duration_lags,
        _log1p_nonneg(recent_tp),
        _log1p_nonneg(last_tp),
        _log1p_nonneg(tp_std),
        1.0 if tp_std is not None else 0.0,
        _log1p_nonneg(history_count),
        1.0 if history_count > 0 else 0.0,
        len(recent_bytes_raw) / float(HISTORY_WINDOW),
        _log1p_nonneg(last_age),
        1.0 if last_age is not None else 0.0,
        float(max(0, failure_count)),
        naive_duration_ms_log,
        1.0 if has_naive else 0.0,
    ]
    if len(vector) != len(FEATURE_NAMES):
        raise AssertionError(
            f"feature length {len(vector)} != expected {len(FEATURE_NAMES)}"
        )
    return vector


def extract_feature_matrix(
    rows: Sequence[Mapping[str, Any]],
) -> NDArray[np.float32]:
    """Builds a float32 feature matrix of shape (N, num_features)."""
    if not rows:
        return np.zeros((0, len(FEATURE_NAMES)), dtype=np.float32)
    return np.asarray([extract_features(row) for row in rows], dtype=np.float32)


@dataclass(frozen=True)
class Normalizer:
    """Z-score feature normalizer fit strictly on the training split."""

    mean: tuple[float, ...]
    std: tuple[float, ...]
    std_floor: float = 1e-6

    @classmethod
    def fit(
        cls,
        features: NDArray[np.float32] | Sequence[Sequence[float]],
        *,
        std_floor: float = 1e-6,
    ) -> Normalizer:
        array = np.asarray(features, dtype=np.float64)
        if array.ndim != 2 or array.shape[0] == 0:
            raise ValueError("features must be a non-empty 2D array")
        if array.shape[1] != len(FEATURE_NAMES):
            raise ValueError(
                f"expected {len(FEATURE_NAMES)} features, got {array.shape[1]}"
            )
        mean = array.mean(axis=0)
        std = array.std(axis=0)
        std_safe = np.where(std < std_floor, 1.0, std)
        return cls(
            mean=tuple(float(np.float32(v)) for v in mean),
            std=tuple(float(np.float32(v)) for v in std_safe),
            std_floor=std_floor,
        )

    def transform_one(self, vector: Sequence[float]) -> list[float]:
        if len(vector) != len(self.mean):
            raise ValueError(f"expected {len(self.mean)} features, got {len(vector)}")
        return [
            (float(x) - m) / s
            for x, m, s in zip(vector, self.mean, self.std, strict=True)
        ]

    def transform_batch(
        self, features: NDArray[np.float32] | Sequence[Sequence[float]]
    ) -> NDArray[np.float32]:
        array = np.asarray(features, dtype=np.float32)
        if array.ndim != 2 or array.shape[1] != len(self.mean):
            raise ValueError(f"expected shape (N, {len(self.mean)}), got {array.shape}")
        mean = np.asarray(self.mean, dtype=np.float32)
        std = np.asarray(self.std, dtype=np.float32)
        result: NDArray[np.float32] = (array - mean) / std
        return result

    def to_dict(self) -> dict[str, Any]:
        return {
            "mean": list(self.mean),
            "std": list(self.std),
            "std_floor": self.std_floor,
        }

    @classmethod
    def from_dict(cls, data: Mapping[str, Any]) -> Normalizer:
        return cls(
            mean=tuple(float(v) for v in data["mean"]),
            std=tuple(float(v) for v in data["std"]),
            std_floor=float(data.get("std_floor", 1e-6)),
        )


def split_by_trace_stratified(
    rows: Sequence[dict[str, Any]],
    *,
    train: float = 4.0 / 6.0,
    calibration: float = 1.0 / 6.0,
    seed: int = 0,
) -> dict[str, list[dict[str, Any]]]:
    """Splits rows by trace_key while stratifying across script_name.

    Every row sharing a trace_key stays in the same split. Stratifying by
    script_name ensures each network script is represented in train,
    calibration, and test when a script has at least 3 traces.
    """
    traces_by_script: dict[str, set[str]] = defaultdict(set)
    for row in rows:
        traces_by_script[str(row["script_name"])].add(str(row["trace_key"]))

    if not traces_by_script or any(len(keys) < 3 for keys in traces_by_script.values()):
        return split_by_trace(rows, train=train, calibration=calibration, seed=seed)

    assignment: dict[str, str] = {}
    for script_name in sorted(traces_by_script):
        script_assignment = split_groups(
            traces_by_script[script_name],
            train=train,
            calibration=calibration,
            seed=seed,
        )
        assignment.update(script_assignment)

    result: dict[str, list[dict[str, Any]]] = {name: [] for name in SPLITS}
    for row in rows:
        result[assignment[str(row["trace_key"])]].append(row)
    return result
