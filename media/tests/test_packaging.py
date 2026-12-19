"""Tests for the DASH packaging pipeline.

The integration tests package a short synthetic clip generated with FFmpeg,
so they run in a few seconds and need no downloads.
"""

from __future__ import annotations

import json
import os
import shutil
import subprocess
import xml.etree.ElementTree as ET
from pathlib import Path

import pytest

from bufferless_media.catalog import find_title, load_catalog
from bufferless_media.cli import main
from bufferless_media.packaging import (
    DASH_NS,
    LADDER,
    PackagingError,
    find_tools,
    package,
)

needs_ffmpeg = pytest.mark.skipif(
    shutil.which("ffmpeg") is None or shutil.which("ffprobe") is None,
    reason="ffmpeg and ffprobe are required",
)

VIDEO_TIERS = ["360p", "480p", "720p"]


def q(tag: str) -> str:
    return f"{{{DASH_NS}}}{tag}"


@pytest.fixture(scope="session")
def synthetic_source(tmp_path_factory: pytest.TempPathFactory) -> Path:
    tools = find_tools()
    path = tmp_path_factory.mktemp("source") / "clip.mp4"
    subprocess.run(
        [
            tools.ffmpeg,
            "-hide_banner",
            "-loglevel",
            "error",
            "-y",
            "-f",
            "lavfi",
            "-i",
            "testsrc2=size=1280x720:rate=24",
            "-f",
            "lavfi",
            "-i",
            "sine=frequency=440:sample_rate=48000",
            "-t",
            "9.3",
            "-c:v",
            "libx264",
            "-preset",
            "veryfast",
            "-pix_fmt",
            "yuv420p",
            "-c:a",
            "aac",
            str(path),
        ],
        check=True,
    )
    return path


@pytest.fixture(scope="session")
def synthetic_source_with_subtitles(
    synthetic_source: Path, tmp_path_factory: pytest.TempPathFactory
) -> Path:
    tools = find_tools()
    directory = tmp_path_factory.mktemp("subtitled")
    subtitles = directory / "clip.srt"
    subtitles.write_text("1\n00:00:01,000 --> 00:00:03,000\nHello\n", encoding="utf-8")
    path = directory / "clip.mkv"
    subprocess.run(
        [
            tools.ffmpeg,
            "-hide_banner",
            "-loglevel",
            "error",
            "-y",
            "-i",
            str(synthetic_source),
            "-i",
            str(subtitles),
            "-map",
            "0",
            "-map",
            "1",
            "-c",
            "copy",
            str(path),
        ],
        check=True,
    )
    return path


@pytest.fixture(scope="session")
def packaged(synthetic_source: Path, tmp_path_factory: pytest.TempPathFactory) -> Path:
    out = tmp_path_factory.mktemp("packaged") / "clip"
    package(synthetic_source, out, find_title("big-buck-bunny"))
    return out


def keyframe_times(directory: Path, tier: str) -> list[float]:
    tools = find_tools()
    chunks = sorted(directory.glob(f"chunk-{tier}-*.m4s"))
    joined = directory.parent / f"{directory.name}-{tier}-joined.mp4"
    with joined.open("wb") as handle:
        handle.write((directory / f"init-{tier}.m4s").read_bytes())
        for chunk in chunks:
            handle.write(chunk.read_bytes())
    result = subprocess.run(
        [
            tools.ffprobe,
            "-v",
            "error",
            "-select_streams",
            "v:0",
            "-show_entries",
            "packet=pts_time,flags",
            "-of",
            "csv=p=0",
            str(joined),
        ],
        check=True,
        capture_output=True,
        text=True,
    )
    times = []
    for line in result.stdout.splitlines():
        pts, flags = line.split(",")[:2]
        if "K" in flags:
            times.append(round(float(pts), 3))
    return sorted(times)


def test_catalog_lists_the_three_blender_titles() -> None:
    titles = load_catalog()
    assert [t.id for t in titles] == ["big-buck-bunny", "sintel", "tears-of-steel"]
    for title in titles:
        assert title.license == "CC BY 3.0"
        assert title.license_url == "https://creativecommons.org/licenses/by/3.0/"
        assert "Blender Foundation" in title.attribution


