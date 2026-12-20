from __future__ import annotations

import json
import math
from pathlib import Path
from typing import Any

import numpy as np
import onnx
import onnxruntime as ort  # type: ignore[import-untyped]
import pytest
import torch

from bufferless_ml.features import FEATURE_NAMES, FEATURE_SCHEMA_VERSION
from bufferless_ml.model import (
    DownloadTimeMLP,
    forward_from_weights,
    pinball_loss,
)
from bufferless_ml.train import (
    compute_script_weights,
    fit_conformal_calibration,
    train_and_evaluate,
)


def _make_synthetic_dataset(root: Path) -> None:
    root.mkdir(parents=True, exist_ok=True)
    rng = np.random.default_rng(123)
    rows: list[dict[str, Any]] = []
    scripts = ("outage", "steady-fast")
    completed_count = 0
    non_completed_count = 0

    for script in scripts:
        base_kbps = 6000.0 if script == "steady-fast" else 1500.0
        for seed in range(1, 7):
            trace_key = f"{script}:1.0.0:seed-{seed}"
            session_id = f"clip/480p/{trace_key}"
            history_bytes: list[int] = []
            history_durs: list[float] = []
            elapsed_clock = 0.0
            last_end: float | None = None
            recent_statuses: list[str] = []

            for seq in range(1, 13):
                req_bytes = int(rng.integers(150_000, 450_000))
                start_ms = elapsed_clock
                failed = script == "outage" and seq == 6
                if failed:
                    dur_ms = 200.0
                    status = "failed"
                    non_completed_count += 1
                else:
                    noise = float(rng.normal(1.0, 0.1))
                    kbps = max(200.0, base_kbps * noise)
                    dur_ms = req_bytes * 8.0 / kbps
                    status = "completed"
                    completed_count += 1

                recent_b = history_bytes[-5:]
                recent_d = history_durs[-5:]
                throughputs = [
                    b * 8.0 / d for b, d in zip(recent_b, recent_d, strict=True)
                ]
                recent_tp = (
                    len(throughputs) / sum(1.0 / v for v in throughputs)
                    if throughputs
                    else None
                )
                tp_std = float(np.std(throughputs)) if len(throughputs) >= 2 else None
                last_tp = throughputs[-1] if throughputs else None
                age_ms = None if last_end is None else start_ms - last_end
                fail_count = sum(1 for s in recent_statuses[-5:] if s != "completed")

                end_ms = start_ms + dur_ms
                rows.append(
                    {
                        "session_id": session_id,
                        "trace_key": trace_key,
                        "clip_id": "clip",
                        "encode_hash": "hash-1",
                        "script_name": script,
                        "script_version": "1.0.0",
                        "seed": seed,
                        "sweep_tier": "480p",
                        "seq": seq,
                        "run_elapsed_ms_at_start": start_ms,
                        "request_end_ms": end_ms,
                        "media_type": "video",
                        "representation_id": "480p",
                        "segment_index": seq,
                        "segment_duration_ms": 2000.0,
                        "tier_height": 480,
                        "tier_bitrate_bps": 1_500_000,
                        "requested_bytes": req_bytes,
                        "received_bytes": 0 if failed else req_bytes,
                        "http_status": 503 if failed else 200,
                        "status": status,
                        "duration_ms": None if failed else dur_ms,
                        "elapsed_ms": dur_ms,
                        "history_count": len(history_bytes),
                        "last_completed_age_ms": age_ms,
                        "recent_bytes": list(recent_b),
                        "recent_durations_ms": list(recent_d),
                        "recent_throughput_kbps": recent_tp,
                        "recent_throughput_std_kbps": tp_std,
                        "last_throughput_kbps": last_tp,
                        "recent_failure_count": fail_count,
                    }
                )
                recent_statuses.append(status)
                if not failed:
                    history_bytes.append(req_bytes)
                    history_durs.append(dur_ms)
                    last_end = end_ms
                elapsed_clock = end_ms + 5.0

    manifest = {
        "schema_version": 1,
        "dataset_version": "synthetic-test-v1",
        "created_at": "2026-12-18T00:00:00Z",
        "clips": [{"clip_id": "clip", "segments_json_sha256": "hash-1"}],
        "scripts": list(scripts),
        "history_window": 5,
        "session_count": 12,
        "row_count": len(rows),
        "completed_count": completed_count,
        "non_completed_count": non_completed_count,
        "label_handling_policy": "failed rows have null duration_ms",
    }
    (root / "manifest.json").write_text(json.dumps(manifest), encoding="utf-8")
    with (root / "downloads.jsonl").open("w", encoding="utf-8") as handle:
        for row in rows:
            handle.write(json.dumps(row) + "\n")


