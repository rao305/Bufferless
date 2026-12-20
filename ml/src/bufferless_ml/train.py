"""Seeded training, calibration, evaluation, and versioned export pipeline."""

from __future__ import annotations

import argparse
import hashlib
import json
import math
import random
import sys
from collections import defaultdict
from collections.abc import Mapping, Sequence
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import numpy as np
import torch
from numpy.typing import NDArray
from torch.utils.data import DataLoader, TensorDataset

from bufferless_ml.dataset import (
    DatasetError,
    load_dataset,
    regression_rows,
    validate_dataset,
)
from bufferless_ml.export import (
    build_parity_vectors,
    build_weights_payload,
    export_onnx,
    select_parity_rows,
    write_json,
)
from bufferless_ml.features import (
    FEATURE_NAMES,
    FEATURE_SCHEMA_VERSION,
    Normalizer,
    extract_feature_matrix,
    split_by_trace_stratified,
)
from bufferless_ml.model import (
    VOLATILITY_CALIBRATION_TYPE,
    DownloadTimeMLP,
    quantile_loss_log_ms,
    volatility_sigma,
)


def seed_everything(seed: int) -> None:
    random.seed(seed)
    np.random.seed(seed)
    torch.manual_seed(seed)
    torch.use_deterministic_algorithms(True)


def config_sha256(config: Mapping[str, Any]) -> str:
    canonical = json.dumps(config, sort_keys=True, separators=(",", ":")).encode()
    return hashlib.sha256(canonical).hexdigest()


def _pinball_np(
    preds: NDArray[np.float64], targets: NDArray[np.float64], quantile: float
) -> float:
    diff = targets - preds
    loss = np.maximum(quantile * diff, (quantile - 1.0) * diff)
    return float(np.mean(loss))


def compute_metrics(
    p50_ms: NDArray[np.float64],
    p90_ms: NDArray[np.float64],
    actual_ms: NDArray[np.float64],
) -> dict[str, Any]:
    """Computes regression accuracy, quantile loss, and empirical coverage."""
    if len(actual_ms) == 0:
        return {"count": 0}
    abs_err = np.abs(actual_ms - p50_ms)
    sq_err = (actual_ms - p50_ms) ** 2
    log_actual = np.log(np.maximum(actual_ms, 1e-3))
    log_p50 = np.log(np.maximum(p50_ms, 1e-3))
    log_p90 = np.log(np.maximum(p90_ms, 1e-3))
    violations = int(np.sum(p90_ms + 1e-6 < p50_ms))
    return {
        "count": int(len(actual_ms)),
        "p50_mae_ms": float(np.mean(abs_err)),
        "p50_medae_ms": float(np.median(abs_err)),
        "p50_rmse_ms": float(np.sqrt(np.mean(sq_err))),
        "p50_pinball_ms": _pinball_np(p50_ms, actual_ms, 0.5),
        "p90_pinball_ms": _pinball_np(p90_ms, actual_ms, 0.9),
        "p50_pinball_log_ms": _pinball_np(log_p50, log_actual, 0.5),
        "p90_pinball_log_ms": _pinball_np(log_p90, log_actual, 0.9),
        "p50_coverage": float(np.mean(actual_ms <= p50_ms)),
        "p90_coverage": float(np.mean(actual_ms <= p90_ms)),
        "mean_p90_to_p50_ratio": float(np.mean(p90_ms / np.maximum(p50_ms, 1e-6))),
        "non_crossing_violations": violations,
    }


def _policy_b_prediction(
    row: Mapping[str, Any], *, min_samples: int = 2
) -> float | None:
    """Python mirror of player/src/policy/estimator.ts RecentThroughputEstimator."""
    recent_bytes = row["recent_bytes"]
    recent_durations = row["recent_durations_ms"]
    pairs = [
        (float(b), float(d))
        for b, d in zip(recent_bytes, recent_durations, strict=True)
        if float(b) > 0.0 and float(d) > 0.0
    ][-5:]
    if len(pairs) < min_samples:
        return None
    total_bytes = sum(b for b, _ in pairs)
    total_ms = sum(d for _, d in pairs)
    if total_bytes <= 0.0 or total_ms <= 0.0:
        return None
    bytes_per_ms = total_bytes / total_ms
    pred = float(row["requested_bytes"]) / bytes_per_ms
    return pred if math.isfinite(pred) else None


