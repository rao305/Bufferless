# ADR 0002: dash.js pin and custom quality rules

- Status: Accepted
- Date: 2026-12-19

## Context

The player uses dash.js for MPEG-DASH playback. Custom quality rules do not override built-in rules; when several rules propose a bitrate, the lowest bitrate wins. An unpinned player or a mixed rule set would make A/B/C comparisons invalid.

## Decision

- Pin dash.js at exactly 5.3.0.
- Register the custom rule with `addABRCustomRule('qualitySwitchRules', ...)` before `initialize`.
- For policies B and C, set the built-in `throughputRule`, `bolaRule`, `insufficientBufferRule`, and `switchHistoryRule` to `active: false`.
- Keep `abandonRequestsRule` identical across A, B, and C, and log its setting.

## Consequences

- The lockfile and player startup path must enforce the 5.3.0 pin.
- Policy A leaves stock dash.js unchanged.
- Any dash.js upgrade requires a new decision and a re-check of custom-rule behavior.