def test_pinball_loss_exact() -> None:
    pred = torch.tensor([1.0, 3.0])
    target = torch.tensor([2.0, 1.0])
    # diff = [1.0, -2.0]; q=0.9 -> [0.9, 0.2] -> mean 0.55
    loss = pinball_loss(pred, target, 0.9)
    assert math.isclose(float(loss.item()), 0.55, rel_tol=1e-6)


def test_mlp_non_crossing_and_positive() -> None:
    torch.manual_seed(7)
    model = DownloadTimeMLP(input_dim=len(FEATURE_NAMES), hidden_dims=(16, 8))
    model.set_calibration_log_offset(0.5, -2.0)
    x = torch.randn((128, len(FEATURE_NAMES))) * 10.0
    out = model(x)
    assert out.shape == (128, 2)
    assert bool(torch.all(out > 0.0))
    assert bool(torch.all(out[:, 1] >= out[:, 0] - 1e-6))


def test_end_to_end_synthetic_training_and_export(tmp_path: Path) -> None:
    dataset_dir = tmp_path / "dataset"
    _make_synthetic_dataset(dataset_dir)

    config: dict[str, Any] = {
        "config_version": 1,
        "model_version": "mlp-synthetic-test",
        "feature_schema_version": FEATURE_SCHEMA_VERSION,
        "seed": 11,
        "media_type": "video",
        "split": {
            "strategy": "trace_stratified_by_script",
            "train_fraction": 4 / 6,
            "calibration_fraction": 1 / 6,
            "seed": 11,
        },
        "model": {
            "hidden_dims": [16, 8],
            "activation": "relu",
            "quantiles": [0.5, 0.9],
        },
        "training": {
            "epochs": 15,
            "batch_size": 32,
            "learning_rate": 0.01,
            "weight_decay": 0.0001,
            "grad_clip_norm": 1.0,
            "std_floor": 1e-6,
        },
        "calibration": {
            "enabled": True,
            "target_p90_coverage": 0.9,
            "adjust_p50": False,
        },
        "export": {
            "parity_vector_count": 8,
            "onnx_opset": 17,
        },
    }

    out_a = tmp_path / "out_a"
    out_b = tmp_path / "out_b"
    report_a = train_and_evaluate(
        config=config, dataset_dir=dataset_dir, output_dir=out_a, validate=True
    )
    report_b = train_and_evaluate(
        config=config, dataset_dir=dataset_dir, output_dir=out_b, validate=True
    )

    # Seeded determinism.
    assert report_a["metrics"]["test"] == report_b["metrics"]["test"]
    assert report_a["metrics"]["test"]["non_crossing_violations"] == 0
    assert report_a["verification"]["onnx_vs_pytorch"]["max_rel_diff"] < 1e-5
    assert report_a["verification"]["python_ref_vs_pytorch"]["max_rel_diff"] < 1e-5

    # Non-completed rows excluded (144 total - 6 failed = 138 completed).
    total_reg = sum(
        report_a["splits"][name]["regression_rows"]
        for name in ("train", "calibration", "test")
    )
    assert total_reg == 138

    # Verify exported artifacts exist and match pure-Python forward pass.
    weights = json.loads((out_a / "weights.json").read_text(encoding="utf-8"))
    parity = json.loads((out_a / "parity_vectors.json").read_text(encoding="utf-8"))
    assert parity["count"] == 8
    for vec in parity["vectors"]:
        p50, p90 = forward_from_weights(weights, vec["raw_features"])
        assert math.isclose(p50, vec["expected_p50_ms"], rel_tol=1e-5, abs_tol=1e-4)
        assert math.isclose(p90, vec["expected_p90_ms"], rel_tol=1e-5, abs_tol=1e-4)
        assert p90 >= p50