def _harmonic_throughput_prediction(row: Mapping[str, Any]) -> float | None:
    """Baseline using the dataset's recent_throughput_kbps harmonic mean."""
    tp = row["recent_throughput_kbps"]
    if tp is None or not math.isfinite(float(tp)) or float(tp) <= 0.0:
        return None
    pred = float(row["requested_bytes"]) * 8.0 / float(tp)
    return pred if math.isfinite(pred) else None


def compute_baseline_comparison(
    rows: Sequence[dict[str, Any]],
    mlp_p50: NDArray[np.float64],
    mlp_p90: NDArray[np.float64],
    actual_ms: NDArray[np.float64],
) -> dict[str, Any]:
    """Compares the MLP against Policy B and harmonic throughput baselines."""
    results: dict[str, Any] = {}
    for name, fn in (
        ("policy_b_recent_throughput_min2", _policy_b_prediction),
        ("harmonic_recent_throughput_min1", _harmonic_throughput_prediction),
    ):
        indices: list[int] = []
        preds: list[float] = []
        for idx, row in enumerate(rows):
            pred = fn(row)
            if pred is not None:
                indices.append(idx)
                preds.append(pred)
        if not indices:
            results[name] = {"evaluated_rows": 0, "total_rows": len(rows)}
            continue
        idx_arr = np.asarray(indices, dtype=np.int64)
        base_pred = np.asarray(preds, dtype=np.float64)
        sub_actual = actual_ms[idx_arr]
        base_metrics = compute_metrics(base_pred, base_pred, sub_actual)
        mlp_sub_metrics = compute_metrics(
            mlp_p50[idx_arr], mlp_p90[idx_arr], sub_actual
        )
        results[name] = {
            "evaluated_rows": len(indices),
            "total_rows": len(rows),
            "coverage_of_rows": len(indices) / len(rows),
            "baseline": base_metrics,
            "mlp_on_same_rows": mlp_sub_metrics,
        }
    return results


def _predict_numpy(
    model: DownloadTimeMLP,
    x_norm: NDArray[np.float32],
    *,
    apply_calibration: bool = True,
) -> tuple[NDArray[np.float64], NDArray[np.float64]]:
    model.eval()
    with torch.no_grad():
        log_preds = model.forward_log_ms(
            torch.from_numpy(x_norm), apply_calibration=apply_calibration
        )
        ms_preds = torch.exp(log_preds).cpu().numpy().astype(np.float64)
    return ms_preds[:, 0], ms_preds[:, 1]


def compute_script_weights(
    rows: Sequence[Mapping[str, Any]], mode: str = "none"
) -> NDArray[np.float32]:
    """Computes normalized per-row sample weights by script_name."""
    n = len(rows)
    if n == 0 or mode == "none":
        return np.ones(n, dtype=np.float32)
    counts: dict[str, int] = defaultdict(int)
    for row in rows:
        counts[str(row["script_name"])] += 1
    if mode == "inverse_script":
        raw = np.asarray(
            [1.0 / float(counts[str(row["script_name"])]) for row in rows],
            dtype=np.float64,
        )
    elif mode == "sqrt_inverse_script":
        raw = np.asarray(
            [1.0 / math.sqrt(float(counts[str(row["script_name"])])) for row in rows],
            dtype=np.float64,
        )
    else:
        raise ValueError(f"unsupported sample_weighting mode: {mode!r}")
    normalized = raw * (float(n) / float(np.sum(raw)))
    return normalized.astype(np.float32)


def _weighted_quantile_higher(
    values: NDArray[np.float64], weights: NDArray[np.float64], level: float
) -> float:
    order = np.argsort(values, kind="mergesort")
    sorted_vals = values[order]
    sorted_weights = weights[order]
    total = float(np.sum(sorted_weights))
    if total <= 0.0:
        return float(np.quantile(values, level, method="higher"))
    cdf = np.cumsum(sorted_weights) / total
    idx = int(np.searchsorted(cdf, level, side="left"))
    return float(sorted_vals[min(idx, len(sorted_vals) - 1)])


