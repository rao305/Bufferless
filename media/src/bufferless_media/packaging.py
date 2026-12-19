"""Package one source video into an aligned MPEG-DASH ladder."""

from __future__ import annotations

import hashlib
import json
import math
import os
import shutil
import subprocess
import xml.etree.ElementTree as ET
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from bufferless_media.catalog import Title

DASH_NS = "urn:mpeg:dash:schema:mpd:2011"
MANIFEST_NAME = "manifest.mpd"
INDEX_NAME = "segments.json"
PROGRESSIVE_NAME = "progressive.mp4"
INDEX_SCHEMA_VERSION = 1
SEGMENT_SECONDS = 2


@dataclass(frozen=True)
class Rendition:
    name: str
    width: int
    height: int
    bitrate_kbps: int

    @property
    def maxrate_kbps(self) -> int:
        return round(self.bitrate_kbps * 1.07)

    @property
    def bufsize_kbps(self) -> int:
        return round(self.bitrate_kbps * 1.5)


# 854x480 is the usual 16:9 width for 480p. Its pixel aspect ratio is 427:240,
# which is why the renditions are packaged one at a time (see media/README.md).
LADDER: tuple[Rendition, ...] = (
    Rendition("360p", 640, 360, 800),
    Rendition("480p", 854, 480, 1400),
    Rendition("720p", 1280, 720, 2800),
)
AUDIO_BITRATE_KBPS = 128
AUDIO_SAMPLE_RATE = 48000
PROGRESSIVE_RENDITION = "720p"
X264_PRESET = "medium"


class PackagingError(RuntimeError):
    """Raised when the source or the encoder output is not usable."""


@dataclass(frozen=True)
class Tools:
    ffmpeg: str
    ffprobe: str


def find_tools() -> Tools:
    ffmpeg = shutil.which("ffmpeg")
    ffprobe = shutil.which("ffprobe")
    if ffmpeg is None or ffprobe is None:
        raise PackagingError("ffmpeg and ffprobe must be installed and on PATH")
    return Tools(ffmpeg, ffprobe)


def ffmpeg_version(tools: Tools) -> str:
    out = subprocess.run(
        [tools.ffmpeg, "-version"], check=True, capture_output=True, text=True
    ).stdout
    first = out.splitlines()[0]
    parts = first.split()
    return parts[2] if len(parts) > 2 else first


def run(cmd: list[str]) -> None:
    result = subprocess.run(cmd, capture_output=True, text=True)
    if result.returncode != 0:
        tail = "\n".join(result.stderr.strip().splitlines()[-15:])
        raise PackagingError(f"command failed ({result.returncode}): {cmd[0]}\n{tail}")


def probe(tools: Tools, path: Path) -> dict[str, Any]:
    result = subprocess.run(
        [
            tools.ffprobe,
            "-v",
            "error",
            "-show_streams",
            "-show_format",
            "-of",
            "json",
            str(path),
        ],
        capture_output=True,
        text=True,
    )
    if result.returncode != 0:
        raise PackagingError(f"ffprobe could not read {path}: {result.stderr.strip()}")
    data: dict[str, Any] = json.loads(result.stdout)
    return data


@dataclass(frozen=True)
class SourceInfo:
    duration_seconds: float
    width: int
    height: int
    frame_rate: str
    video_codec: str
    audio_codec: str
    audio_channels: int


def inspect_source(tools: Tools, path: Path) -> SourceInfo:
    if not path.is_file():
        raise PackagingError(f"source file not found: {path}")
    data = probe(tools, path)
    streams = data.get("streams", [])
    video = [s for s in streams if s.get("codec_type") == "video"]
    audio = [s for s in streams if s.get("codec_type") == "audio"]
    if not video:
        raise PackagingError(f"{path} has no video stream")
    if not audio:
        raise PackagingError(f"{path} has no audio stream")
    duration = float(data.get("format", {}).get("duration", 0.0))
    if duration <= 0:
        raise PackagingError(f"could not determine the duration of {path}")
    v = video[0]
    a = audio[0]
    return SourceInfo(
        duration_seconds=duration,
        width=int(v["width"]),
        height=int(v["height"]),
        frame_rate=str(v.get("r_frame_rate", "")),
        video_codec=str(v.get("codec_name", "")),
        audio_codec=str(a.get("codec_name", "")),
        audio_channels=int(a.get("channels", 0)),
    )


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for block in iter(lambda: handle.read(1 << 20), b""):
            digest.update(block)
    return digest.hexdigest()