def test_committed_mlp_v1_artifacts() -> None:
    model_dir = Path(__file__).resolve().parents[1] / "models" / "mlp-v1"
    weights = json.loads((model_dir / "weights.json").read_text(encoding="utf-8"))
    parity = json.loads((model_dir / "parity_vectors.json").read_text(encoding="utf-8"))
    report = json.loads((model_dir / "eval_report.json").read_text(encoding="utf-8"))

    assert weights["model_version"] == "mlp-v1"
    assert weights["feature_schema_version"] == FEATURE_SCHEMA_VERSION
    assert weights["feature_names"] == list(FEATURE_NAMES)
    assert report["metrics"]["test"]["non_crossing_violations"] == 0
    assert parity["count"] == 32

    onnx_path = model_dir / "model.onnx"
    onnx.checker.check_model(onnx.load(str(onnx_path)))
    session = ort.InferenceSession(str(onnx_path), providers=["CPUExecutionProvider"])

    for vec in parity["vectors"]:
        ref_p50, ref_p90 = forward_from_weights(weights, vec["raw_features"])
        assert math.isclose(ref_p50, vec["expected_p50_ms"], rel_tol=1e-5, abs_tol=1e-2)
        assert math.isclose(ref_p90, vec["expected_p90_ms"], rel_tol=1e-5, abs_tol=1e-2)
        assert ref_p90 >= ref_p50

        x = np.asarray([vec["normalized_features"]], dtype=np.float32)
        ort_out = np.asarray(
            session.run(["quantiles_ms"], {"features": x})[0], dtype=np.float64
        )[0]
        assert math.isclose(float(ort_out[0]), vec["expected_p50_ms"], rel_tol=1e-5)
        assert math.isclose(float(ort_out[1]), vec["expected_p90_ms"], rel_tol=1e-5)


def test_committed_mlp_v2_artifacts() -> None:
    model_dir = Path(__file__).resolve().parents[1] / "models" / "mlp-v2"
    weights = json.loads((model_dir / "weights.json").read_text(encoding="utf-8"))
    parity = json.loads((model_dir / "parity_vectors.json").read_text(encoding="utf-8"))
    report = json.loads((model_dir / "eval_report.json").read_text(encoding="utf-8"))

    assert weights["model_version"] == "mlp-v2"
    assert weights["feature_schema_version"] == FEATURE_SCHEMA_VERSION
    assert weights["feature_names"] == list(FEATURE_NAMES)
    assert len(weights["normalization"]["clip_min"]) == len(FEATURE_NAMES)
    assert len(weights["normalization"]["clip_max"]) == len(FEATURE_NAMES)
    assert weights["normalization"]["z_clamp"] == 5.0
    assert weights["output_head"]["log_clamp_max"] == 10.0
    assert report["metrics"]["test"]["non_crossing_violations"] == 0
    assert parity["count"] == 32

    onnx_path = model_dir / "model.onnx"
    onnx.checker.check_model(onnx.load(str(onnx_path)))
    session = ort.InferenceSession(str(onnx_path), providers=["CPUExecutionProvider"])

    for vec in parity["vectors"]:
        ref_p50, ref_p90 = forward_from_weights(weights, vec["raw_features"])
        assert math.isclose(ref_p50, vec["expected_p50_ms"], rel_tol=1e-5, abs_tol=1e-2)
        assert math.isclose(ref_p90, vec["expected_p90_ms"], rel_tol=1e-5, abs_tol=1e-2)
        assert ref_p90 >= ref_p50

        x = np.asarray([vec["normalized_features"]], dtype=np.float32)
        ort_out = np.asarray(
            session.run(["quantiles_ms"], {"features": x})[0], dtype=np.float64
        )[0]
        assert math.isclose(float(ort_out[0]), vec["expected_p50_ms"], rel_tol=1e-5)
        assert math.isclose(float(ort_out[1]), vec["expected_p90_ms"], rel_tol=1e-5)

    # Verify OOD steady-state inter-segment age does not explode predictions.
    from bufferless_ml.features import extract_features

    ood_feats = extract_features(
        {
            "requested_bytes": 680_000,
            "recent_bytes": [680_000] * 5,
            "recent_durations_ms": [280.0] * 5,
            "recent_throughput_kbps": 19_400.0,
            "last_throughput_kbps": 19_400.0,
            "recent_throughput_std_kbps": 200.0,
            "history_count": 15,
            "last_completed_age_ms": 2_000.0,
            "recent_failure_count": 0,
        }
    )
    p50, p90 = forward_from_weights(weights, ood_feats)
    assert p50 < 1000.0
    assert p90 < 1000.0
    assert p90 >= p50


