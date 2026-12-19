# Roadmap

Milestones follow the product spec and the approved priority: controlled benchmark and side-by-side replay first; shadow mode and the A/B pilot later. Issue #1 is the current setup work and is not done until its pull request is reviewed and merged.

## M0: Project setup

Issue: #1

- Monorepo layout, pinned toolchains, CI, ADRs, contribution workflow, and this roadmap.

## M1: Stock player and instrumentation

Issues: #2, #3

- Stock dash.js 5.3.0 watch page for one catalog clip.
- Standard progressive MP4 path where adaptive playback is unsupported.
- Playback and download instrumentation with a local benchmark log.

## M2: Media packaging

Issue: #4

- Blender open movies packaged as aligned MPEG-DASH at 360p, 480p, and 720p, plus progressive MP4.
- Segment byte-size index and CC BY 3.0 attribution.

## M3: Network lab

Issue: #5

- Userspace pacing proxy with one shared audio/video budget per run.
- Named, versioned, seeded scripts, verified with known-size transfers.

## M4: Public stock deployment

Issues: #6, #15

- Cloudflare Pages app and R2 media.
- Desktop Chromium verification.
- Real-device checks before any mobile or ML support label.
- Watch page usable when logs cannot be delivered.

## M5: Throughput controller

Issue: #7

- Isolated quality-controller adapter.
- Policy B with a recent-throughput estimate.
- Approved dash.js rule configuration for custom policies.

## M6: Model training and inference

Issues: #8, #9, #10

- Lab-collected download dataset.
- Quantile MLP training, weight export, and ONNX verification artifact.
- Hand-written TypeScript inference with Python parity tests and fallback.

## M7: Learned controller

Issue: #11

- Policy C on the same controller as B.
- Optional inspector.
- Model disable path that still plays to completion.

## M8: Controlled benchmark and replay

Issues: #12, #13

- A/B/C benchmark under named network scripts.
- Published scorecard, including a loss if that is the result.
- Side-by-side replay from recorded runs.

## M9: Results reporting

Issue: #14

- Results page that separates experiment classes and shows unrun states honestly.

## M10: Shadow mode

Issue: #16

- Opt-in forecast evaluation on ordinary connections.
- Stock player remains in charge of quality.
- After v1 benchmark work; telemetry remains deferred until a later decision.

## M11: A/B pilot

Issue: #17

- Small opt-in pilot only after benchmark and shadow gates pass.
- Kill switch, standard override, and a report that includes sample size and uncertainty.

## Out of scope for v1

YouTube integration, Chrome extension, accounts, uploads, live streaming, ads, DRM, and a telemetry endpoint.
