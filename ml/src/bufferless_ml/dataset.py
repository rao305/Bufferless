"""Load and validate lab download datasets written by the lab collector.

A dataset directory holds ``manifest.json`` and ``downloads.jsonl``. Each row
is one real segment request made through the pacing proxy.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import math
import sys
from collections import defaultdict
from collections.abc import Iterable, Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Any

SCHEMA_VERSION = 1
STATUSES = ("completed", "failed", "timeout", "aborted")
MEDIA_TYPES = ("video", "audio")
SWEEP_TIERS = ("360p", "480p", "720p")
SPLITS = ("train", "calibration", "test")

REQUIRED_FIELDS: dict[str, type | tuple[type, ...]] = {
    "session_id": str,
    "trace_key": str,
    "clip_id": str,
    "encode_hash": str,
    "script_name": str,
    "script_version": str,
    "seed": int,
    "sweep_tier": str,
    "seq": int,
    "run_elapsed_ms_at_start": (int, float),
    "request_end_ms": (int, float),
    "media_type": str,
    "representation_id": str,
    "segment_index": int,
    "segment_duration_ms": (int, float),
    "tier_bitrate_bps": int,
    "requested_bytes": int,
    "received_bytes": int,
    "status": str,
    "elapsed_ms": (int, float),
    "history_count": int,
    "recent_bytes": list,
    "recent_durations_ms": list,
    "recent_failure_count": int,
}

NULLABLE_NUMBER_FIELDS = (
    "duration_ms",
    "last_completed_age_ms",
    "recent_throughput_kbps",
    "recent_throughput_std_kbps",
    "last_throughput_kbps",
    "tier_height",
    "http_status",
)


class DatasetError(ValueError):
    """Raised when a dataset is missing, malformed, or fails a validation check."""


@dataclass(frozen=True)
class Dataset:
    manifest: dict[str, Any]
    rows: list[dict[str, Any]]


def load_dataset(directory: str | Path) -> Dataset:
    """Loads manifest.json and downloads.jsonl from a dataset directory."""
    root = Path(directory)
    manifest_path = root / "manifest.json"
    downloads_path = root / "downloads.jsonl"
    try:
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as error:
        raise DatasetError(f"cannot read {manifest_path}: {error}") from error
    if not isinstance(manifest, dict):
        raise DatasetError(f"{manifest_path} must contain a JSON object")
    rows: list[dict[str, Any]] = []
    try:
        with downloads_path.open(encoding="utf-8") as handle:
            for number, line in enumerate(handle, start=1):
                if not line.strip():
                    continue
                try:
                    row = json.loads(line)
                except json.JSONDecodeError as error:
                    raise DatasetError(
                        f"{downloads_path}:{number}: invalid JSON: {error}"
                    ) from error
                if not isinstance(row, dict):
                    raise DatasetError(
                        f"{downloads_path}:{number}: row must be an object"
                    )
                rows.append(row)
    except OSError as error:
        raise DatasetError(f"cannot read {downloads_path}: {error}") from error
    return Dataset(manifest=manifest, rows=rows)


def _is_number(value: object) -> bool:
    return isinstance(value, int | float) and not isinstance(value, bool)


def _close(a: float, b: float, tolerance: float) -> bool:
    return abs(a - b) <= tolerance


def _throughput_kbps(row: dict[str, Any]) -> float | None:
    elapsed = float(row["elapsed_ms"])
    if elapsed <= 0:
        return None
    return float(row["received_bytes"]) * 8.0 / elapsed


def expected_features(
    session_rows: Sequence[dict[str, Any]],
    row: dict[str, Any],
    history_window: int,
) -> dict[str, Any]:
    """Recomputes decision-time features from attempts that ended before
    the row started.
    """
    start = float(row["run_elapsed_ms_at_start"])
    known = [
        other
        for other in session_rows
        if other is not row and float(other["request_end_ms"]) <= start
    ]
    known.sort(key=lambda other: (float(other["request_end_ms"]), int(other["seq"])))
    completed_video = [
        other
        for other in known
        if other["media_type"] == "video" and other["status"] == "completed"
    ]
    recent = completed_video[-history_window:]
    throughputs = [
        value for value in map(_throughput_kbps, recent) if value is not None
    ]
    recent_throughput: float | None = None
    if throughputs:
        recent_throughput = len(throughputs) / sum(1.0 / v for v in throughputs)
    std: float | None = None
    if len(throughputs) >= 2:
        mean = sum(throughputs) / len(throughputs)
        std = math.sqrt(sum((v - mean) ** 2 for v in throughputs) / len(throughputs))
    last = completed_video[-1] if completed_video else None
    recent_attempts = known[-history_window:]
    return {
        "history_count": len(completed_video),
        "last_completed_age_ms": (
            None if last is None else start - float(last["request_end_ms"])
        ),
        "recent_bytes": [int(other["received_bytes"]) for other in recent],
        "recent_durations_ms": [float(other["elapsed_ms"]) for other in recent],
        "recent_throughput_kbps": recent_throughput,
        "recent_throughput_std_kbps": std,
        "last_throughput_kbps": None if last is None else _throughput_kbps(last),
        "recent_failure_count": sum(
            1 for other in recent_attempts if other["status"] != "completed"
        ),
    }


def _check_row_shape(row: dict[str, Any], where: str, errors: list[str]) -> bool:
    ok = True
    for field, kind in REQUIRED_FIELDS.items():
        if field not in row:
            errors.append(f"{where}: missing field {field}")
            ok = False
            continue
        value = row[field]
        if kind is int and (not isinstance(value, int) or isinstance(value, bool)):
            errors.append(f"{where}: {field} must be an integer")
            ok = False
        elif kind is not int and not isinstance(value, kind):
            errors.append(f"{where}: {field} has the wrong type")
            ok = False
        elif kind == (int, float) and isinstance(value, bool):
            errors.append(f"{where}: {field} must be a number")
            ok = False
    for field in NULLABLE_NUMBER_FIELDS:
        if field not in row:
            errors.append(f"{where}: missing field {field}")
            ok = False
        elif row[field] is not None and not _is_number(row[field]):
            errors.append(f"{where}: {field} must be a number or null")
            ok = False
    if not ok:
        return False
    if row["status"] not in STATUSES:
        errors.append(f"{where}: unknown status {row['status']!r}")
    if row["media_type"] not in MEDIA_TYPES:
        errors.append(f"{where}: unknown media_type {row['media_type']!r}")
    if row["sweep_tier"] not in SWEEP_TIERS:
        errors.append(f"{where}: unknown sweep_tier {row['sweep_tier']!r}")
    expected_key = f"{row['script_name']}:{row['script_version']}:seed-{row['seed']}"
    if row["trace_key"] != expected_key:
        errors.append(f"{where}: trace_key {row['trace_key']!r} != {expected_key!r}")
    return True


def validate_dataset(
    dataset: Dataset,
    *,
    check_features: bool = True,
    tolerance_ms: float = 0.05,
    throughput_tolerance: float = 0.01,
) -> list[str]:
    """Returns a list of problems. An empty list means the dataset is valid."""
    errors: list[str] = []
    manifest = dataset.manifest
    rows = dataset.rows

    if manifest.get("schema_version") != SCHEMA_VERSION:
        errors.append(
            f"manifest: unsupported schema_version {manifest.get('schema_version')!r}"
        )
    for field in (
        "dataset_version",
        "created_at",
        "clips",
        "scripts",
        "session_count",
        "row_count",
        "completed_count",
        "non_completed_count",
        "label_handling_policy",
    ):
        if field not in manifest:
            errors.append(f"manifest: missing field {field}")
    history_window = manifest.get("history_window", 5)
    if not isinstance(history_window, int) or history_window <= 0:
        errors.append("manifest: history_window must be a positive integer")
        history_window = 5

    clip_hashes: dict[str, str] = {}
    for clip in manifest.get("clips", []) or []:
        if isinstance(clip, dict) and "clip_id" in clip:
            clip_hashes[str(clip["clip_id"])] = str(clip.get("segments_json_sha256"))

    well_formed: list[dict[str, Any]] = []
    for index, row in enumerate(rows, start=1):
        if _check_row_shape(row, f"row {index}", errors):
            well_formed.append(row)
    if len(well_formed) != len(rows):
        return errors

    # Ordering, sequence numbers, and identity.
    sessions: dict[str, list[dict[str, Any]]] = defaultdict(list)
    previous: tuple[str, int] | None = None
    session_traces: dict[str, str] = {}
    for index, row in enumerate(rows, start=1):
        where = f"row {index} ({row['session_id']} seq {row['seq']})"
        key = (str(row["session_id"]), int(row["seq"]))
        if previous is not None and key <= previous:
            errors.append(f"{where}: rows are not ordered by session_id and seq")
        previous = key
        sessions[key[0]].append(row)
        trace = session_traces.setdefault(key[0], str(row["trace_key"]))
        if trace != row["trace_key"]:
            errors.append(f"{where}: session has more than one trace_key")
        clip_hash = clip_hashes.get(str(row["clip_id"]))
        if clip_hashes and clip_hash is None:
            errors.append(f"{where}: clip {row['clip_id']!r} is not in the manifest")
        elif clip_hash is not None and row["encode_hash"] != clip_hash:
            errors.append(f"{where}: encode_hash does not match the manifest")

    for session_id, session_rows in sessions.items():
        seqs = [int(row["seq"]) for row in session_rows]
        if seqs != list(range(1, len(seqs) + 1)):
            errors.append(f"session {session_id}: seq is not 1..n")
        tiers = {row["sweep_tier"] for row in session_rows}
        if len(tiers) != 1:
            errors.append(f"session {session_id}: more than one sweep_tier")

    # Labels.
    for index, row in enumerate(rows, start=1):
        where = f"row {index} ({row['session_id']} seq {row['seq']})"
        complete = (
            row["status"] == "completed"
            and row["received_bytes"] == row["requested_bytes"]
        )
        if row["status"] == "completed" and not complete:
            errors.append(f"{where}: completed but received_bytes != requested_bytes")
        if complete:
            if row["duration_ms"] is None:
                errors.append(f"{where}: completed row has null duration_ms")
            elif not _close(
                float(row["duration_ms"]), float(row["elapsed_ms"]), tolerance_ms
            ):
                errors.append(f"{where}: duration_ms differs from elapsed_ms")
        elif row["duration_ms"] is not None:
            errors.append(
                f"{where}: non-completed row must have duration_ms null, "
                f"got {row['duration_ms']!r}"
            )
        if float(row["elapsed_ms"]) < 0:
            errors.append(f"{where}: negative elapsed_ms")
        if float(row["request_end_ms"]) + tolerance_ms < float(
            row["run_elapsed_ms_at_start"]
        ):
            errors.append(f"{where}: request_end_ms is before the request start")

    # Decision-time features.
    if check_features:
        for session_id, session_rows in sessions.items():
            for row in session_rows:
                where = f"{session_id} seq {row['seq']}"
                expected = expected_features(session_rows, row, history_window)
                for field, want in expected.items():
                    got = row.get(field)
                    if isinstance(want, list):
                        if not isinstance(got, list) or len(got) != len(want):
                            errors.append(f"{where}: {field} does not match history")
                            continue
                        if any(
                            not _close(float(g), float(w), tolerance_ms)
                            for g, w in zip(got, want, strict=True)
                        ):
                            errors.append(f"{where}: {field} does not match history")
                    elif want is None or got is None:
                        if want is not None or got is not None:
                            errors.append(
                                f"{where}: {field} is {got!r}, expected {want!r}"
                            )
                    elif isinstance(want, int):
                        if got != want:
                            errors.append(
                                f"{where}: {field} is {got!r}, expected {want!r}"
                            )
                    else:
                        tolerance = (
                            throughput_tolerance * max(1.0, abs(float(want)))
                            if "throughput" in field
                            else tolerance_ms
                        )
                        if not _is_number(got) or not _close(
                            float(got), float(want), tolerance
                        ):
                            errors.append(
                                f"{where}: {field} is {got!r}, expected {want!r}"
                            )

    # Manifest counts.
    completed = sum(1 for row in rows if row["status"] == "completed")
    counts = {
        "row_count": len(rows),
        "session_count": len(sessions),
        "completed_count": completed,
        "non_completed_count": len(rows) - completed,
    }
    for field, value in counts.items():
        if field in manifest and manifest[field] != value:
            errors.append(f"manifest: {field} is {manifest[field]!r}, counted {value}")
    return errors


def split_groups(
    keys: Iterable[str],
    *,
    train: float = 0.6,
    calibration: float = 0.2,
    seed: int = 0,
) -> dict[str, str]:
    """Assigns each group key to train, calibration, or test deterministically.

    Keys are ordered by a hash of the seed and the key, so the assignment does
    not depend on input order. The test share is whatever is left.
    """
    if train <= 0 or calibration < 0 or train + calibration >= 1:
        raise ValueError("fractions must be positive and leave room for test")
    unique = sorted(
        set(keys),
        key=lambda key: hashlib.sha256(f"{seed}:{key}".encode()).hexdigest(),
    )
    count = len(unique)
    n_train = round(count * train)
    n_calibration = round(count * calibration)
    if count >= 3:
        n_train = max(1, min(n_train, count - 2))
        n_calibration = max(1, min(n_calibration, count - n_train - 1))
    assignment: dict[str, str] = {}
    for index, key in enumerate(unique):
        if index < n_train:
            assignment[key] = "train"
        elif index < n_train + n_calibration:
            assignment[key] = "calibration"
        else:
            assignment[key] = "test"
    return assignment


def _split_by(
    rows: Sequence[dict[str, Any]],
    field: str,
    *,
    train: float,
    calibration: float,
    seed: int,
) -> dict[str, list[dict[str, Any]]]:
    assignment = split_groups(
        (str(row[field]) for row in rows),
        train=train,
        calibration=calibration,
        seed=seed,
    )
    result: dict[str, list[dict[str, Any]]] = {name: [] for name in SPLITS}
    for row in rows:
        result[assignment[str(row[field])]].append(row)
    return result


def split_by_trace(
    rows: Sequence[dict[str, Any]],
    *,
    train: float = 0.6,
    calibration: float = 0.2,
    seed: int = 0,
) -> dict[str, list[dict[str, Any]]]:
    """Splits rows so every row with the same trace_key lands in one split."""
    return _split_by(rows, "trace_key", train=train, calibration=calibration, seed=seed)


def split_by_session(
    rows: Sequence[dict[str, Any]],
    *,
    train: float = 0.6,
    calibration: float = 0.2,
    seed: int = 0,
) -> dict[str, list[dict[str, Any]]]:
    """Splits rows so every row with the same session_id lands in one split."""
    return _split_by(
        rows, "session_id", train=train, calibration=calibration, seed=seed
    )


def regression_rows(
    rows: Iterable[dict[str, Any]], *, media_type: str = "video"
) -> list[dict[str, Any]]:
    """Rows usable as regression targets: completed downloads of one media type.

    Non-completed rows are left out. They are never given a 0 ms label.
    """
    return [
        row
        for row in rows
        if row["status"] == "completed"
        and row["duration_ms"] is not None
        and row["media_type"] == media_type
    ]


def evaluation_rows(rows: Iterable[dict[str, Any]]) -> list[dict[str, Any]]:
    """All rows, including failures, timeouts, and aborts, for playback evaluation."""
    return list(rows)


def _percentile(values: Sequence[float], fraction: float) -> float | None:
    if not values:
        return None
    ordered = sorted(values)
    position = (len(ordered) - 1) * fraction
    lower = math.floor(position)
    upper = math.ceil(position)
    if lower == upper:
        return ordered[lower]
    weight = position - lower
    return ordered[lower] * (1 - weight) + ordered[upper] * weight


def summarize(dataset: Dataset) -> dict[str, Any]:
    """Counts sessions, traces, rows, and statuses, overall and by group."""
    rows = dataset.rows

    def counts(subset: Iterable[dict[str, Any]]) -> dict[str, int]:
        result = {"rows": 0, **{status: 0 for status in STATUSES}}
        for row in subset:
            result["rows"] += 1
            result[str(row["status"])] += 1
        return result

    def grouped(field: str, media_type: str | None = None) -> dict[str, Any]:
        groups: dict[str, list[dict[str, Any]]] = defaultdict(list)
        for row in rows:
            if media_type is None or row["media_type"] == media_type:
                groups[str(row[field])].append(row)
        return {key: counts(groups[key]) for key in sorted(groups)}

    video_durations = [
        float(row["duration_ms"])
        for row in rows
        if row["media_type"] == "video" and row["duration_ms"] is not None
    ]
    return {
        "dataset_version": dataset.manifest.get("dataset_version"),
        "sessions": len({row["session_id"] for row in rows}),
        "traces": len({row["trace_key"] for row in rows}),
        "all": counts(rows),
        "video": counts(row for row in rows if row["media_type"] == "video"),
        "audio": counts(row for row in rows if row["media_type"] == "audio"),
        "video_by_script": grouped("script_name", "video"),
        "video_by_tier": grouped("sweep_tier", "video"),
        "video_by_clip": grouped("clip_id", "video"),
        "sessions_by_tier": {
            tier: len({row["session_id"] for row in rows if row["sweep_tier"] == tier})
            for tier in sorted({str(row["sweep_tier"]) for row in rows})
        },
        "video_duration_ms": {
            "count": len(video_durations),
            "median": _percentile(video_durations, 0.5),
            "p90": _percentile(video_durations, 0.9),
            "min": min(video_durations) if video_durations else None,
            "max": max(video_durations) if video_durations else None,
        },
    }


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        prog="python -m bufferless_ml.dataset",
        description="Validate a lab download dataset and print a summary.",
    )
    parser.add_argument("directory", help="dataset directory with manifest.json")
    args = parser.parse_args(argv)
    try:
        dataset = load_dataset(args.directory)
    except DatasetError as error:
        print(error, file=sys.stderr)
        return 2
    errors = validate_dataset(dataset)
    summary = summarize(dataset)
    summary["validation_errors"] = len(errors)
    print(json.dumps(summary, indent=2))
    for problem in errors[:50]:
        print(problem, file=sys.stderr)
    if len(errors) > 50:
        print(f"... {len(errors) - 50} more errors", file=sys.stderr)
    return 1 if errors else 0


if __name__ == "__main__":
    sys.exit(main())