def test_committed_mlp_v3_artifacts() -> None:
    model_dir = Path(__file__).resolve().parents[1] / "models" / "mlp-v3"
    weights = json.loads((model_dir / "weights.json").read_text(encoding="utf-8"))
    parity = json.loads((model_dir / "parity_vectors.json").read_text(encoding="utf-8"))
    report = json.loads((model_dir / "eval_report.json").read_text(encoding="utf-8"))

    assert weights["model_version"] == "mlp-v3"
    assert weights["feature_schema_version"] == FEATURE_SCHEMA_VERSION
    assert weights["feature_names"] == list(FEATURE_NAMES)
    assert len(weights["normalization"]["clip_min"]) == len(FEATURE_NAMES)
    assert len(weights["normalization"]["clip_max"]) == len(FEATURE_NAMES)
    assert weights["normalization"]["z_clamp"] == 5.0
    assert weights["output_head"]["log_clamp_max"] == 10.0
    assert report["metrics"]["test"]["non_crossing_violations"] == 0
    assert parity["count"] == 32

    onnx_path = model_dir / "model.onnx"
    onnx.checker.check_model(onnx.load(str(onnx_path)))
    session = ort.InferenceSession(str(onnx_path), providers=["CPUExecutionProvider"])

    for vec in parity["vectors"]:
        ref_p50, ref_p90 = forward_from_weights(weights, vec["raw_features"])
        assert math.isclose(ref_p50, vec["expected_p50_ms"], rel_tol=1e-5, abs_tol=1e-2)
        assert math.isclose(ref_p90, vec["expected_p90_ms"], rel_tol=1e-5, abs_tol=1e-2)
        assert ref_p90 >= ref_p50

        x = np.asarray([vec["normalized_features"]], dtype=np.float32)
        ort_out = np.asarray(
            session.run(["quantiles_ms"], {"features": x})[0], dtype=np.float64
        )[0]
        assert math.isclose(float(ort_out[0]), vec["expected_p50_ms"], rel_tol=1e-5)
        assert math.isclose(float(ort_out[1]), vec["expected_p90_ms"], rel_tol=1e-5)


def test_compute_script_weights_none_is_uniform() -> None:
    rows = [{"script_name": "steady-fast"}] * 3 + [{"script_name": "outage"}]
    weights = compute_script_weights(rows, "none")
    assert weights.dtype == np.float32
    np.testing.assert_array_equal(weights, np.ones(4, dtype=np.float32))
    assert compute_script_weights([], "inverse_script").shape == (0,)


def test_compute_script_weights_inverse_script_balances_scripts() -> None:
    # steady-fast has four rows, the two unstable scripts one each.
    rows = (
        [{"script_name": "steady-fast"}] * 4
        + [{"script_name": "volatile-cellular"}]
        + [{"script_name": "bursty-mobile"}]
    )
    weights = compute_script_weights(rows, "inverse_script").astype(np.float64)
    # Weights average to 1 over all rows.
    assert math.isclose(float(weights.sum()), float(len(rows)), rel_tol=1e-6)
    # Each script carries the same total weight.
    steady = float(weights[:4].sum())
    volatile = float(weights[4])
    bursty = float(weights[5])
    assert math.isclose(steady, volatile, rel_tol=1e-6)
    assert math.isclose(steady, bursty, rel_tol=1e-6)
    assert weights[4] > weights[0]


def test_compute_script_weights_sqrt_inverse_script_is_partial() -> None:
    rows = [{"script_name": "steady-fast"}] * 4 + [{"script_name": "outage"}]
    inverse = compute_script_weights(rows, "inverse_script")
    sqrt_inverse = compute_script_weights(rows, "sqrt_inverse_script")
    assert math.isclose(float(sqrt_inverse.sum()), float(len(rows)), rel_tol=1e-6)
    # Square-root weighting upweights the rare script less than full inverse weighting.
    assert sqrt_inverse[0] > inverse[0]
    assert sqrt_inverse[4] < inverse[4]
    assert sqrt_inverse[4] > sqrt_inverse[0]


