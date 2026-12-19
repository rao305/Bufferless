# ADR 0009: Telemetry endpoint

- Status: Accepted
- Date: 2026-12-19

## Context

The product sketch allowed an optional consented telemetry endpoint. v1 needs a public player, lab, and benchmark without a collection backend.

## Decision

Defer the telemetry endpoint until after v1. v1 is fully static plus release config. Watching does not require telemetry consent. Local benchmark logs stay on the machine that ran the experiment.

## Consequences

- Shadow mode and the A/B pilot wait until after v1 unless a later decision adds a collection path.
- The watch page must keep working when logs cannot be delivered.
- No telemetry secrets or endpoints are part of the v1 deploy.
