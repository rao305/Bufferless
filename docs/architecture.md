# Architecture

Bufferless is a static browser player plus offline media, lab, training, and reporting tools. This document describes the intended system. The current repository has the project layout, CI, docs, and a stock dash.js watch page. Packaging, pacing, training, and the public deployment are not implemented yet.

## Separation of concerns

| Area                   | Path       | Role                                                                                       |
| ---------------------- | ---------- | ------------------------------------------------------------------------------------------ |
| Player / web app       | `player/`  | Watch, Compare, and Results pages; dash.js playback; instrumentation; TypeScript inference |
| Media packaging        | `media/`   | FFmpeg DASH ladders, progressive MP4 fallback, byte-size index                             |
| Network lab            | `lab/`     | Userspace pacing proxy and named, versioned, seeded scripts                                |
| ML training and export | `ml/`      | Dataset handling, PyTorch training, weight export, ONNX verification artifact              |
| Experiment reports     | `reports/` | Scorecards tied to code, model, scripts, and seeds                                         |
| Docs and decisions     | `docs/`    | Spec, architecture, ADRs, media credits                                                    |

## Intended data flow

```
CDN / media host
    -> DASH player
    -> completed download history + playable buffer
    -> forecast
    -> quality controller
    -> next segment request
```

Playback and evaluation events feed a local benchmark log. v1 has no telemetry endpoint.

At decision time the controller may use only information already observed: recent completed transfers, the playable buffer, and the candidate chunk sizes. It must not use future network values, trace identifiers as shortcuts, or post-download inputs.

## Policies

- **A.** Stock dash.js, unchanged.
- **B.** Bufferless controller with an ordinary recent-throughput estimate.
- **C.** The same controller with the learned download-time estimate.

A vs C asks whether the product improved. B vs C isolates the model.

If the worker crashes, the model is stale, the deadline is missed, or inputs are invalid, playback falls back to the standard path. A video request is never blocked waiting on inference.

## Runtime and hosting

- App: TypeScript, Vite, dash.js 5.3.0, HTML video.
- Inference: hand-written TypeScript MLP with PyTorch-exported weights.
- Training: Python and PyTorch; ONNX kept for verification.
- Hosting: Cloudflare Pages for the app, R2 for media.
- v1 backend: static assets plus short-TTL release config.

## Evaluation classes

Reports keep these separate:

1. Controlled network replay in the lab.
2. Real-network shadow testing.
3. Live A/B results.

If a class has not been run, the report says so.

## Current implementation status

Implemented now:

- Repository layout, pinned toolchains, CI, and contribution workflow.
- A TypeScript package that typechecks, tests, and builds.
- A Python package that lints, typechecks, and tests.
- A watch page in `player/` with stock dash.js 5.3.0, an Auto quality and
  Standard playback selector, a quality and buffer readout, and progressive MP4
  fallback when adaptive playback is unsupported.
- The MPEG-DASH media packaging pipeline in `media/`.
- The network lab in `lab/`: a loopback pacing proxy with one shared token
  bucket per run and six named, versioned, seeded network scripts.
- Lab download trace collection in `lab/`, which records real segment
  downloads per quality tier, and dataset loading, validation, and
  trace-level splitting in `ml/`.

Not implemented:

- Model training, browser inference, benchmark runs, deployment, shadow mode, and the A/B pilot.
