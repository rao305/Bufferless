# Browser and Mobile Support Matrix

Bufferless starts with desktop Chromium for stock adaptive playback and enforces honest support labels across all platforms.

## Current Support Matrix

| Browser / Platform          | Adaptive DASH                                        | ML-Supported Label  | Notes                                                                                                                                                                                                                                   |
| --------------------------- | ---------------------------------------------------- | ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Desktop Chromium**        | Verified (stock via MSE)                             | Not labeled (gated) | Verified in automated Playwright tests and local desktop runs. Policy C stays gated behind benchmark and pilot approval.                                                                                                                |
| **Android Chrome**          | Unverified                                           | Unlabeled           | Requires a recorded real-device check before any support or ML claim.                                                                                                                                                                   |
| **iPhone Safari**           | Verified (stock via ManagedMediaSource on iOS 17.1+) | Not labeled (gated) | Verified on iPhone 17 Pro (iOS 27.2.1, Safari) on `https://bufferless.pages.dev`: Auto/Adaptive DASH playback ran smoothly; Standard (`progressive.mp4`) fallback played with minor jank. Below iOS 17.1 falls back to progressive MP4. |
| **Other browsers / no MSE** | Fallback only                                        | Never ML-supported  | Serves `progressive.mp4` labeled **"Standard playback (progressive MP4 fallback)"**.                                                                                                                                                    |

## Runtime Capability Rules

- `detectPlaybackCapability()` in `player/src/browser/support.ts` inspects `MediaSource` / `ManagedMediaSource` and applies an explicit iOS version guard (`iOS >= 17.1`).
- On iOS versions below 17.1 or any browser lacking MSE / `ManagedMediaSource`, playback automatically falls back to `progressive.mp4` and labels the mode **"Standard playback (progressive MP4 fallback)"**.
- Automated Chromium tests do not qualify mobile browsers for an ML-supported label.

## Real-Device Verification Log

Recorded real-device checks on the deployed HTTPS site. A recorded playback check does not qualify a browser for an ML-supported label.

| Date       | Device & OS                | Browser & Version   | Adaptive DASH Playback                  | Seek & A/V Sync         | Progressive Fallback              | ML Worker Overhead     | Verified By |
| ---------- | -------------------------- | ------------------- | --------------------------------------- | ----------------------- | --------------------------------- | ---------------------- | ----------- |
| _Pending_  | _Android device_           | _Android Chrome_    | _Not yet run_                           | _Not yet run_           | _Not yet run_                     | _Not yet run_          | _Pending_   |
| 2026-12-19 | iPhone 17 Pro (iOS 27.2.1) | Safari (iOS 27.2.1) | Smooth (Auto/Adaptive DASH), both clips | Not separately reported | Played with minor jank (Standard) | Not measured on device | rao305      |
