# ADR 0007: Training data

- Status: Accepted
- Date: 2026-12-19

## Context

The model predicts download time from information available at the decision. Labels must come from real completed downloads. A log collected under one player's choices is not a counterfactual trace for every other player.

## Decision

- v1 training data is lab-collected downloads only.
- Public traces such as FCC and Norway HSDPA are optional later, and only as network scripts, with their limitations documented.
- Development collection includes separate quality-tier sweeps.

## Consequences

- The training pipeline records dataset version, script identity, and seed.
- Splits are by entire trace or session.
- Public-trace results, if used, are labeled separately from lab-collected download labels.
