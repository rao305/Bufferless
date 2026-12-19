# ADR 0003: Browser inference runtime

- Status: Accepted
- Date: 2026-12-19

## Context

The model is a small MLP that predicts download time. The original product sketch used ONNX Runtime Web on CPU/WASM. That runtime is about 3.8 MB gzipped, which is too heavy for this model and for a page whose first playback must not wait on inference.

## Decision

Run inference with a hand-written TypeScript MLP. Export weights from PyTorch and require Python-to-TypeScript parity tests on fixed inputs. Keep ONNX export as an interchange and verification artifact, not as the browser runtime.

## Consequences

- Browser bundle size and decision latency are measured against the TypeScript path.
- Weights, normalization statistics, and the feature schema are versioned together.
- A failed parity check blocks shipping a model artifact.
