# ADR 0001: Positioning

- Status: Accepted
- Date: 2026-12-19

## Context

Bufferless is a public video player that uses a small model to decide when to change quality on an unstable connection. The research question is whether a learned estimate of the next chunk's download time can reduce freezing without making the video noticeably worse or slower to start.

## Decision

Bufferless is openly a browser-native, reproducible take on transmission-time prediction as studied by Yan et al. in Puffer/Fugu (NSDI 2020). The product comparison is policy A (stock dash.js) versus policy C (learned estimates). Policy B versus policy C isolates the machine-learning contribution: both use the same controller, and only the download-time estimate changes.

## Consequences

- Documentation and reports must describe Bufferless as a reproducible browser implementation of that prediction idea, not as a new congestion-control protocol or a Wi-Fi optimizer.
- Benchmarks must keep A, B, and C separately selectable.
- Claims about ML require B vs C evidence, not only A vs C.
