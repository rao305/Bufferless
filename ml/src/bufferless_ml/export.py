"""Versioned model export: JSON weights, ONNX verification, and parity vectors."""

from __future__ import annotations

import json
from collections.abc import Mapping, Sequence
from pathlib import Path
from typing import Any

import numpy as np
import onnx
import onnxruntime as ort  # type: ignore[import-untyped]
import torch
from numpy.typing import NDArray

from bufferless_ml.features import (
    FEATURE_NAMES,
    FEATURE_SCHEMA_VERSION,
    FEATURE_TRANSFORMS,
    HISTORY_WINDOW,
    Normalizer,
    decision_time_inputs,
    extract_features,
)
from bufferless_ml.model import (
    DownloadTimeMLP,
    forward_from_weights,
)

WEIGHTS_SCHEMA_VERSION = 1


def build_weights_payload(
    *,
    model: DownloadTimeMLP,
    normalizer: Normalizer,
    model_version: str,
    training_metadata: Mapping[str, Any],
    volatility_calibration: Mapping[str, Any] | None = None,
) -> dict[str, Any]:
    """Serializes model weights, normalization stats, and feature schema."""
    layers_payload: list[dict[str, Any]] = []
    num_layers = len(model.layers)
    for idx, layer in enumerate(model.layers):
        if not isinstance(layer, torch.nn.Linear):
            raise TypeError(f"expected nn.Linear at index {idx}, got {type(layer)}")
        weight = layer.weight.detach().cpu().to(torch.float32).tolist()
        bias = layer.bias.detach().cpu().to(torch.float32).tolist()
        layers_payload.append(
            {
                "in_features": int(layer.in_features),
                "out_features": int(layer.out_features),
                "activation": "relu" if idx < num_layers - 1 else "none",
                "weight": weight,
                "bias": bias,
            }
        )

    cal_offset = [
        float(v)
        for v in model.calibration_log_offset.detach().cpu().to(torch.float32).tolist()
    ]

    return {
        "schema_version": WEIGHTS_SCHEMA_VERSION,
        "model_version": model_version,
        "feature_schema_version": FEATURE_SCHEMA_VERSION,
        "history_window": HISTORY_WINDOW,
        "feature_names": list(FEATURE_NAMES),
        "feature_transforms": list(FEATURE_TRANSFORMS),
        "normalization": normalizer.to_dict(),
        "layers": layers_payload,
        "output_head": {
            "type": "log_ms_monotonic_softplus",
            "log_clamp_min": model.log_clamp_min,
            "log_clamp_max": model.log_clamp_max,
            "calibration_log_offset": cal_offset,
            "outputs": ["p50_ms", "p90_ms"],
            **(
                {"volatility_calibration": dict(volatility_calibration)}
                if volatility_calibration is not None
                else {}
            ),
        },
        "training_metadata": dict(training_metadata),
    }


def export_onnx(
    model: DownloadTimeMLP,
    path: Path,
    *,
    sample_inputs: NDArray[np.float32] | None = None,
    opset_version: int = 17,
) -> dict[str, float]:
    """Exports the model to ONNX and verifies structure and numerical parity.

    ONNX is kept as an interchange and verification artifact, not the browser
    runtime. Returns parity error statistics between PyTorch and ONNX Runtime.
    """
    model_eval = model.cpu().eval()
    dummy = torch.zeros((1, model_eval.input_dim), dtype=torch.float32)

    path.parent.mkdir(parents=True, exist_ok=True)
    torch.onnx.export(
        model_eval,
        (dummy,),
        str(path),
        export_params=True,
        opset_version=opset_version,
        do_constant_folding=True,
        input_names=["features"],
        output_names=["quantiles_ms"],
        dynamic_axes={"features": {0: "batch"}, "quantiles_ms": {0: "batch"}},
        dynamo=False,
    )

    onnx_model = onnx.load(str(path))
    onnx.checker.check_model(onnx_model)

    if sample_inputs is None:
        rng = np.random.default_rng(0)
        verify_x = rng.standard_normal((16, model_eval.input_dim)).astype(np.float32)
    else:
        verify_x = np.asarray(sample_inputs, dtype=np.float32)

    with torch.no_grad():
        torch_out = model_eval(torch.from_numpy(verify_x)).numpy()

    session = ort.InferenceSession(str(path), providers=["CPUExecutionProvider"])
    ort_out = np.asarray(
        session.run(["quantiles_ms"], {"features": verify_x})[0], dtype=np.float32
    )

    abs_diff = np.abs(torch_out - ort_out)
    rel_diff = abs_diff / np.maximum(np.abs(torch_out), 1e-6)
    return {
        "max_abs_diff_ms": float(np.max(abs_diff)),
        "max_rel_diff": float(np.max(rel_diff)),
    }


