# Media packaging

This directory packages the v1 catalog as aligned MPEG-DASH encodes with a
byte-size index and a progressive MP4 fallback. Every playback policy uses the
same packaged files.

Catalog titles, sources, and licenses are listed in
[`src/bufferless_media/catalog.json`](src/bufferless_media/catalog.json) and
[docs/MEDIA_CREDITS.md](../docs/MEDIA_CREDITS.md).

## Requirements

- Python 3.12 (see `.python-version`)
- FFmpeg and ffprobe with `libx264` and the native AAC encoder

The pipeline was developed and tested with FFmpeg 7.1.6 (Debian package
`7.1.6-0+deb13u1`). CI installs FFmpeg from the Ubuntu 24.04 packages. The
FFmpeg version used for each title is recorded in its `segments.json`. Output
bytes can differ between FFmpeg or x264 versions, so package the whole catalog
with one FFmpeg build.

```bash
python3 -m venv .venv
. .venv/bin/activate
pip install -e "./media/[dev]"
```

## Packaging a title

Download the source listed by `python -m bufferless_media list`. For Big Buck
Bunny:

```bash
mkdir -p /tmp/bbb && cd /tmp/bbb
curl -LO https://download.blender.org/peach/bigbuckbunny_movies/big_buck_bunny_720p_h264.mov.zip
unzip big_buck_bunny_720p_h264.mov.zip
cd -
python -m bufferless_media package \
  --title big-buck-bunny \
  --source /tmp/bbb/big_buck_bunny_720p_h264.mov \
  --output-dir media/out/big-buck-bunny
```

`--output-dir` defaults to `media/out/<title>`. The command refuses to write
into a directory that is not empty unless `--force` is passed. `media/out/`
is gitignored; packaged video is not committed.

## Output

```
manifest.mpd          combined DASH manifest
segments.json         byte-size index and packaging metadata
progressive.mp4       720p H.264 + AAC fallback with faststart
init-360p.m4s         video init segments, one per tier
init-480p.m4s
init-720p.m4s
init-audio.m4s
chunk-360p-00001.m4s  video media segments, numbered from 1
chunk-480p-00001.m4s
chunk-720p-00001.m4s
chunk-audio-00001.m4s
```

## Encode settings

| Tier  | Size     | Video bitrate | maxrate | bufsize |
| ----- | -------- | ------------- | ------- | ------- |
| 360p  | 640x360  | 800 kbps      | 856k    | 1200k   |
| 480p  | 854x480  | 1400 kbps     | 1498k   | 2100k   |
| 720p  | 1280x720 | 2800 kbps     | 2996k   | 4200k   |
| audio | stereo   | 128 kbps AAC  |         |         |

Video is H.264 High profile, yuv420p, x264 preset `medium`. Keyframes are
forced every 2 seconds (`-force_key_frames expr:gte(t,n_forced*2)`) and
scene-cut keyframes are disabled (`-sc_threshold 0`), so every tier has a
keyframe at the same timestamps and the DASH muxer cuts segments on those
keyframes. Segments are about 2 seconds; the last segment can be shorter.
Each frame is scaled to fit the tier, padded if the source aspect ratio
differs, and tagged with square pixels.

Audio is the first audio stream of the source, encoded as AAC-LC, stereo,
48 kHz. The 5.1 track of Big Buck Bunny is downmixed to stereo.

The progressive fallback uses the 720p video settings and the same audio
settings, with `-movflags +faststart`.

## FFmpeg commands

The pipeline runs one DASH packaging pass per video tier and one for audio,
then builds the manifest and index from those outputs. Run
`python -m bufferless_media commands` to print the exact argument lists. For
Big Buck Bunny, with output written to the current directory:

```bash
ffmpeg -hide_banner -nostdin -loglevel error -y -i big_buck_bunny_720p_h264.mov -map 0:v:0 \
  -vf scale=w=640:h=360:force_original_aspect_ratio=decrease:force_divisible_by=2,pad=640:360:(ow-iw)/2:(oh-ih)/2,setsar=1 \
  -c:v libx264 -preset medium -profile:v high -pix_fmt yuv420p -b:v 800k -maxrate 856k -bufsize 1200k \
  -sc_threshold 0 -force_key_frames expr:gte(t,n_forced*2) \
  -f dash -seg_duration 2 -use_template 1 -use_timeline 1 \
  -init_seg_name init-360p.m4s -media_seg_name 'chunk-360p-$Number%05d$.m4s' 360p.mpd

ffmpeg -hide_banner -nostdin -loglevel error -y -i big_buck_bunny_720p_h264.mov -map 0:v:0 \
  -vf scale=w=854:h=480:force_original_aspect_ratio=decrease:force_divisible_by=2,pad=854:480:(ow-iw)/2:(oh-ih)/2,setsar=1 \
  -c:v libx264 -preset medium -profile:v high -pix_fmt yuv420p -b:v 1400k -maxrate 1498k -bufsize 2100k \
  -sc_threshold 0 -force_key_frames expr:gte(t,n_forced*2) \
  -f dash -seg_duration 2 -use_template 1 -use_timeline 1 \
  -init_seg_name init-480p.m4s -media_seg_name 'chunk-480p-$Number%05d$.m4s' 480p.mpd

ffmpeg -hide_banner -nostdin -loglevel error -y -i big_buck_bunny_720p_h264.mov -map 0:v:0 \
  -vf scale=w=1280:h=720:force_original_aspect_ratio=decrease:force_divisible_by=2,pad=1280:720:(ow-iw)/2:(oh-ih)/2,setsar=1 \
  -c:v libx264 -preset medium -profile:v high -pix_fmt yuv420p -b:v 2800k -maxrate 2996k -bufsize 4200k \
  -sc_threshold 0 -force_key_frames expr:gte(t,n_forced*2) \
  -f dash -seg_duration 2 -use_template 1 -use_timeline 1 \
  -init_seg_name init-720p.m4s -media_seg_name 'chunk-720p-$Number%05d$.m4s' 720p.mpd

ffmpeg -hide_banner -nostdin -loglevel error -y -i big_buck_bunny_720p_h264.mov -map 0:a:0 -vn \
  -c:a aac -b:a 128k -ac 2 -ar 48000 \
  -f dash -seg_duration 2 -use_template 1 -use_timeline 1 \
  -init_seg_name init-audio.m4s -media_seg_name 'chunk-audio-$Number%05d$.m4s' audio.mpd

ffmpeg -hide_banner -nostdin -loglevel error -y -i big_buck_bunny_720p_h264.mov -map 0:v:0 -map 0:a:0 -sn -dn \
  -vf scale=w=1280:h=720:force_original_aspect_ratio=decrease:force_divisible_by=2,pad=1280:720:(ow-iw)/2:(oh-ih)/2,setsar=1 \
  -c:v libx264 -preset medium -profile:v high -pix_fmt yuv420p -b:v 2800k -maxrate 2996k -bufsize 4200k \
  -sc_threshold 0 -force_key_frames expr:gte(t,n_forced*2) \
  -c:a aac -b:a 128k -ac 2 -ar 48000 -movflags +faststart -write_tmcd 0 -map_chapters -1 progressive.mp4
```

The tiers are packaged separately because the FFmpeg DASH muxer rejects an
adaptation set whose streams have different picture aspect ratios, and
854x480 has a picture aspect ratio of 427:240 rather than 16:9. Packaging each
tier on its own and merging the manifests avoids that check without changing
the 480p frame size. The merged `manifest.mpd` puts the three video tiers in
one adaptation set so the player can switch between them, and the audio track
in a second adaptation set. Each representation's `bandwidth` is the measured
average over its media segments. The per-tier manifests (`360p.mpd`,
`480p.mpd`, `720p.mpd`, `audio.mpd`) are removed after the merge.

## segments.json

`schema_version` is `1`. Paths are relative to the directory that holds
`segments.json`.

| Field                          | Meaning                                                                              |
| ------------------------------ | ------------------------------------------------------------------------------------ |
| `schema_version`               | Index schema version, currently 1                                                    |
| `title`                        | Catalog id, title, year, copyright, attribution, license, source URLs                |
| `source`                       | Source file name, SHA-256, size, duration, and stream details                        |
| `packaging.ffmpeg_version`     | FFmpeg version that produced the files                                               |
| `packaging.commands`           | FFmpeg commands that were run, with the source file name                             |
| `packaging.video`, `.audio`    | Codec and rate settings                                                              |
| `duration_seconds`             | Presentation duration written to the manifest                                        |
| `manifest`                     | Manifest path and size in bytes                                                      |
| `representations`              | One entry per tier (`360p`, `480p`, `720p`) and one for `audio`                      |
| `representations[].init`       | Init segment path and size in bytes                                                  |
| `representations[].segments[]` | `number`, `path`, `bytes` (actual size on disk), `start_seconds`, `duration_seconds` |
| `progressive`                  | Fallback MP4 path, size in bytes, rendition, dimensions, and duration                |

Segment durations come from the `SegmentTimeline` of each track. The
controller uses `bytes` to know how large the next segment of each tier is
before requesting it.

## Checks

```bash
ruff format --check media
ruff check media
mypy media
pytest media
```

The tests package a 9.3 second synthetic clip (`testsrc2` and `sine`) and
check the manifest, keyframe alignment, segment durations, index byte sizes,
and the progressive fallback.