def scale_filter(r: Rendition) -> str:
    # Fit inside the target frame, keep the aspect ratio, pad to the exact
    # size, and force square pixels so every tier displays at the same shape.
    return (
        f"scale=w={r.width}:h={r.height}:force_original_aspect_ratio=decrease"
        f":force_divisible_by=2,"
        f"pad={r.width}:{r.height}:(ow-iw)/2:(oh-ih)/2,setsar=1"
    )


def video_encode_args(r: Rendition) -> list[str]:
    return [
        "-c:v",
        "libx264",
        "-preset",
        X264_PRESET,
        "-profile:v",
        "high",
        "-pix_fmt",
        "yuv420p",
        "-b:v",
        f"{r.bitrate_kbps}k",
        "-maxrate",
        f"{r.maxrate_kbps}k",
        "-bufsize",
        f"{r.bufsize_kbps}k",
        "-sc_threshold",
        "0",
        "-force_key_frames",
        f"expr:gte(t,n_forced*{SEGMENT_SECONDS})",
    ]


def audio_encode_args() -> list[str]:
    return [
        "-c:a",
        "aac",
        "-b:a",
        f"{AUDIO_BITRATE_KBPS}k",
        "-ac",
        "2",
        "-ar",
        str(AUDIO_SAMPLE_RATE),
    ]


def dash_video_command(
    tools: Tools, source: Path, out_dir: Path, r: Rendition
) -> list[str]:
    return [
        tools.ffmpeg,
        "-hide_banner",
        "-nostdin",
        "-loglevel",
        "error",
        "-y",
        "-i",
        str(source),
        "-map",
        "0:v:0",
        "-vf",
        scale_filter(r),
        *video_encode_args(r),
        "-f",
        "dash",
        "-seg_duration",
        str(SEGMENT_SECONDS),
        "-use_template",
        "1",
        "-use_timeline",
        "1",
        "-init_seg_name",
        f"init-{r.name}.m4s",
        "-media_seg_name",
        f"chunk-{r.name}-$Number%05d$.m4s",
        str(out_dir / f"{r.name}.mpd"),
    ]


def dash_audio_command(tools: Tools, source: Path, out_dir: Path) -> list[str]:
    return [
        tools.ffmpeg,
        "-hide_banner",
        "-nostdin",
        "-loglevel",
        "error",
        "-y",
        "-i",
        str(source),
        "-map",
        "0:a:0",
        "-vn",
        *audio_encode_args(),
        "-f",
        "dash",
        "-seg_duration",
        str(SEGMENT_SECONDS),
        "-use_template",
        "1",
        "-use_timeline",
        "1",
        "-init_seg_name",
        "init-audio.m4s",
        "-media_seg_name",
        "chunk-audio-$Number%05d$.m4s",
        str(out_dir / "audio.mpd"),
    ]


def progressive_command(tools: Tools, source: Path, out_dir: Path) -> list[str]:
    r = next(item for item in LADDER if item.name == PROGRESSIVE_RENDITION)
    return [
        tools.ffmpeg,
        "-hide_banner",
        "-nostdin",
        "-loglevel",
        "error",
        "-y",
        "-i",
        str(source),
        "-map",
        "0:v:0",
        "-map",
        "0:a:0",
        "-sn",
        "-dn",
        "-vf",
        scale_filter(r),
        *video_encode_args(r),
        *audio_encode_args(),
        "-movflags",
        "+faststart",
        # QuickTime sources such as Big Buck Bunny carry a timecode track that
        # the MP4 muxer would otherwise copy into the fallback file.
        "-write_tmcd",
        "0",
        # Chapters are stored as a text track in MP4, so drop them as well.
        "-map_chapters",
        "-1",
        str(out_dir / PROGRESSIVE_NAME),
    ]


def documented_commands(source: str, out_dir: str) -> list[list[str]]:
    """The commands the pipeline runs, with placeholder tool names."""
    tools = Tools("ffmpeg", "ffprobe")
    src = Path(source)
    out = Path(out_dir)
    commands = [dash_video_command(tools, src, out, r) for r in LADDER]
    commands.append(dash_audio_command(tools, src, out))
    commands.append(progressive_command(tools, src, out))
    return commands


# --- manifest handling -------------------------------------------------------


@dataclass
class Timeline:
    timescale: int
    entries: list[tuple[int, int]]  # (start, duration) in timescale units

    @property
    def durations_seconds(self) -> list[float]:
        return [d / self.timescale for _, d in self.entries]

    @property
    def starts_seconds(self) -> list[float]:
        return [t / self.timescale for t, _ in self.entries]


