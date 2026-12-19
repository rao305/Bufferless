# ADR 0004: Network lab

- Status: Accepted
- Date: 2026-12-19

## Context

A fair policy comparison needs a repeatable network. The lab must not interfere with real Wi-Fi. Chrome DevTools throttling is convenient for development and is not a benchmark instrument.

## Decision

- Use a userspace pacing proxy, in Node or Go, with one shared token-bucket budget per run across audio and video.
- Drive runs with named, versioned, seeded network scripts.
- Use Chrome DevTools throttling only during development, never as the benchmark.
- Treat mahimahi as an optional cross-check.

## Consequences

- Benchmark commands must go through the pacing proxy.
- Script verification uses known-size transfers and checks the shared audio/video budget.
- Reports record script name, version, and seed.
