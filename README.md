# Bufferless

Bufferless is a browser-native video player research project. The question is whether a learned estimate of the next chunk's download time can reduce freezing on an unstable connection without making the video noticeably worse or slower to start.

The site is meant to work as a normal player if the model is unavailable or does not help. Bufferless does not improve the Wi-Fi itself.

This repository currently has the project layout, CI, docs, the media packaging pipeline, a watch page supporting Policies A, B, and C with playback logging and an optional decision inspector, the network lab pacing proxy, and the `mlp-v1` training and browser inference stack. There is no deployed site or controlled benchmark result yet.

## Status

| Area                                 | Status                                             |
| ------------------------------------ | -------------------------------------------------- |
| Watch page                           | Stock dash.js 5.3.0 player for one clip            |
| Compare, Results pages               | Not implemented                                    |
| Stock dash.js playback               | Implemented locally, not deployed                  |
| Media packaging                      | Pipeline implemented; catalog not published        |
| Network lab                          | Pacing proxy, six network scripts, trace collector |
| Model training and browser inference | Trained `mlp-v1` + Web Worker runtime + Policy C   |
| Controlled benchmark                 | Not run                                            |
| Shadow mode and A/B pilot            | Deferred until after the controlled benchmark      |

If an experiment has not been run, this project does not publish sample numbers.

## Layout

```
player/     Web app and playback
media/      DASH packaging and byte-size index
lab/        Userspace pacing proxy and network scripts
ml/         Training, export, and evaluation
reports/    Experiment scorecards
docs/       Spec, architecture, decisions, media credits
```

## Requirements

- Node.js 22 (see `.nvmrc`)
- pnpm 10.33.4
- Python 3.12 (see `.python-version`)

## Local startup

```bash
pnpm install
pnpm test
pnpm build

# Browser tests for the watch page (desktop Chromium, needs packaged media)
pnpm --filter @bufferless/player test:e2e

python3 -m venv .venv
. .venv/bin/activate
pip install -e "./ml/[dev]" -e "./media/[dev]"
pytest ml
pytest media
```

### Watch page

Packaging a catalog title is documented in [media/README.md](media/README.md) and needs FFmpeg.
The watch page plays packaged media from a local directory served under `/media`.
Package a title first, or point `BUFFERLESS_MEDIA_DIR` at a directory that already contains
`big-buck-bunny/manifest.mpd` and `big-buck-bunny/progressive.mp4`.

```bash
export BUFFERLESS_MEDIA_DIR=/path/to/packaged-media
pnpm --filter @bufferless/player dev
```

Then open the URL printed by Vite. `VITE_MEDIA_BASE_URL` changes the media base URL
(default `/media`), for example to a media host.

To serve the production build locally:

```bash
pnpm build
pnpm --filter @bufferless/player preview
```

### Release config and ML rollback

Public playback stays on Policy A (stock dash.js) until the controlled benchmark
gates pass. ML activation is controlled globally by `player/public/release-config.json`
(served at `/release-config.json` with `cache: "no-store"`):

```json
{
  "publicDefaultPolicy": "a",
  "mlEnabled": false,
  "killSwitch": false
}
```

- Default state: `mlEnabled: false` and `publicDefaultPolicy: "a"`. Default visits
  and `?policy=c` stay on Policy A and never load the inference worker or `weights.json`.
- Local benchmark / dev override: pass `?policy=c&ml=1` when `killSwitch` is `false`.
- Immediate rollback / kill switch: set `"killSwitch": true` (hard-disables ML
  globally, even if `?ml=1` is passed) or set `"mlEnabled": false` and
  `"publicDefaultPolicy": "a"` in `/release-config.json`, then redeploy or replace
  the static file. Playback continues on stock dash.js without reloading code.

### Network lab

```bash
pnpm --filter @bufferless/lab build
node lab/dist/cli.js --media-dir /path/to/packaged-media --script steady-constrained
```

See [lab/README.md](lab/README.md) for scripts, run control, and verification.

### Lab download traces

```bash
pnpm --filter @bufferless/lab collect -- \
  --media-dir /workspace/bufferless-media-out \
  --out-dir /workspace/bufferless-data/lab-v1

python -m bufferless_ml.dataset /workspace/bufferless-data/lab-v1
```

The collector sweeps each video tier separately across the six scripts and
several seeds, fetching each video segment together with its audio segment.
It writes a versioned dataset with one row per request. See
[lab/README.md](lab/README.md#collecting-download-traces) for the format and
[ml/README.md](ml/README.md#lab-download-datasets) for validation and splits.

The benchmark command and rollback steps will be documented when those paths exist.

## Supported browsers

Desktop Chromium is the first target. No browser is labeled ML-supported. Adaptive playback on iPhone needs iOS 17.1 or later with ManagedMediaSource. Where adaptive playback is unsupported, the product will serve progressive MP4 and label it as standard playback. Adaptive playback was verified on an iPhone 17 Pro (iOS 27.2.1, Safari); Android Chrome has not been checked on a real device yet. See [docs/browser-support.md](docs/browser-support.md).

## Media rights

The planned catalog is Big Buck Bunny, Sintel, and Tears of Steel, © Blender Foundation, licensed CC BY 3.0. See [docs/MEDIA_CREDITS.md](docs/MEDIA_CREDITS.md). The packaged files are not committed to this repository, and the watch page shows the Big Buck Bunny attribution.

## Documentation

- [Product spec](docs/SPEC.md)
- [Architecture](docs/architecture.md)
- [Decisions](docs/decisions/README.md)
- [Roadmap](ROADMAP.md)
- [Contributing](CONTRIBUTING.md)
- [Engineering policy](AGENTS.md)

## License

Code is MIT licensed. See [LICENSE](LICENSE). Media remains under its own licenses.
