# ADR 0010: Delivery priority

- Status: Accepted
- Date: 2026-12-19

## Context

The spec includes a public player, controlled comparison, shadow testing, and a live pilot. Doing those in the wrong order would produce claims the evidence cannot support.

## Decision

Ship the controlled benchmark and side-by-side replay first. Shadow mode and the A/B pilot come later. Deploy stock playback as soon as the watch page and media path work. Enable experimental public playback only after the model earns its place.

## Consequences

- Roadmap milestones follow that order.
- Compare and Results pages show real recorded runs or an explicit unrun state.
- A losing or unreliable model stays out of public quality selection.
