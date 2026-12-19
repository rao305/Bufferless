# Opt-In Live A/B Pilot Protocol

The live A/B pilot framework in `player/src/pilot/pilot.ts` is kept **disabled by default** (`pilot.enabled: false` in `player/public/release-config.json`). It must not be enabled without passing controlled benchmark gates, passing shadow-mode checks, and explicit maintainer approval.

## Assignment & Safety Controls

1. **Preconditions**:
   - `release-config.json` has `killSwitch: false`, `mlEnabled: true`, and `pilot.enabled: true`.
   - Controlled benchmark gates (`minBenchmarkPassed`) and shadow-mode checks (`minShadowPassed`) have passed.
2. **Weighted consistent assignment**:
   - Each browser generates an anonymous random `pilotId` (`crypto.randomUUID()`) stored locally under `bufferless:pilot-id`.
   - Deterministic 32-bit FNV-1a bucketing assigns eligible sessions consistently to `stock` or `ml`, weighted toward stock initially (default `mlShare: 0.1` = 10% ML / 90% stock).
3. **Immediate overrides**:
   - **Standard playback override**: Selecting Standard playback immediately forces stock/progressive playback.
   - **Global kill switch**: Setting `killSwitch: true` in `release-config.json` disables ML globally within the 60-second config TTL without redeploying the app.
4. **Error-rate guardrail**:
   - `PilotErrorGuardrail` tracks session attempts, startup failures, and playback errors. If the error rate exceeds `errorGuardrailMaxRate` (default `0.05`), ML assignment automatically trips off for the session.

## Privacy & Telemetry Policy (Deferred Until Post-v1 Approval)

If a telemetry endpoint is approved later, `validatePilotEvent()` enforces:

- **Allowed fields only**: `schemaVersion`, anonymous `pilotId`, `arm`, `clipId`, coarse `browserFamily` (`desktop-chromium`, `android-chrome`, `iphone-safari`, `other`), and numeric playback metrics (`startupDelayMs`, `rebufferCount`, `rebufferDurationMs`, `playedDurationMs`, `qualitySwitchCount`, `playbackErrors`).
- **Strictly rejected fields**: names, emails, raw IPs, browsing history, page URLs/referrers, raw User-Agent strings, cookies, and auth tokens.
- **Payload size cap**: Maximum 4,096 bytes per event.
- **Retention policy**: Raw technical pilot events must be retained for no more than 30 days and aggregated with sample sizes, confidence intervals/uncertainty, and failure counts before publication.