def test_unknown_title_is_rejected() -> None:
    with pytest.raises(KeyError):
        find_title("not-a-title")


def test_cli_rejects_unknown_title(capsys: pytest.CaptureFixture[str]) -> None:
    assert main(["package", "--title", "nope", "--source", "missing.mp4"]) == 2
    assert "unknown title" in capsys.readouterr().err


def test_ladder_matches_the_spec() -> None:
    assert [(r.name, r.width, r.height) for r in LADDER] == [
        ("360p", 640, 360),
        ("480p", 854, 480),
        ("720p", 1280, 720),
    ]


@needs_ffmpeg
def test_missing_source_is_reported(tmp_path: Path) -> None:
    with pytest.raises(PackagingError, match="not found"):
        package(tmp_path / "missing.mp4", tmp_path / "out", find_title("sintel"))


@needs_ffmpeg
def test_manifest_has_three_video_tiers_and_one_audio_track(packaged: Path) -> None:
    root = ET.parse(packaged / "manifest.mpd").getroot()
    assert root.tag == q("MPD")
    assert root.get("type") == "static"
    sets = root.findall(f"{q('Period')}/{q('AdaptationSet')}")
    video = [s for s in sets if s.get("contentType") == "video"]
    audio = [s for s in sets if s.get("contentType") == "audio"]
    assert len(video) == 1 and len(audio) == 1

    reps = video[0].findall(q("Representation"))
    assert [r.get("id") for r in reps] == VIDEO_TIERS
    assert [(r.get("width"), r.get("height")) for r in reps] == [
        ("640", "360"),
        ("854", "480"),
        ("1280", "720"),
    ]
    for rep in reps:
        assert (rep.get("codecs") or "").startswith("avc1.")
        assert int(rep.get("bandwidth") or "0") > 0
        template = rep.find(q("SegmentTemplate"))
        assert template is not None
        assert template.get("initialization") == f"init-{rep.get('id')}.m4s"
        for name in (template.get("initialization"),):
            assert name is not None and (packaged / name).is_file()

    audio_reps = audio[0].findall(q("Representation"))
    assert len(audio_reps) == 1
    assert audio_reps[0].get("codecs") == "mp4a.40.2"


@needs_ffmpeg
def test_video_segments_are_aligned_and_about_two_seconds(packaged: Path) -> None:
    index = json.loads((packaged / "segments.json").read_text())
    reps = {r["id"]: r for r in index["representations"]}
    boundaries = {}
    for tier in VIDEO_TIERS:
        segments = reps[tier]["segments"]
        assert len(segments) >= 4
        for segment in segments[:-1]:
            assert 1.9 <= segment["duration_seconds"] <= 2.1
        assert 0 < segments[-1]["duration_seconds"] <= 2.1
        boundaries[tier] = [s["start_seconds"] for s in segments]
    assert boundaries["360p"] == boundaries["480p"] == boundaries["720p"]

    keyframes = {tier: keyframe_times(packaged, tier) for tier in VIDEO_TIERS}
    assert keyframes["360p"] == keyframes["480p"] == keyframes["720p"]
    # Every segment boundary is a keyframe, and there are no extra keyframes.
    assert keyframes["360p"] == [round(t, 3) for t in boundaries["360p"]]


@needs_ffmpeg
def test_segment_index_matches_files_on_disk(packaged: Path) -> None:
    index = json.loads((packaged / "segments.json").read_text())
    assert index["schema_version"] == 1
    assert index["title"]["license"] == "CC BY 3.0"
    assert index["packaging"]["ffmpeg_version"]
    assert [r["id"] for r in index["representations"]] == [*VIDEO_TIERS, "audio"]

    listed = set()
    for rep in index["representations"]:
        init = rep["init"]
        assert init["bytes"] == os.path.getsize(packaged / init["path"])
        listed.add(init["path"])
        assert rep["segments"]
        for segment in rep["segments"]:
            path = packaged / segment["path"]
            assert segment["bytes"] == os.path.getsize(path)
            assert segment["duration_seconds"] > 0
            listed.add(segment["path"])
    on_disk = {p.name for p in packaged.glob("*.m4s")}
    assert listed == on_disk

    progressive = index["progressive"]
    assert progressive["bytes"] == os.path.getsize(packaged / progressive["path"])
    assert index["manifest"]["bytes"] == os.path.getsize(packaged / "manifest.mpd")


