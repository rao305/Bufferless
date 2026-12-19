# ADR 0008: Browser support

- Status: Accepted
- Date: 2026-12-19

## Context

Automated Chromium tests do not prove playback on phones. iOS adaptive playback depends on ManagedMediaSource, which needs iOS 17.1 or later.

## Decision

- Support desktop Chromium first.
- Require iOS 17.1+ ManagedMediaSource for adaptive playback on iPhone.
- Label nothing as ML-supported until it is verified on a real device.
- Where adaptive playback is unsupported, serve progressive MP4 and label it as standard playback.

## Consequences

- The watch page and README carry an explicit support matrix.
- Device claims require a recorded real-device check.
- CI Chromium tests are necessary and not sufficient for mobile or ML support labels.