@dataclass
class ParsedTrack:
    representation: ET.Element
    adaptation_attrs: dict[str, str]
    template_attrs: dict[str, str]
    timeline: Timeline
    audio_channel_config: ET.Element | None


def _q(tag: str) -> str:
    return f"{{{DASH_NS}}}{tag}"


def parse_single_track_mpd(path: Path) -> ParsedTrack:
    root = ET.parse(path).getroot()
    adaptation = root.find(f"{_q('Period')}/{_q('AdaptationSet')}")
    if adaptation is None:
        raise PackagingError(f"{path} has no AdaptationSet")
    reps = adaptation.findall(_q("Representation"))
    if len(reps) != 1:
        raise PackagingError(f"{path} should describe exactly one representation")
    rep = reps[0]
    template = rep.find(_q("SegmentTemplate"))
    if template is None:
        template = adaptation.find(_q("SegmentTemplate"))
    if template is None:
        raise PackagingError(f"{path} has no SegmentTemplate")
    timeline_el = template.find(_q("SegmentTimeline"))
    if timeline_el is None:
        raise PackagingError(f"{path} has no SegmentTimeline")
    timescale = int(template.get("timescale", "1"))
    entries: list[tuple[int, int]] = []
    position = 0
    for s in timeline_el.findall(_q("S")):
        t = int(s.get("t", str(position)))
        d = int(s.attrib["d"])
        repeat = int(s.get("r", "0"))
        for _ in range(repeat + 1):
            entries.append((t, d))
            t += d
        position = t
    template_attrs = {k: v for k, v in template.attrib.items()}
    return ParsedTrack(
        representation=rep,
        adaptation_attrs=dict(adaptation.attrib),
        template_attrs=template_attrs,
        timeline=Timeline(timescale, entries),
        audio_channel_config=rep.find(_q("AudioChannelConfiguration")),
    )


def iso_duration(seconds: float) -> str:
    return f"PT{seconds:.3f}S"


def _segment_template(track: ParsedTrack) -> ET.Element:
    template = ET.Element(_q("SegmentTemplate"), track.template_attrs)
    timeline = ET.SubElement(template, _q("SegmentTimeline"))
    # Re-compress the expanded timeline back into S elements with repeats.
    entries = track.timeline.entries
    i = 0
    while i < len(entries):
        start, duration = entries[i]
        repeat = 0
        while (
            i + repeat + 1 < len(entries)
            and entries[i + repeat + 1][1] == duration
            and entries[i + repeat + 1][0] == start + duration * (repeat + 1)
        ):
            repeat += 1
        attrs = {"d": str(duration)}
        if i == 0 and start != 0:
            attrs = {"t": str(start), **attrs}
        if repeat:
            attrs["r"] = str(repeat)
        ET.SubElement(timeline, _q("S"), attrs)
        i += repeat + 1
    return template


def measured_bandwidth(paths: list[Path], durations: list[float]) -> int:
    total_bits = sum(os.path.getsize(p) for p in paths) * 8
    seconds = sum(durations)
    if seconds <= 0:
        raise PackagingError("cannot compute bandwidth for an empty track")
    return int(math.ceil(total_bits / seconds))