@needs_ffmpeg
def test_index_paths_are_referenced_by_the_manifest(packaged: Path) -> None:
    root = ET.parse(packaged / "manifest.mpd").getroot()
    index = json.loads((packaged / "segments.json").read_text())
    templates = {}
    for rep in root.iter(q("Representation")):
        template = rep.find(q("SegmentTemplate"))
        assert template is not None
        templates[rep.get("id")] = template
    for rep in index["representations"]:
        template = templates[rep["id"]]
        assert template.get("initialization") == rep["init"]["path"]
        media = template.get("media") or ""
        start = int(template.get("startNumber") or "1")
        for segment in rep["segments"]:
            expected = media.replace("$RepresentationID$", rep["id"]).replace(
                "$Number%05d$", f"{segment['number']:05d}"
            )
            assert segment["number"] >= start
            assert expected == segment["path"]
            assert (packaged / expected).is_file()


@needs_ffmpeg
def test_progressive_fallback_is_playable_faststart_mp4(packaged: Path) -> None:
    tools = find_tools()
    path = packaged / "progressive.mp4"
    result = subprocess.run(
        [
            tools.ffprobe,
            "-v",
            "error",
            "-show_entries",
            "stream=codec_type,codec_name",
            "-of",
            "json",
            str(path),
        ],
        check=True,
        capture_output=True,
        text=True,
    )
    streams = [
        (s["codec_type"], s.get("codec_name"))
        for s in json.loads(result.stdout)["streams"]
    ]
    assert streams == [("video", "h264"), ("audio", "aac")]
    data = path.read_bytes()
    assert 0 < data.find(b"moov") < data.find(b"mdat")
    # Decode the whole file to catch corrupt output.
    subprocess.run(
        [tools.ffmpeg, "-v", "error", "-i", str(path), "-f", "null", "-"],
        check=True,
        capture_output=True,
    )


@needs_ffmpeg
def test_dash_segments_decode(packaged: Path) -> None:
    tools = find_tools()
    for tier in [*VIDEO_TIERS, "audio"]:
        chunks = sorted(packaged.glob(f"chunk-{tier}-*.m4s"))
        joined = packaged.parent / f"decode-{tier}.mp4"
        with joined.open("wb") as handle:
            handle.write((packaged / f"init-{tier}.m4s").read_bytes())
            for chunk in chunks:
                handle.write(chunk.read_bytes())
        subprocess.run(
            [tools.ffmpeg, "-v", "error", "-i", str(joined), "-f", "null", "-"],
            check=True,
            capture_output=True,
        )


@needs_ffmpeg
def test_existing_output_requires_force(
    synthetic_source: Path, packaged: Path, tmp_path: Path
) -> None:
    out = tmp_path / "again"
    shutil.copytree(packaged, out)
    with pytest.raises(PackagingError, match="not empty"):
        package(synthetic_source, out, find_title("sintel"))


@needs_ffmpeg
def test_progressive_fallback_drops_subtitle_tracks(
    synthetic_source_with_subtitles: Path, tmp_path: Path
) -> None:
    tools = find_tools()
    out = tmp_path / "subtitled"
    package(synthetic_source_with_subtitles, out, find_title("sintel"))
    result = subprocess.run(
        [
            tools.ffprobe,
            "-v",
            "error",
            "-show_entries",
            "stream=codec_type",
            "-of",
            "csv=p=0",
            str(out / "progressive.mp4"),
        ],
        check=True,
        capture_output=True,
        text=True,
    )
    assert sorted(result.stdout.split()) == ["audio", "video"]
