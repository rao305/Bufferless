import copy
import json
from pathlib import Path
from typing import Any

import pytest

from bufferless_ml.dataset import (
    Dataset,
    DatasetError,
    evaluation_rows,
    load_dataset,
    regression_rows,
    split_by_session,
    split_by_trace,
    split_groups,
    summarize,
    validate_dataset,
)


def make_row(
    session: str,
    trace: str,
    seq: int,
    media: str,
    start: float,
    end: float,
    status: str = "completed",
    size: int = 1000,
) -> dict[str, Any]:
    script, version, seed = trace.split(":")
    complete = status == "completed"
    return {
        "session_id": session,
        "trace_key": trace,
        "clip_id": "clip",
        "encode_hash": "abc",
        "script_name": script,
        "script_version": version,
        "seed": int(seed.removeprefix("seed-")),
        "sweep_tier": "360p",
        "seq": seq,
        "run_elapsed_ms_at_start": start,
        "request_end_ms": end,
        "media_type": media,
        "representation_id": "360p" if media == "video" else "audio",
        "segment_index": seq,
        "segment_duration_ms": 2000,
        "tier_height": 360 if media == "video" else None,
        "tier_bitrate_bps": 800000,
        "requested_bytes": size,
        "received_bytes": size if complete else size // 2,
        "http_status": 200,
        "status": status,
        "duration_ms": end - start if complete else None,
        "elapsed_ms": end - start,
        "history_count": 0,
        "last_completed_age_ms": None,
        "recent_bytes": [],
        "recent_durations_ms": [],
        "recent_throughput_kbps": None,
        "recent_throughput_std_kbps": None,
        "last_throughput_kbps": None,
        "recent_failure_count": 0,
    }


def fill_features(rows: list[dict[str, Any]]) -> None:
    """Fills features the way the collector does, independently of the validator."""
    from bufferless_ml.dataset import expected_features

    snapshot = copy.deepcopy(rows)
    for row, source in zip(rows, snapshot, strict=True):
        same = [r for r in snapshot if r["session_id"] == source["session_id"]]
        target = next(r for r in same if r["seq"] == source["seq"])
        row.update(expected_features(same, target, 5))


def build_rows() -> list[dict[str, Any]]:
    rows: list[dict[str, Any]] = []
    for trace_index in range(6):
        trace = f"script-{trace_index}:1.0.0:seed-1"
        for tier_index, tier in enumerate(("360p", "480p")):
            session = f"clip/{tier}/{trace}"
            seq = 0
            t = 0.0
            session_rows: list[dict[str, Any]] = []
            for window in range(6):
                seq += 1
                fail = trace_index == 0 and window == 3
                session_rows.append(
                    make_row(
                        session,
                        trace,
                        seq,
                        "video",
                        t,
                        t + (50 if fail else 100 + 10 * window),
                        "failed" if fail else "completed",
                        1000 + 100 * window + tier_index,
                    )
                )
                seq += 1
                session_rows.append(
                    make_row(session, trace, seq, "audio", t, t + 20, size=200)
                )
                t += 60 if fail else 100 + 10 * window
                if fail:
                    seq += 1
                    session_rows.append(
                        make_row(session, trace, seq, "video", t, t + 120, size=1300)
                    )
                    t += 120
            for row in session_rows:
                row["sweep_tier"] = tier
            rows.extend(session_rows)
    rows.sort(key=lambda row: (str(row["session_id"]), int(row["seq"])))
    fill_features(rows)
    return rows


def write_dataset(directory: Path, rows: list[dict[str, Any]]) -> Path:
    directory.mkdir(parents=True, exist_ok=True)
    completed = sum(1 for row in rows if row["status"] == "completed")
    manifest = {
        "schema_version": 1,
        "dataset_version": "test",
        "created_at": "2026-01-01T00:00:00Z",
        "clips": [{"clip_id": "clip", "segments_json_sha256": "abc"}],
        "scripts": [],
        "session_count": len({row["session_id"] for row in rows}),
        "row_count": len(rows),
        "completed_count": completed,
        "non_completed_count": len(rows) - completed,
        "label_handling_policy": "non-completed rows are excluded",
        "history_window": 5,
    }
    (directory / "manifest.json").write_text(json.dumps(manifest))
    (directory / "downloads.jsonl").write_text(
        "".join(json.dumps(row) + "\n" for row in rows)
    )
    return directory


def test_load_and_validate(tmp_path: Path) -> None:
    dataset = load_dataset(write_dataset(tmp_path, build_rows()))
    assert validate_dataset(dataset) == []
    summary = summarize(dataset)
    assert summary["sessions"] == 12
    assert summary["traces"] == 6