def write_manifest(
    out_dir: Path,
    video_tracks: list[tuple[Rendition, ParsedTrack]],
    audio_track: ParsedTrack,
    presentation_seconds: float,
) -> Path:
    ET.register_namespace("", DASH_NS)
    ns_xsi = "http://www.w3.org/2001/XMLSchema-instance"
    ET.register_namespace("xsi", ns_xsi)
    max_segment = max(max(t.timeline.durations_seconds) for _, t in video_tracks)
    root = ET.Element(
        _q("MPD"),
        {
            f"{{{ns_xsi}}}schemaLocation": (
                "urn:mpeg:dash:schema:mpd:2011 DASH-MPD.xsd"
            ),
            "profiles": "urn:mpeg:dash:profile:isoff-live:2011",
            "type": "static",
            "mediaPresentationDuration": iso_duration(presentation_seconds),
            "maxSegmentDuration": iso_duration(max_segment),
            "minBufferTime": iso_duration(SEGMENT_SECONDS * 2),
        },
    )
    period = ET.SubElement(root, _q("Period"), {"id": "0", "start": "PT0S"})

    video_set = ET.SubElement(
        period,
        _q("AdaptationSet"),
        {
            "id": "0",
            "contentType": "video",
            "mimeType": "video/mp4",
            "segmentAlignment": "true",
            "startWithSAP": "1",
        },
    )
    frame_rate = video_tracks[0][1].adaptation_attrs.get("frameRate")
    if frame_rate:
        video_set.set("frameRate", frame_rate)
    for r, track in video_tracks:
        rep = track.representation
        media_files = segment_paths(out_dir, r.name, len(track.timeline.entries))
        attrs = {
            "id": r.name,
            "codecs": rep.get("codecs", ""),
            "bandwidth": str(
                measured_bandwidth(media_files, track.timeline.durations_seconds)
            ),
            "width": str(r.width),
            "height": str(r.height),
            "sar": "1:1",
        }
        rep_el = ET.SubElement(video_set, _q("Representation"), attrs)
        template = _segment_template(track)
        template.set("initialization", f"init-{r.name}.m4s")
        template.set("media", f"chunk-{r.name}-$Number%05d$.m4s")
        rep_el.append(template)

    audio_set = ET.SubElement(
        period,
        _q("AdaptationSet"),
        {
            "id": "1",
            "contentType": "audio",
            "mimeType": "audio/mp4",
            "segmentAlignment": "true",
            "startWithSAP": "1",
            "lang": audio_track.adaptation_attrs.get("lang", "und"),
        },
    )
    audio_files = segment_paths(out_dir, "audio", len(audio_track.timeline.entries))
    audio_rep = ET.SubElement(
        audio_set,
        _q("Representation"),
        {
            "id": "audio",
            "codecs": audio_track.representation.get("codecs", "mp4a.40.2"),
            "bandwidth": str(
                measured_bandwidth(audio_files, audio_track.timeline.durations_seconds)
            ),
            "audioSamplingRate": audio_track.representation.get(
                "audioSamplingRate", str(AUDIO_SAMPLE_RATE)
            ),
        },
    )
    if audio_track.audio_channel_config is not None:
        audio_rep.append(audio_track.audio_channel_config)
    template = _segment_template(audio_track)
    template.set("initialization", "init-audio.m4s")
    template.set("media", "chunk-audio-$Number%05d$.m4s")
    audio_rep.append(template)

    ET.indent(root, space="  ")
    path = out_dir / MANIFEST_NAME
    ET.ElementTree(root).write(path, encoding="utf-8", xml_declaration=True)
    return path


def segment_paths(out_dir: Path, track: str, count: int) -> list[Path]:
    return [out_dir / f"chunk-{track}-{n:05d}.m4s" for n in range(1, count + 1)]


# --- index -------------------------------------------------------------------


def track_index(
    out_dir: Path, track: str, timeline: Timeline, start_number: int
) -> dict[str, Any]:
    init = out_dir / f"init-{track}.m4s"
    segments = []
    for offset, path in enumerate(segment_paths(out_dir, track, len(timeline.entries))):
        if not path.is_file():
            raise PackagingError(f"expected segment is missing: {path}")
        segments.append(
            {
                "number": start_number + offset,
                "path": path.name,
                "bytes": os.path.getsize(path),
                "start_seconds": round(timeline.starts_seconds[offset], 6),
                "duration_seconds": round(timeline.durations_seconds[offset], 6),
            }
        )
    return {
        "init": {"path": init.name, "bytes": os.path.getsize(init)},
        "segments": segments,
    }


def check_alignment(tracks: list[tuple[Rendition, ParsedTrack]]) -> None:
    reference = tracks[0][1].timeline
    for r, track in tracks[1:]:
        a = [
            round(x, 3)
            for x in reference.starts_seconds + [sum(reference.durations_seconds)]
        ]
        b_tl = track.timeline
        b = [round(x, 3) for x in b_tl.starts_seconds + [sum(b_tl.durations_seconds)]]
        if a != b:
            raise PackagingError(
                f"segment boundaries of {r.name} do not match {tracks[0][0].name}"
            )


# --- entry point -------------------------------------------------------------