def fit_conformal_calibration(
    raw_p50_ms: NDArray[np.float64],
    raw_p90_ms: NDArray[np.float64],
    actual_ms: NDArray[np.float64],
    *,
    target_p90_coverage: float = 0.9,
    adjust_p50: bool = False,
    sample_weights: NDArray[np.float64] | None = None,
) -> tuple[float, float]:
    """Computes split-conformal log-space offsets on the calibration set."""
    n = len(actual_ms)
    if n == 0:
        return 0.0, 0.0
    log_actual = np.log(np.maximum(actual_ms, 1e-3))
    log_p50 = np.log(np.maximum(raw_p50_ms, 1e-3))
    log_p90 = np.log(np.maximum(raw_p90_ms, 1e-3))

    p50_offset = 0.0
    if adjust_p50:
        p50_offset = float(np.median(log_actual - log_p50))

    residuals_p90 = log_actual - log_p90
    if sample_weights is not None:
        p90_offset = _weighted_quantile_higher(
            residuals_p90, sample_weights, min(1.0, max(0.0, target_p90_coverage))
        )
        return p50_offset, p90_offset

    # Finite-sample conformal quantile level: ceil((n + 1) * target) / n
    level = min(1.0, math.ceil((n + 1) * target_p90_coverage) / float(n))
    p90_offset = float(np.quantile(residuals_p90, level, method="higher"))
    return p50_offset, p90_offset


def fit_volatility_scaled_calibration(
    raw_features: NDArray[np.float32],
    raw_p50_ms: NDArray[np.float64],
    raw_p90_ms: NDArray[np.float64],
    actual_ms: NDArray[np.float64],
    params: Mapping[str, Any],
    *,
    target_p90_coverage: float,
    sample_weights: NDArray[np.float64] | None = None,
) -> tuple[dict[str, Any], NDArray[np.float64]]:
    """Fits normalized split-conformal calibration on the calibration split.

    Scores are (log(actual) - log(raw_p90)) / sigma(x); the fitted quantile q is
    applied at inference as p90 = raw_p90 * exp(q * sigma(x)).
    Returns the exported parameter block and the per-row sigma values.
    """
    log_p50 = np.log(np.maximum(raw_p50_ms, 1e-3))
    log_p90 = np.log(np.maximum(raw_p90_ms, 1e-3))
    log_actual = np.log(np.maximum(actual_ms, 1e-3))
    sigma = np.asarray(
        [
            volatility_sigma(row, float(a), float(b), params)
            for row, a, b in zip(raw_features, log_p50, log_p90, strict=True)
        ],
        dtype=np.float64,
    )
    scores = (log_actual - log_p90) / sigma
    level = min(1.0, max(0.0, target_p90_coverage))
    if sample_weights is not None:
        q = _weighted_quantile_higher(scores, sample_weights, level)
    else:
        n = len(scores)
        finite_level = min(1.0, math.ceil((n + 1) * level) / float(n))
        q = float(np.quantile(scores, finite_level, method="higher"))
    block = {
        "type": VOLATILITY_CALIBRATION_TYPE,
        "quantile": float(q),
        "spread_floor": float(params["spread_floor"]),
        "spread_weight": float(params["spread_weight"]),
        "volatility_weight": float(params["volatility_weight"]),
        "drop_weight": float(params["drop_weight"]),
        "min_sigma": float(params["min_sigma"]),
        "max_sigma": float(params["max_sigma"]),
    }
    return block, sigma


def apply_volatility_scaled_calibration(
    raw_features: NDArray[np.float32],
    p50_ms: NDArray[np.float64],
    p90_ms: NDArray[np.float64],
    block: Mapping[str, Any],
) -> NDArray[np.float64]:
    """Applies p90 = raw_p90 * exp(q * sigma(x)), enforcing p90 >= p50."""
    out = np.empty(len(p90_ms), dtype=np.float64)
    for i in range(len(p90_ms)):
        log_p50 = math.log(max(float(p50_ms[i]), 1e-3))
        log_p90 = math.log(max(float(p90_ms[i]), 1e-3))
        sigma = volatility_sigma(raw_features[i], log_p50, log_p90, block)
        scaled = float(p90_ms[i]) * math.exp(float(block["quantile"]) * sigma)
        out[i] = max(float(p50_ms[i]), scaled)
    return out


