# Bufferless: production MVP

Build Bufferless, a public video player that uses a small machine learning model to decide when to lower or raise video quality on an unstable connection. The viewer opens a link, presses Play, and watches a real video. No install or account. The portfolio question is: can a learned estimate of the next chunk’s download time reduce freezing without making the video noticeably worse or slower to start?

Bufferless does not improve the Wi-Fi itself or predict an outage with no warning. It uses recent download behavior to make a better decision with the seconds of video already buffered. If the model is unavailable or does not help, the site still works as a normal video player.

## Product experience

- Watch: A small catalog of owned or redistributable videos. Ship familiar player controls, captions where available, Auto quality, and a Standard playback option. Show current quality and seconds buffered. On supported browsers, offer an optional inspector showing what the model predicted, what quality the controller chose, and how long that download actually took. Do not require telemetry consent to watch.
- Compare: Let visitors select a repeatable scenario such as a gradual slowdown, oscillating bandwidth, or a brief outage. Show synchronized replays of two browser runs recorded under the same network script, with Stock and Bufferless clearly labeled. Plot buffer, quality, download predictions, and stalls. The traces and charts must come from real benchmark runs. Don’t play two competing live streams over the visitor’s connection and call that a fair test.
- Results: Show aggregate results and individual runs, including failures. Separate controlled network replay, real-network shadow testing, and live A/B results. If an experiment hasn’t been run, say so instead of filling in sample numbers.
- Scope: Video on demand only. No YouTube integration, Chrome extension, accounts, uploads, live streaming, ads, or DRM. Start with desktop Chromium. Verify Chrome on Android and Safari on an actual iPhone before labeling those browsers ML-supported. Where adaptive playback is unsupported, serve a standard progressive MP4 and label it as standard playback.

## Stack and architecture

- Web: TypeScript, Vite, dash.js, HTML video, and a lightweight chart library. Use Playwright for browser tests and Vitest for deterministic controller and instrumentation tests. Pin the dash.js version and verify its custom quality-rule integration against that version.
- Video: FFmpeg packages H.264 video and AAC audio as MPEG-DASH with aligned keyframes and roughly two-second segments. Start with 360p, 480p, and 720p and one audio track. Publish a manifest and an index mapping each video segment and quality tier to its actual byte size. Use the exact same encodes across policies. Serve media and a progressive MP4 fallback from object storage behind HTTPS/CDN.
- ML: Python and PyTorch for training; export a small ONNX artifact. Run inference locally using ONNX Runtime Web on CPU/WASM in a web worker. Ship normalization stats with the model and version the input schema. No GPU or per-viewer inference server. The model is not on the critical path for first playback.
- Backend: Keep the app static except for an optional endpoint for consented telemetry and a small release config that can disable ML. Deploy immutable, versioned asset URLs, cache media segments, and keep the release config short-lived so rollback doesn’t require redeploying the site.
- Repo: Keep the player, media packaging, network lab, training/export, and experiment reports separate. Pin dependencies and document the local startup path, supported browsers, media rights, benchmark command, and rollback procedure.

Data flow: CDN → DASH player → completed download history + playable buffer → forecast → quality controller → next segment request. Playback and evaluation events feed a local benchmark log, or the optional telemetry endpoint if the viewer consents.

## Build the player and instrument it

Start with stock dash.js on one owned clip. Measure player events before adding a model. Record attempt-to-first-frame time, stall start/end, played duration, current quality, quality changes, download request/completion times, bytes, failure, and abandonment. Explicitly distinguish startup, user pause, seek, backgrounded playback, and rebuffering. Tag a download with run ID, segment and representation IDs, policy/model version, requested bytes, and the prediction made before the request. Don’t treat an aborted request as a zero-duration download.

Add the model path through an isolated quality-controller adapter. The stock policy remains untouched and independently selectable. If the worker crashes, the model is stale, the deadline is missed, or inputs are invalid, fall back to standard playback. Don’t block a video request waiting on an inference result. Test that disabling the model still starts, seeks, reconnects, and plays to completion.

## Train the predictor and connect it to playback

The model predicts download time, not a quality label. Use a small MLP that takes the candidate chunk’s byte size, recent completed transfer sizes and durations, recent throughput and variability, and flags for history length and age. Produce a median and a conservative 90th-percentile time estimate in milliseconds. Train with quantile loss; check actual coverage on a separate calibration set. Use only information available at the decision time. No future network values, trace identifiers as shortcuts, or post-download inputs.