def test_missing_dataset(tmp_path: Path) -> None:
    with pytest.raises(DatasetError):
        load_dataset(tmp_path)


def test_non_completed_rows_must_have_null_duration() -> None:
    rows = build_rows()
    failed = next(row for row in rows if row["status"] == "failed")
    failed["duration_ms"] = 0
    errors = validate_dataset(Dataset({}, rows))
    assert any("duration_ms null" in error for error in errors)


def test_completed_rows_need_matching_bytes() -> None:
    rows = build_rows()
    row = next(r for r in rows if r["status"] == "completed")
    row["received_bytes"] -= 1
    errors = validate_dataset(Dataset({}, rows), check_features=False)
    assert any("received_bytes" in error for error in errors)


def test_missing_field_is_reported() -> None:
    rows = build_rows()
    del rows[0]["trace_key"]
    errors = validate_dataset(Dataset({}, rows))
    assert any("missing field trace_key" in error for error in errors)


def test_feature_leakage_is_detected() -> None:
    rows = build_rows()
    # Pretend a row knows about its own outcome.
    row = next(r for r in rows if r["media_type"] == "video" and r["seq"] > 3)
    row["history_count"] += 1
    errors = validate_dataset(Dataset({}, rows))
    assert any("history_count" in error for error in errors)


def test_future_download_in_history_is_detected() -> None:
    rows = build_rows()
    session = rows[0]["session_id"]
    session_rows = [r for r in rows if r["session_id"] == session]
    first_video = session_rows[0]
    later = next(
        r
        for r in session_rows
        if r["media_type"] == "video" and r["status"] == "completed" and r["seq"] > 1
    )
    first_video["recent_bytes"] = [later["received_bytes"]]
    errors = validate_dataset(Dataset({}, rows))
    assert any("recent_bytes" in error for error in errors)


def test_trace_key_must_match_script_and_seed() -> None:
    rows = build_rows()
    rows[0]["trace_key"] = "other:1.0.0:seed-9"
    errors = validate_dataset(Dataset({}, rows), check_features=False)
    assert any("trace_key" in error for error in errors)


def test_rows_must_be_ordered() -> None:
    rows = build_rows()
    rows[0], rows[1] = rows[1], rows[0]
    errors = validate_dataset(Dataset({}, rows), check_features=False)
    assert any("ordered" in error or "seq" in error for error in errors)


def _groups(splits: dict[str, list[dict[str, Any]]], field: str) -> dict[str, set[str]]:
    return {name: {str(row[field]) for row in rows} for name, rows in splits.items()}


def test_split_by_trace_has_no_overlap() -> None:
    rows = build_rows()
    splits = split_by_trace(rows, seed=3)
    assert sum(len(part) for part in splits.values()) == len(rows)
    traces = _groups(splits, "trace_key")
    sessions = _groups(splits, "session_id")
    names = list(splits)
    for i, a in enumerate(names):
        for b in names[i + 1 :]:
            assert traces[a].isdisjoint(traces[b])
            assert sessions[a].isdisjoint(sessions[b])
    assert all(len(part) > 0 for part in splits.values())


def test_split_by_session_has_no_overlap() -> None:
    rows = build_rows()
    splits = split_by_session(rows, seed=1)
    sessions = _groups(splits, "session_id")
    names = list(splits)
    for i, a in enumerate(names):
        for b in names[i + 1 :]:
            assert sessions[a].isdisjoint(sessions[b])
    assert sum(len(part) for part in splits.values()) == len(rows)


def test_split_is_deterministic_and_order_independent() -> None:
    keys = [f"k{i}" for i in range(20)]
    first = split_groups(keys, seed=7)
    assert first == split_groups(list(reversed(keys)), seed=7)
    assert set(first.values()) == {"train", "calibration", "test"}


def test_regression_rows_exclude_non_completed_and_keep_them_for_evaluation() -> None:
    rows = build_rows()
    targets = regression_rows(rows)
    assert targets
    assert all(row["status"] == "completed" for row in targets)
    assert all(row["media_type"] == "video" for row in targets)
    assert all(row["duration_ms"] is not None for row in targets)
    failed = [row for row in rows if row["status"] != "completed"]
    assert failed
    assert all(row["duration_ms"] is None for row in failed)
    assert len(evaluation_rows(rows)) == len(rows)
    assert len(targets) < len([r for r in rows if r["media_type"] == "video"])
