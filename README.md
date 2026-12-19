# Bufferless

Bufferless is a browser-native video player research project. The question is whether a learned estimate of the next chunk's download time can reduce freezing on an unstable connection without making the video noticeably worse or slower to start.

The site is meant to work as a normal player if the model is unavailable or does not help. Bufferless does not improve the Wi-Fi itself.

This repository currently has the project layout, CI, docs, and the media packaging pipeline. There is no public player, trained model, or benchmark result yet.

## Status

| Area                                 | Status                                        |
| ------------------------------------ | --------------------------------------------- |
| Watch, Compare, Results pages        | Not implemented                               |
| Stock dash.js playback               | Not implemented                               |
| Media packaging                      | Pipeline implemented; catalog not published   |
| Network lab                          | Not implemented                               |
| Model training and browser inference | Not implemented                               |
| Controlled benchmark                 | Not run                                       |
| Shadow mode and A/B pilot            | Deferred until after the controlled benchmark |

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

python3 -m venv .venv
. .venv/bin/activate
pip install -e "./ml/[dev]" -e "./media/[dev]"
pytest ml
pytest media
```

Packaging a catalog title is documented in [media/README.md](media/README.md) and needs FFmpeg. Playback, the benchmark command, and rollback steps will be documented when those paths exist. Until then, `pnpm test`, `pytest ml`, and `pytest media` are the local checks.

## Supported browsers

Desktop Chromium is the first target. No browser is labeled ML-supported. Adaptive playback on iPhone needs iOS 17.1 or later with ManagedMediaSource. Where adaptive playback is unsupported, the product will serve progressive MP4 and label it as standard playback. Real-device checks are still outstanding.

## Media rights

The planned catalog is Big Buck Bunny, Sintel, and Tears of Steel, © Blender Foundation, licensed CC BY 3.0. See [docs/MEDIA_CREDITS.md](docs/MEDIA_CREDITS.md). The packaged files are not committed to this repository.

## Documentation

- [Product spec](docs/SPEC.md)
- [Architecture](docs/architecture.md)
- [Decisions](docs/decisions/README.md)
- [Roadmap](ROADMAP.md)
- [Contributing](CONTRIBUTING.md)
- [Engineering policy](AGENTS.md)

## License

Code is MIT licensed. See [LICENSE](LICENSE). Media remains under its own licenses.