def train_and_evaluate(
    *,
    config: Mapping[str, Any],
    dataset_dir: Path,
    output_dir: Path,
    validate: bool = True,
) -> dict[str, Any]:
    """Runs the full training, calibration, evaluation, and export pipeline."""
    seed = int(config["seed"])
    seed_everything(seed)

    dataset = load_dataset(dataset_dir)
    if validate:
        errors = validate_dataset(dataset)
        if errors:
            raise DatasetError(
                f"dataset validation failed with {len(errors)} error(s): {errors[0]}"
            )

    media_type = str(config.get("media_type", "video"))
    split_cfg = config["split"]
    splits_all = split_by_trace_stratified(
        dataset.rows,
        train=float(split_cfg["train_fraction"]),
        calibration=float(split_cfg["calibration_fraction"]),
        seed=int(split_cfg["seed"]),
    )

    # Verify strict trace_key and session_id isolation across splits.
    split_traces = {
        name: sorted({str(r["trace_key"]) for r in rows})
        for name, rows in splits_all.items()
    }
    split_sessions = {
        name: {str(r["session_id"]) for r in rows} for name, rows in splits_all.items()
    }
    for a, b in (("train", "calibration"), ("train", "test"), ("calibration", "test")):
        if set(split_traces[a]) & set(split_traces[b]):
            raise AssertionError(f"trace_key overlap between {a} and {b}")
        if split_sessions[a] & split_sessions[b]:
            raise AssertionError(f"session_id overlap between {a} and {b}")

    splits_reg = {
        name: regression_rows(rows, media_type=media_type)
        for name, rows in splits_all.items()
    }
    if (
        not splits_reg["train"]
        or not splits_reg["calibration"]
        or not splits_reg["test"]
    ):
        raise ValueError("every split (train, calibration, test) must be non-empty")

    x_train_raw = extract_feature_matrix(splits_reg["train"])
    x_cal_raw = extract_feature_matrix(splits_reg["calibration"])
    x_test_raw = extract_feature_matrix(splits_reg["test"])

    y_train = np.asarray(
        [float(r["duration_ms"]) for r in splits_reg["train"]], dtype=np.float32
    )
    y_cal = np.asarray(
        [float(r["duration_ms"]) for r in splits_reg["calibration"]], dtype=np.float64
    )
    y_test = np.asarray(
        [float(r["duration_ms"]) for r in splits_reg["test"]], dtype=np.float64
    )

    train_cfg = config["training"]
    raw_clip_pct = train_cfg.get("clip_percentiles")
    clip_percentiles = (
        (float(raw_clip_pct[0]), float(raw_clip_pct[1]))
        if raw_clip_pct is not None
        else None
    )
    raw_z_clamp = train_cfg.get("z_clamp")
    z_clamp = float(raw_z_clamp) if raw_z_clamp is not None else None
    normalizer = Normalizer.fit(
        x_train_raw,
        std_floor=float(train_cfg.get("std_floor", 1e-6)),
        clip_percentiles=clip_percentiles,
        z_clamp=z_clamp,
    )
    x_train = normalizer.transform_batch(x_train_raw)
    x_cal = normalizer.transform_batch(x_cal_raw)
    x_test = normalizer.transform_batch(x_test_raw)

    model_cfg = config["model"]
    hidden_dims = tuple(int(d) for d in model_cfg["hidden_dims"])
    quantiles_list = [float(q) for q in model_cfg.get("quantiles", [0.5, 0.9])]
    quantiles = (quantiles_list[0], quantiles_list[1])

    model = DownloadTimeMLP(
        input_dim=len(FEATURE_NAMES),
        hidden_dims=hidden_dims,
        log_clamp_min=float(model_cfg.get("log_clamp_min", -10.0)),
        log_clamp_max=float(model_cfg.get("log_clamp_max", 12.0)),
    )
    optimizer = torch.optim.AdamW(
        model.parameters(),
        lr=float(train_cfg["learning_rate"]),
        weight_decay=float(train_cfg.get("weight_decay", 0.0)),
    )
    epochs = int(train_cfg["epochs"])
    scheduler = torch.optim.lr_scheduler.CosineAnnealingLR(optimizer, T_max=epochs)

    sample_weighting = str(train_cfg.get("sample_weighting", "none"))
    w_train = compute_script_weights(splits_reg["train"], mode=sample_weighting)
    use_weights = sample_weighting != "none"

    generator = torch.Generator()
    generator.manual_seed(seed)
    loader = DataLoader(
        TensorDataset(
            torch.from_numpy(x_train),
            torch.from_numpy(y_train),
            torch.from_numpy(w_train),
        ),
        batch_size=int(train_cfg["batch_size"]),
        shuffle=True,
        generator=generator,
    )

    grad_clip = float(train_cfg.get("grad_clip_norm", 1.0))
    final_train_loss = 0.0
    model.train()
    for _epoch in range(epochs):
        epoch_loss = 0.0
        batch_count = 0
        for bx, by, bw in loader:
            optimizer.zero_grad()
            log_preds = model.forward_log_ms(bx, apply_calibration=False)
            loss = quantile_loss_log_ms(
                log_preds,
                by,
                quantiles=quantiles,
                sample_weights=bw if use_weights else None,
            )
            loss.backward()
            if grad_clip > 0.0:
                torch.nn.utils.clip_grad_norm_(model.parameters(), grad_clip)
            optimizer.step()
            epoch_loss += float(loss.item())
            batch_count += 1
        scheduler.step()
        final_train_loss = epoch_loss / max(1, batch_count)

    # Evaluate raw predictions on calibration and test splits.
    cal_raw_p50, cal_raw_p90 = _predict_numpy(model, x_cal, apply_calibration=False)
    test_raw_p50, test_raw_p90 = _predict_numpy(model, x_test, apply_calibration=False)
    cal_raw_metrics = compute_metrics(cal_raw_p50, cal_raw_p90, y_cal)
    test_raw_metrics = compute_metrics(test_raw_p50, test_raw_p90, y_test)

    # Fit split-conformal calibration strictly on the untouched calibration set.
    cal_cfg = config.get("calibration", {})
    cal_weighting = str(cal_cfg.get("weighting", "none"))
    cal_weights = (
        compute_script_weights(splits_reg["calibration"], mode=cal_weighting).astype(
            np.float64
        )
        if cal_weighting != "none"
        else None
    )
    p50_offset, p90_offset = 0.0, 0.0
    vol_enabled = isinstance(cal_cfg.get("volatility_scaled"), Mapping) and bool(
        cal_cfg["volatility_scaled"].get("enabled", True)
    )
    if bool(cal_cfg.get("enabled", True)) and not vol_enabled:
        p50_offset, p90_offset = fit_conformal_calibration(
            cal_raw_p50,
            cal_raw_p90,
            y_cal,
            target_p90_coverage=float(cal_cfg.get("target_p90_coverage", 0.9)),
            adjust_p50=bool(cal_cfg.get("adjust_p50", False)),
            sample_weights=cal_weights,
        )
    model.set_calibration_log_offset(p50_offset, p90_offset)

    # Evaluate calibrated predictions on train, calibration, and test splits.
    train_p50, train_p90 = _predict_numpy(model, x_train, apply_calibration=True)
    cal_p50, cal_p90 = _predict_numpy(model, x_cal, apply_calibration=True)
    test_p50, test_p90 = _predict_numpy(model, x_test, apply_calibration=True)

    # Optional volatility-scaled split-conformal calibration on top of the
    # constant log offset, fitted strictly on the calibration split.
    volatility_block: dict[str, Any] | None = None
    vol_cfg = cal_cfg.get("volatility_scaled")
    if isinstance(vol_cfg, Mapping) and bool(vol_cfg.get("enabled", True)):
        volatility_block, _ = fit_volatility_scaled_calibration(
            x_cal_raw,
            cal_p50,
            cal_p90,
            y_cal,
            vol_cfg,
            target_p90_coverage=float(
                vol_cfg.get(
                    "target_p90_coverage", cal_cfg.get("target_p90_coverage", 0.9)
                )
            ),
            sample_weights=cal_weights,
        )
        train_p90 = apply_volatility_scaled_calibration(
            x_train_raw, train_p50, train_p90, volatility_block
        )
        cal_p90 = apply_volatility_scaled_calibration(
            x_cal_raw, cal_p50, cal_p90, volatility_block
        )
        test_p90 = apply_volatility_scaled_calibration(
            x_test_raw, test_p50, test_p90, volatility_block
        )

    train_metrics = compute_metrics(train_p50, train_p90, y_train.astype(np.float64))
    cal_metrics = compute_metrics(cal_p50, cal_p90, y_cal)
    test_metrics = compute_metrics(test_p50, test_p90, y_test)

    # Per-script test breakdown.
    by_script_indices: dict[str, list[int]] = defaultdict(list)
    for idx, row in enumerate(splits_reg["test"]):
        by_script_indices[str(row["script_name"])].append(idx)
    test_by_script: dict[str, Any] = {}
    for script in sorted(by_script_indices):
        idxs = np.asarray(by_script_indices[script], dtype=np.int64)
        test_by_script[script] = compute_metrics(
            test_p50[idxs], test_p90[idxs], y_test[idxs]
        )

    baseline_comparison = compute_baseline_comparison(
        splits_reg["test"], test_p50, test_p90, y_test
    )

    model_version = str(config["model_version"])
    cfg_hash = config_sha256(config)
    created_at = datetime.now(UTC).isoformat()

    training_metadata = {
        "dataset_version": dataset.manifest.get("dataset_version"),
        "dataset_row_count": len(dataset.rows),
        "media_type": media_type,
        "seed": seed,
        "config_sha256": cfg_hash,
        "split_strategy": str(split_cfg["strategy"]),
        "split_trace_keys": split_traces,
        "split_regression_rows": {name: len(rows) for name, rows in splits_reg.items()},
        "created_at": created_at,
    }

    output_dir.mkdir(parents=True, exist_ok=True)
    weights_payload = build_weights_payload(
        model=model,
        volatility_calibration=volatility_block,
        normalizer=normalizer,
        model_version=model_version,
        training_metadata=training_metadata,
    )
    write_json(output_dir / "weights.json", weights_payload)

    export_cfg = config.get("export", {})
    onnx_parity = export_onnx(
        model,
        output_dir / "model.onnx",
        sample_inputs=x_test[: min(64, len(x_test))],
        opset_version=int(export_cfg.get("onnx_opset", 17)),
    )

    parity_rows = select_parity_rows(
        splits_reg["test"], count=int(export_cfg.get("parity_vector_count", 32))
    )
    parity_payload, py_parity = build_parity_vectors(
        rows=parity_rows,
        model=model,
        normalizer=normalizer,
        weights_payload=weights_payload,
        model_version=model_version,
    )
    write_json(output_dir / "parity_vectors.json", parity_payload)

    report: dict[str, Any] = {
        "model_version": model_version,
        "feature_schema_version": FEATURE_SCHEMA_VERSION,
        "num_features": len(FEATURE_NAMES),
        "hidden_dims": list(hidden_dims),
        "parameter_count": int(sum(p.numel() for p in model.parameters())),
        "seed": seed,
        "config_sha256": cfg_hash,
        "dataset_version": dataset.manifest.get("dataset_version"),
        "created_at": created_at,
        "splits": {
            name: {
                "trace_count": len(split_traces[name]),
                "session_count": len(split_sessions[name]),
                "all_rows": len(splits_all[name]),
                "regression_rows": len(splits_reg[name]),
                "trace_keys": split_traces[name],
            }
            for name in ("train", "calibration", "test")
        },
        "training": {
            "epochs": epochs,
            "final_train_loss_log_ms": final_train_loss,
        },
        "calibration": {
            "enabled": bool(cal_cfg.get("enabled", True)),
            "target_p90_coverage": float(cal_cfg.get("target_p90_coverage", 0.9)),
            "log_offset_p50": p50_offset,
            "log_offset_p90": p90_offset,
            "scale_factor_p50": math.exp(p50_offset),
            "scale_factor_p90": math.exp(p90_offset),
            "calibration_raw": cal_raw_metrics,
            "calibration_calibrated": cal_metrics,
        },
        "metrics": {
            "train": train_metrics,
            "calibration_raw": cal_raw_metrics,
            "calibration": cal_metrics,
            "test_raw": test_raw_metrics,
            "test": test_metrics,
            "test_by_script": test_by_script,
        },
        "baseline_comparison_test": baseline_comparison,
        "verification": {
            "onnx_vs_pytorch": onnx_parity,
            "python_ref_vs_pytorch": py_parity,
        },
    }
    write_json(output_dir / "eval_report.json", report)
    return report


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        prog="python -m bufferless_ml.train",
        description=(
            "Train the download-time quantile MLP and export versioned artifacts."
        ),
    )
    parser.add_argument("--config", required=True, help="path to JSON training config")
    parser.add_argument(
        "--dataset", required=True, help="path to lab dataset directory"
    )
    parser.add_argument(
        "--output-dir", required=True, help="directory for exported model"
    )
    parser.add_argument(
        "--skip-validate",
        action="store_true",
        help="skip full dataset validation before training",
    )
    args = parser.parse_args(argv)

    config_path = Path(args.config)
    config = json.loads(config_path.read_text(encoding="utf-8"))
    report = train_and_evaluate(
        config=config,
        dataset_dir=Path(args.dataset),
        output_dir=Path(args.output_dir),
        validate=not args.skip_validate,
    )
    print(json.dumps(report["metrics"]["test"], indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main())