Collect development labels from real downloads in the lab: the target is elapsed request-to-completion time for the segment and size actually requested. Run separate development sweeps across quality tiers so the dataset isn’t limited to the choices one policy happened to make. Keep errors and timeouts in the playback evaluation. If using public research data, record its limitations: a download log collected under one player’s decisions is not a counterfactual trace for every other player.

At each decision, compare the conservative download estimate for each available quality with playable buffer minus a safety margin. Choose the highest tier that fits while limiting rapid upward switches. If none fits, choose the lowest supported tier and record why. Start conservatively until there is enough history. The inspector should be able to say: “Chose 480p because the estimated time for 720p was longer than the available buffer,” then show the observed result for the 480p request. Never display the unrequested 720p outcome as a measurement.

Validate Python-to-browser predictions on fixed inputs. Version the weights and feature schema together. Measure browser decision latency and bundle size on the devices you claim to support. Start with a provisional 20 ms p95 decision-path budget and test deadline fallback. If the ONNX runtime overhead is too large for the model, consider exporting the small network as weights for a lightweight TypeScript implementation and require the same parity checks.

## Make the comparison reproducible

Build a local proxy or lab origin that paces traffic for only the test player. Do not interfere with real Wi-Fi. Use named, versioned network scripts: steady fast, steady constrained, gradual slowdown, repeated dips, outage, and recovery. Verify the script with known-size transfers and check that simultaneous audio/video requests share the run’s bandwidth budget. Run the browser variants separately with the same clip, media host, starting buffer, cache policy, and trace start event. Save the exact inputs and all run outputs.

Compare three policies:
A. Stock dash.js, unchanged.
B. Our controller using an ordinary recent-throughput estimate.
C. The exact same controller using the learned download-time estimate.

A vs. C shows whether the product improved. B vs. C isolates what the ML added. Include a lowest-quality-only run as a sanity check, not the primary baseline. Split by entire network trace or session before creating samples; never randomly split adjacent chunks from the same run. Freeze the test manifest before final evaluation. Use the same video catalog across policies and report repeatability across runs.

Report:
- Playback: stalled seconds per minute played after startup, time to first frame, startup failures and exits, time-weighted quality, minutes per tier, switching, and delivered bytes.
- Model: median absolute download-time error, 90th-percentile calibration, inference p50/p95, and fallback rate.
- Evidence: number of independent traces, devices and minutes, absolute differences, uncertainty across paired traces, and failure cases. Do not count individual chunks as independent viewers.

A proposed benchmark target is at least 15% less stall time than stock on a predefined unstable test set, improvement over B, no more than 5% lower time-weighted bitrate across identical encodes, and no more than 250 ms worse p95 startup. Show quality-tier distribution and absolute stall seconds so a tiny denominator or a resolution drop can’t hide behind the percentage. Set the final gates on development data before touching the holdout. Publish the result even if the model loses; do not put a losing or unreliable model in charge of public playback.

## Deploy and prove it on real connections

Deploy stock playback first. Verify HTTPS media delivery, seeks, cache headers, codec support, audio/video alignment, and error handling on real desktop and mobile browsers. Automated Chromium tests are not proof the player works on iPhone. Make the public watch page usable even when logs can’t be delivered, and verify the fallback when the model or media assets fail.

Then run the model in shadow mode with opted-in testers on ordinary connections. The stock player still chooses quality. Compare the model’s prediction to actual download time for the chunks stock requested. Shadow mode validates forecast accuracy and runtime overhead; it cannot show whether the model would prevent stalls.

Only after the controlled benchmark and shadow checks pass, run a small opt-in A/B pilot. Assign eligible viewers randomly and consistently to stock or Bufferless, initially giving the model a small share. Use the same clips, encodes and CDN. Keep the standard override and a global kill switch. Disable the model if startup or playback errors regress. Collect only technical events, coarse device/browser information and a random pilot identifier. Set a short retention policy, cap payload sizes, and do not collect names, browsing history or raw IPs in experiment telemetry. Report pilot sample size and uncertainty; don’t call a few testers a production win.

## End goal

Deliver one public link with a working player, an honest side-by-side replay, and a reproducible benchmark report tied to a code version and model artifact. Another developer should be able to clone the repo, play the same video locally, run a network scenario, and regenerate the scorecard. The launch should be useful even if the model isn’t ready: ship standard playback and the comparison lab, and only enable the experimental mode when it earns its place.