def package(
    source: Path,
    out_dir: Path,
    title: Title,
    *,
    force: bool = False,
) -> Path:
    tools = find_tools()
    info = inspect_source(tools, source)

    if out_dir.exists() and any(out_dir.iterdir()):
        if not force:
            raise PackagingError(
                f"{out_dir} is not empty; pass --force to replace its contents"
            )
        shutil.rmtree(out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)

    video_tracks: list[tuple[Rendition, ParsedTrack]] = []
    for r in LADDER:
        run(dash_video_command(tools, source, out_dir, r))
        video_tracks.append((r, parse_single_track_mpd(out_dir / f"{r.name}.mpd")))
    run(dash_audio_command(tools, source, out_dir))
    audio_track = parse_single_track_mpd(out_dir / "audio.mpd")
    run(progressive_command(tools, source, out_dir))

    check_alignment(video_tracks)
    video_seconds = max(sum(t.timeline.durations_seconds) for _, t in video_tracks)
    audio_seconds = sum(audio_track.timeline.durations_seconds)
    presentation = max(video_seconds, audio_seconds)

    manifest = write_manifest(out_dir, video_tracks, audio_track, presentation)

    start_number = int(video_tracks[0][1].template_attrs.get("startNumber", "1"))
    representations: list[dict[str, Any]] = []
    for r, track in video_tracks:
        entry: dict[str, Any] = {
            "id": r.name,
            "content_type": "video",
            "codecs": track.representation.get("codecs", ""),
            "width": r.width,
            "height": r.height,
            "target_bitrate_kbps": r.bitrate_kbps,
        }
        entry.update(track_index(out_dir, r.name, track.timeline, start_number))
        representations.append(entry)
    audio_entry: dict[str, Any] = {
        "id": "audio",
        "content_type": "audio",
        "codecs": audio_track.representation.get("codecs", ""),
        "sample_rate": int(
            audio_track.representation.get("audioSamplingRate", AUDIO_SAMPLE_RATE)
        ),
        "channels": 2,
        "target_bitrate_kbps": AUDIO_BITRATE_KBPS,
    }
    audio_entry.update(
        track_index(
            out_dir,
            "audio",
            audio_track.timeline,
            int(audio_track.template_attrs.get("startNumber", "1")),
        )
    )
    representations.append(audio_entry)

    progressive = out_dir / PROGRESSIVE_NAME
    progressive_info = probe(tools, progressive)
    p_video = next(
        s for s in progressive_info["streams"] if s.get("codec_type") == "video"
    )

    index = {
        "schema_version": INDEX_SCHEMA_VERSION,
        "title": title.to_dict(),
        "source": {
            "file": source.name,
            "sha256": sha256_file(source),
            "bytes": os.path.getsize(source),
            "duration_seconds": round(info.duration_seconds, 6),
            "width": info.width,
            "height": info.height,
            "frame_rate": info.frame_rate,
            "video_codec": info.video_codec,
            "audio_codec": info.audio_codec,
            "audio_channels": info.audio_channels,
        },
        "packaging": {
            "ffmpeg_version": ffmpeg_version(tools),
            "segment_duration_seconds": SEGMENT_SECONDS,
            "commands": [
                " ".join(_quote(arg) for arg in cmd)
                for cmd in documented_commands(source.name, ".")
            ],
            "video": {
                "codec": "libx264",
                "profile": "high",
                "pixel_format": "yuv420p",
                "preset": X264_PRESET,
                "rate_control": "average bitrate with maxrate 1.07x and bufsize 1.5x",
                "keyframes": (
                    f"forced every {SEGMENT_SECONDS} s, scene-cut keyframes disabled"
                ),
                "renditions": [
                    {
                        "id": r.name,
                        "width": r.width,
                        "height": r.height,
                        "bitrate_kbps": r.bitrate_kbps,
                    }
                    for r in LADDER
                ],
            },
            "audio": {
                "codec": "aac",
                "bitrate_kbps": AUDIO_BITRATE_KBPS,
                "channels": 2,
                "sample_rate": AUDIO_SAMPLE_RATE,
            },
        },
        "duration_seconds": round(presentation, 6),
        "manifest": {"path": manifest.name, "bytes": os.path.getsize(manifest)},
        "representations": representations,
        "progressive": {
            "path": progressive.name,
            "bytes": os.path.getsize(progressive),
            "rendition": PROGRESSIVE_RENDITION,
            "width": int(p_video["width"]),
            "height": int(p_video["height"]),
            "duration_seconds": round(
                float(progressive_info["format"].get("duration", 0.0)), 6
            ),
        },
    }
    index_path = out_dir / INDEX_NAME
    index_path.write_text(json.dumps(index, indent=2) + "\n", encoding="utf-8")

    for r in LADDER:
        (out_dir / f"{r.name}.mpd").unlink()
    (out_dir / "audio.mpd").unlink()
    return index_path


def _quote(arg: str) -> str:
    if arg and all(c.isalnum() or c in "-_./:=+," for c in arg):
        return arg
    return "'" + arg.replace("'", "'\\''") + "'"