def test_compute_script_weights_rejects_unknown_mode() -> None:
    with pytest.raises(ValueError, match="unsupported sample_weighting mode"):
        compute_script_weights([{"script_name": "outage"}], "bogus")


def test_pinball_loss_with_uniform_weights_matches_unweighted() -> None:
    pred = torch.tensor([1.0, 3.0, 2.5])
    target = torch.tensor([2.0, 1.0, 4.0])
    plain = pinball_loss(pred, target, 0.9)
    weighted = pinball_loss(pred, target, 0.9, sample_weights=torch.ones(3))
    assert math.isclose(float(plain.item()), float(weighted.item()), rel_tol=1e-6)

    # Upweighting the second row pulls the loss toward that row's loss (0.2).
    heavy = pinball_loss(
        pred, target, 0.9, sample_weights=torch.tensor([1.0, 8.0, 1.0])
    )
    assert float(heavy.item()) < float(plain.item())


def test_fit_conformal_calibration_with_weights() -> None:
    raw_p50 = np.asarray([100.0, 200.0, 300.0, 400.0])
    raw_p90 = np.asarray([150.0, 260.0, 330.0, 500.0])
    actual = np.asarray([120.0, 250.0, 600.0, 450.0])
    uniform = np.ones(4)
    _, unweighted = fit_conformal_calibration(raw_p50, raw_p90, actual)
    _, weighted_uniform = fit_conformal_calibration(
        raw_p50, raw_p90, actual, sample_weights=uniform
    )
    # With uniform weights the weighted quantile still returns an observed residual.
    residuals = np.log(actual) - np.log(raw_p90)
    assert any(
        math.isclose(weighted_uniform, float(r), rel_tol=1e-9) for r in residuals
    )

    # Heavily weighting the largest residual raises the p90 offset.
    order = np.argsort(residuals)
    skew = np.ones(4)
    skew[order[-1]] = 100.0
    _, weighted_skew = fit_conformal_calibration(
        raw_p50, raw_p90, actual, sample_weights=skew
    )
    assert weighted_skew >= unweighted
    assert math.isclose(weighted_skew, float(residuals[order[-1]]), rel_tol=1e-9)


def test_committed_mlp_v4_artifacts() -> None:
    model_dir = Path(__file__).resolve().parents[1] / "models" / "mlp-v4"
    weights = json.loads((model_dir / "weights.json").read_text(encoding="utf-8"))
    parity = json.loads((model_dir / "parity_vectors.json").read_text(encoding="utf-8"))
    report = json.loads((model_dir / "eval_report.json").read_text(encoding="utf-8"))

    assert weights["model_version"] == "mlp-v4"
    assert weights["feature_schema_version"] == FEATURE_SCHEMA_VERSION
    assert weights["feature_names"] == list(FEATURE_NAMES)
    assert len(weights["normalization"]["clip_min"]) == len(FEATURE_NAMES)
    assert len(weights["normalization"]["clip_max"]) == len(FEATURE_NAMES)
    assert weights["normalization"]["z_clamp"] == 5.0
    assert weights["output_head"]["log_clamp_max"] == 10.0
    assert report["metrics"]["test"]["non_crossing_violations"] == 0
    assert parity["count"] == 32

    onnx_path = model_dir / "model.onnx"
    onnx.checker.check_model(onnx.load(str(onnx_path)))
    session = ort.InferenceSession(str(onnx_path), providers=["CPUExecutionProvider"])

    for vec in parity["vectors"]:
        ref_p50, ref_p90 = forward_from_weights(weights, vec["raw_features"])
        assert math.isclose(ref_p50, vec["expected_p50_ms"], rel_tol=1e-5, abs_tol=1e-2)
        assert math.isclose(ref_p90, vec["expected_p90_ms"], rel_tol=1e-5, abs_tol=1e-2)
        assert ref_p90 >= ref_p50

        x = np.asarray([vec["normalized_features"]], dtype=np.float32)
        ort_out = np.asarray(
            session.run(["quantiles_ms"], {"features": x})[0], dtype=np.float64
        )[0]
        assert math.isclose(float(ort_out[0]), vec["expected_p50_ms"], rel_tol=1e-5)
        assert math.isclose(float(ort_out[1]), vec["expected_p90_ms"], rel_tol=1e-5)