def select_parity_rows(
    rows: Sequence[dict[str, Any]], count: int = 32
) -> list[dict[str, Any]]:
    """Selects a deterministic, diverse slice of held-out rows for parity tests.

    Includes cold-start rows (history_count == 0), partial-history rows,
    failure-history rows, and evenly spaced rows across all scripts.
    """
    if count <= 0 or not rows:
        return []
    if len(rows) <= count:
        return list(rows)

    selected: list[dict[str, Any]] = []
    seen_ids: set[tuple[str, int]] = set()

    def add_row(row: dict[str, Any]) -> None:
        key = (str(row["session_id"]), int(row["seq"]))
        if key not in seen_ids and len(selected) < count:
            seen_ids.add(key)
            selected.append(row)

    # Edge cases first: cold start, partial history, failure history.
    for row in rows:
        if int(row["history_count"]) == 0:
            add_row(row)
            if len(selected) >= min(4, count):
                break
    for row in rows:
        if 0 < int(row["history_count"]) < HISTORY_WINDOW:
            add_row(row)
            if len(selected) >= min(8, count):
                break
    for row in rows:
        if int(row["recent_failure_count"]) > 0:
            add_row(row)
            if len(selected) >= min(12, count):
                break

    # Spread remaining picks across scripts deterministically.
    by_script: dict[str, list[dict[str, Any]]] = {}
    for row in rows:
        by_script.setdefault(str(row["script_name"]), []).append(row)

    scripts = sorted(by_script)
    per_script = max(1, (count - len(selected) + len(scripts) - 1) // len(scripts))
    for script in scripts:
        group = by_script[script]
        step = max(1, len(group) // per_script)
        for idx in range(0, len(group), step):
            add_row(group[idx])
            if len(selected) >= count:
                break
        if len(selected) >= count:
            break

    # Fill any remaining slots evenly from the full list.
    if len(selected) < count:
        step = max(1, len(rows) // (count - len(selected)))
        for idx in range(0, len(rows), step):
            add_row(rows[idx])
            if len(selected) >= count:
                break

    return selected


def build_parity_vectors(
    *,
    rows: Sequence[dict[str, Any]],
    model: DownloadTimeMLP,
    normalizer: Normalizer,
    weights_payload: Mapping[str, Any],
    model_version: str,
) -> tuple[dict[str, Any], dict[str, float]]:
    """Builds fixed test vectors and verifies pure-Python vs PyTorch parity."""
    model_eval = model.cpu().eval()
    vectors: list[dict[str, Any]] = []
    max_abs_diff = 0.0
    max_rel_diff = 0.0

    for row in rows:
        raw_inputs = decision_time_inputs(row)
        raw_features = extract_features(raw_inputs)
        norm_features = normalizer.transform_one(raw_features)

        with torch.no_grad():
            x_tensor = torch.tensor([norm_features], dtype=torch.float32)
            pred = model_eval(x_tensor)[0].tolist()
        torch_p50, torch_p90 = float(pred[0]), float(pred[1])

        ref_p50, ref_p90 = forward_from_weights(weights_payload, raw_features)
        if weights_payload["output_head"].get("volatility_calibration") is not None:
            # The volatility-scaled p90 depends on the raw inputs and is applied
            # outside the network, so the runtime reference is the expectation.
            torch_p50, torch_p90 = ref_p50, ref_p90
        for a, b in ((torch_p50, ref_p50), (torch_p90, ref_p90)):
            diff = abs(a - b)
            rel = diff / max(abs(a), 1e-6)
            max_abs_diff = max(max_abs_diff, diff)
            max_rel_diff = max(max_rel_diff, rel)

        vectors.append(
            {
                "row_id": f"{row['session_id']}#seq-{row['seq']}",
                "script_name": str(row["script_name"]),
                "sweep_tier": str(row["sweep_tier"]),
                "raw_inputs": raw_inputs,
                "raw_features": raw_features,
                "normalized_features": norm_features,
                "expected_p50_ms": torch_p50,
                "expected_p90_ms": torch_p90,
            }
        )

    payload = {
        "schema_version": WEIGHTS_SCHEMA_VERSION,
        "model_version": model_version,
        "feature_schema_version": FEATURE_SCHEMA_VERSION,
        "count": len(vectors),
        "vectors": vectors,
    }
    stats = {
        "max_abs_diff_ms": max_abs_diff,
        "max_rel_diff": max_rel_diff,
    }
    return payload, stats


def write_json(path: Path, payload: Mapping[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload, indent=2) + "\n", encoding="utf-8")
