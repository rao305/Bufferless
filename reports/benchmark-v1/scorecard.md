# Bufferless Controlled A/B/C Benchmark Scorecard

> **Evidence Scope — Controlled Network Replay**: All numbers in this report come from controlled network replay (local userspace pacing proxy + desktop Chromium). They are not real-network shadow testing or live viewer A/B evidence.

Generated at: `2026-12-19T05:24:11.543Z`

## Frozen Gate Verdict (Holdout)

- **Verdict**: **FAIL** (evaluated on `holdout`; gates frozen at `2026-12-19T05:00:43.904Z`)
- **Recommendation**: One or more frozen benchmark gates failed. Do not enable Policy C for public playback; keep publicDefaultPolicy as Policy A and mlEnabled as false.

| Gate                                                           | Threshold                                            | Actual                                             | Result |
| -------------------------------------------------------------- | ---------------------------------------------------- | -------------------------------------------------- | ------ |
| Policy C stall-time reduction vs Policy A on unstable scripts  | >= 15.0% reduction                                   | N/A (Policy A had 0.00s stall; Policy C had 0.00s) | FAIL   |
| Policy C stall time vs Policy B (ML delta) on unstable scripts | Policy C total stall < Policy B total stall          | 0.04s (B) vs 0.00s (C), delta -0.04s               | PASS   |
| Policy C time-weighted video bitrate vs Policy A (all scripts) | >= -5.0%                                             | -8.4% (2046 -> 1875 kbps)                          | FAIL   |
| Policy C p95 startup delay vs Policy A (all scripts)           | <= +250 ms                                           | +1153 ms (2328 -> 3482 ms)                         | FAIL   |
| Policy C completion rate vs Policy A (all scripts)             | Policy C completion rate >= Policy A completion rate | 83.3% (A) vs 83.3% (C)                             | PASS   |

## Development Gate Check (Dev)

- **Verdict**: **FAIL** (evaluated on `dev`; gates frozen at `2026-12-19T05:00:43.904Z`)
- **Recommendation**: One or more frozen benchmark gates failed. Do not enable Policy C for public playback; keep publicDefaultPolicy as Policy A and mlEnabled as false.

| Gate                                                           | Threshold                                            | Actual                                             | Result |
| -------------------------------------------------------------- | ---------------------------------------------------- | -------------------------------------------------- | ------ |
| Policy C stall-time reduction vs Policy A on unstable scripts  | >= 15.0% reduction                                   | N/A (Policy A had 0.00s stall; Policy C had 0.00s) | FAIL   |
| Policy C stall time vs Policy B (ML delta) on unstable scripts | Policy C total stall < Policy B total stall          | 0.04s (B) vs 0.00s (C), delta -0.04s               | PASS   |
| Policy C time-weighted video bitrate vs Policy A (all scripts) | >= -5.0%                                             | -9.1% (2032 -> 1848 kbps)                          | FAIL   |
| Policy C p95 startup delay vs Policy A (all scripts)           | <= +250 ms                                           | +916 ms (1835 -> 2751 ms)                          | FAIL   |
| Policy C completion rate vs Policy A (all scripts)             | Policy C completion rate >= Policy A completion rate | 83.3% (A) vs 83.3% (C)                             | PASS   |

## Holdout Evaluation (`holdout`)

- **Independent traces**: 24 (96 total runs across 4 arms; clips: big-buck-bunny, sintel; seeds: 201, 202)
- **Training seed separation**: excluded `lab-v1` seeds [1, 2, 3, 4, 5, 6]
- **Provenance**: commit `41878fa1ce1da15ee1d0fe02802a1bcd2dd3a93c`, Chromium `157.0.8103.78`, model `mlp-v1`, weights SHA-256 `841d97f7a98ccc2f...`
- **Media `segments.json` SHA-256**: big-buck-bunny=ae4c986f68f5..., sintel=0b6ed289fd5c...

### Unstable Set (gradual-slowdown, repeated-dips, outage, recovery)

| Arm    | Runs (Done/Fail) | Total Stall (s) | Rebuffer % | Stall s/min | Stalls | Bitrate (kbps) | Switches (/min) | Startup p50 / p95 (ms) | Tier Minutes (360p / 480p / 720p) |
| ------ | ---------------: | --------------: | ---------: | ----------: | -----: | -------------: | --------------: | ---------------------: | --------------------------------: |
| a      |        16 (12/4) |            0.00 |      0.00% |        0.00 |      0 |           2228 |       67 (5.15) |             446 / 1219 |                1.24 / 2.80 / 8.98 |
| b      |        16 (12/4) |            0.04 |      0.01% |        0.00 |      1 |           2147 |       70 (5.41) |             679 / 1820 |                2.38 / 1.93 / 8.63 |
| c      |        16 (12/4) |            0.00 |      0.00% |        0.00 |      0 |           2006 |       48 (3.71) |             658 / 1835 |                3.88 / 1.11 / 7.94 |
| lowest |        16 (12/4) |            0.00 |      0.00% |        0.00 |      0 |            778 |        0 (0.00) |             451 / 1210 |               13.01 / 0.00 / 0.00 |

| Comparison           | Traces | Mean Stall Delta (ms) | Relative Stall Reduction        | Bitrate Delta (kbps)         | Relative Bitrate Change         | Startup Delta (ms)        |
| -------------------- | -----: | --------------------- | ------------------------------- | ---------------------------- | ------------------------------- | ------------------------- |
| A vs C (product)     |     16 | +0 [95% CI: +0, +0]   | N/A                             | -130 [95% CI: -336, +73]     | -6.3% [95% CI: -16.0%, +3.4%]   | +279 [95% CI: +195, +367] |
| B vs C (ML delta)    |     16 | -3 [95% CI: -8, +0]   | 100.0% [95% CI: 100.0%, 100.0%] | -113 [95% CI: -273, +30]     | -5.5% [95% CI: -13.2%, +1.8%]   | -0 [95% CI: -10, +10]     |
| A vs Lowest (sanity) |     16 | +0 [95% CI: +0, +0]   | N/A                             | -1279 [95% CI: -1524, -1017] | -62.2% [95% CI: -66.1%, -56.3%] | +30 [95% CI: +12, +50]    |

### All Scripts (steady-fast, steady-constrained, gradual-slowdown, repeated-dips, outage, recovery)

| Arm    | Runs (Done/Fail) | Total Stall (s) | Rebuffer % | Stall s/min | Stalls | Bitrate (kbps) | Switches (/min) | Startup p50 / p95 (ms) | Tier Minutes (360p / 480p / 720p) |
| ------ | ---------------: | --------------: | ---------: | ----------: | -----: | -------------: | --------------: | ---------------------: | --------------------------------: |
| a      |        24 (20/4) |            0.00 |      0.00% |        0.00 |      0 |           2046 |       99 (4.74) |             446 / 2328 |               4.87 / 3.19 / 12.82 |
| b      |        24 (20/4) |            0.04 |      0.00% |        0.00 |      1 |           2002 |      107 (5.16) |             623 / 3482 |               5.79 / 2.49 / 12.47 |
| c      |        24 (20/4) |            0.00 |      0.00% |        0.00 |      0 |           1875 |      112 (5.40) |             626 / 3482 |               6.90 / 2.85 / 11.00 |
| lowest |        24 (20/4) |            0.00 |      0.00% |        0.00 |      0 |            778 |        0 (0.00) |             451 / 2329 |               20.87 / 0.00 / 0.00 |

| Comparison           | Traces | Mean Stall Delta (ms) | Relative Stall Reduction        | Bitrate Delta (kbps)        | Relative Bitrate Change         | Startup Delta (ms)        |
| -------------------- | -----: | --------------------- | ------------------------------- | --------------------------- | ------------------------------- | ------------------------- |
| A vs C (product)     |     24 | +0 [95% CI: +0, +0]   | N/A                             | -116 [95% CI: -292, +50]    | -6.0% [95% CI: -13.8%, +2.3%]   | +310 [95% CI: +190, +457] |
| B vs C (ML delta)    |     24 | -2 [95% CI: -5, +0]   | 100.0% [95% CI: 100.0%, 100.0%] | -108 [95% CI: -254, +25]    | -5.6% [95% CI: -12.2%, +1.3%]   | -2 [95% CI: -12, +7]      |
| A vs Lowest (sanity) |     24 | +0 [95% CI: +0, +0]   | N/A                             | -1171 [95% CI: -1447, -890] | -60.1% [95% CI: -65.0%, -53.3%] | +20 [95% CI: +4, +36]     |

### Model & Policy Diagnostics (All Scripts)

| Arm | Decisions | Predictions | p50 MAE (ms) | p50 MedAE (ms) | p90 Pinball (ms) | p90 Coverage | Fallback Rate | Inference p50 / p95 / max (ms) |
| --- | --------: | ----------: | -----------: | -------------: | ---------------: | -----------: | ------------: | -----------------------------: |
| b   |      1017 |         939 |        234.6 |          101.1 |              N/A |          N/A |         0.00% |                            N/A |
| c   |       907 |         844 |       7310.6 |          125.2 |            900.1 |        78.6% |         3.97% |    0.00 / 0.10 / 0.60 (n=2721) |

### Per-Script Breakdown (Total Stall s / Time-Weighted Bitrate kbps)

| Script             | Traces | Policy A          | Policy B          | Policy C          | Lowest           |
| ------------------ | -----: | ----------------- | ----------------- | ----------------- | ---------------- |
| steady-fast        |      4 | 0.00s / 2633 kbps | 0.00s / 2632 kbps | 0.00s / 2269 kbps | 0.00s / 778 kbps |
| steady-constrained |      4 | 0.00s / 836 kbps  | 0.00s / 861 kbps  | 0.00s / 1021 kbps | 0.00s / 777 kbps |
| gradual-slowdown   |      4 | 0.00s / 2631 kbps | 0.00s / 2598 kbps | 0.00s / 2598 kbps | 0.00s / 778 kbps |
| repeated-dips      |      4 | 0.00s / 1970 kbps | 0.00s / 1655 kbps | 0.00s / 1500 kbps | 0.00s / 778 kbps |
| outage             |      4 | 0.00s / 2368 kbps | 0.00s / 2363 kbps | 0.00s / 2048 kbps | 0.00s / 778 kbps |
| recovery           |      4 | 0.00s / 1255 kbps | 0.04s / 1528 kbps | 0.00s / 1553 kbps | 0.00s / 777 kbps |

### Failures

| Run Key                                    | Trace                            | Arm    | Status           | Error                             |
| ------------------------------------------ | -------------------------------- | ------ | ---------------- | --------------------------------- |
| big-buck-bunny__recovery__seed-201__a      | big-buck-bunny:recovery:seed-201 | a      | playback_failure | MEDIA_ELEMENT_ERROR: Format error |
| big-buck-bunny__recovery__seed-201__b      | big-buck-bunny:recovery:seed-201 | b      | playback_failure | MEDIA_ELEMENT_ERROR: Format error |
| big-buck-bunny__recovery__seed-201__c      | big-buck-bunny:recovery:seed-201 | c      | playback_failure | MEDIA_ELEMENT_ERROR: Format error |
| big-buck-bunny__recovery__seed-201__lowest | big-buck-bunny:recovery:seed-201 | lowest | playback_failure | MEDIA_ELEMENT_ERROR: Format error |
| big-buck-bunny__recovery__seed-202__a      | big-buck-bunny:recovery:seed-202 | a      | playback_failure | MEDIA_ELEMENT_ERROR: Format error |
| big-buck-bunny__recovery__seed-202__b      | big-buck-bunny:recovery:seed-202 | b      | playback_failure | MEDIA_ELEMENT_ERROR: Format error |
| big-buck-bunny__recovery__seed-202__c      | big-buck-bunny:recovery:seed-202 | c      | playback_failure | MEDIA_ELEMENT_ERROR: Format error |
| big-buck-bunny__recovery__seed-202__lowest | big-buck-bunny:recovery:seed-202 | lowest | playback_failure | MEDIA_ELEMENT_ERROR: Format error |
| sintel__recovery__seed-201__a              | sintel:recovery:seed-201         | a      | playback_failure | MEDIA_ELEMENT_ERROR: Format error |
| sintel__recovery__seed-201__b              | sintel:recovery:seed-201         | b      | playback_failure | MEDIA_ELEMENT_ERROR: Format error |
| sintel__recovery__seed-201__c              | sintel:recovery:seed-201         | c      | playback_failure | MEDIA_ELEMENT_ERROR: Format error |
| sintel__recovery__seed-201__lowest         | sintel:recovery:seed-201         | lowest | playback_failure | MEDIA_ELEMENT_ERROR: Format error |
| sintel__recovery__seed-202__a              | sintel:recovery:seed-202         | a      | playback_failure | MEDIA_ELEMENT_ERROR: Format error |
| sintel__recovery__seed-202__b              | sintel:recovery:seed-202         | b      | playback_failure | MEDIA_ELEMENT_ERROR: Format error |
| sintel__recovery__seed-202__c              | sintel:recovery:seed-202         | c      | playback_failure | MEDIA_ELEMENT_ERROR: Format error |
| sintel__recovery__seed-202__lowest         | sintel:recovery:seed-202         | lowest | playback_failure | MEDIA_ELEMENT_ERROR: Format error |

## Development Evaluation (`dev`)

- **Independent traces**: 12 (48 total runs across 4 arms; clips: big-buck-bunny, sintel; seeds: 101)
- **Training seed separation**: excluded `lab-v1` seeds [1, 2, 3, 4, 5, 6]
- **Provenance**: commit `7105bba06c6d8b6bfd0ecd43c4e73ce120647042`, Chromium `157.0.8103.78`, model `mlp-v1`, weights SHA-256 `841d97f7a98ccc2f...`
- **Media `segments.json` SHA-256**: big-buck-bunny=ae4c986f68f5..., sintel=0b6ed289fd5c...

### Unstable Set (gradual-slowdown, repeated-dips, outage, recovery)

| Arm    | Runs (Done/Fail) | Total Stall (s) | Rebuffer % | Stall s/min | Stalls | Bitrate (kbps) | Switches (/min) | Startup p50 / p95 (ms) | Tier Minutes (360p / 480p / 720p) |
| ------ | ---------------: | --------------: | ---------: | ----------: | -----: | -------------: | --------------: | ---------------------: | --------------------------------: |
| a      |          8 (6/2) |            0.00 |      0.00% |        0.00 |      0 |           2185 |       38 (5.84) |             428 / 1079 |                0.65 / 1.57 / 4.29 |
| b      |          8 (6/2) |            0.04 |      0.01% |        0.01 |      1 |           2140 |       31 (5.02) |             849 / 1704 |                1.03 / 1.10 / 4.04 |
| c      |          8 (6/2) |            0.00 |      0.00% |        0.00 |      0 |           2011 |       24 (3.71) |             601 / 1666 |                1.91 / 0.58 / 3.98 |
| lowest |          8 (7/1) |            0.00 |      0.00% |        0.00 |      0 |            778 |        0 (0.00) |             448 / 1111 |                7.20 / 0.00 / 0.00 |

| Comparison           | Traces | Mean Stall Delta (ms) | Relative Stall Reduction        | Bitrate Delta (kbps)        | Relative Bitrate Change         | Startup Delta (ms)        |
| -------------------- | -----: | --------------------- | ------------------------------- | --------------------------- | ------------------------------- | ------------------------- |
| A vs C (product)     |      8 | +0 [95% CI: +0, +0]   | N/A                             | -82 [95% CI: -389, +179]    | -4.0% [95% CI: -17.9%, +10.1%]  | +261 [95% CI: +125, +413] |
| B vs C (ML delta)    |      8 | -6 [95% CI: -17, +0]  | 100.0% [95% CI: 100.0%, 100.0%] | -118 [95% CI: -375, +115]   | -5.6% [95% CI: -17.6%, +5.6%]   | -7 [95% CI: -29, +16]     |
| A vs Lowest (sanity) |      8 | +0 [95% CI: +0, +0]   | N/A                             | -1242 [95% CI: -1593, -848] | -61.5% [95% CI: -67.3%, -52.2%] | +23 [95% CI: +6, +40]     |

### All Scripts (steady-fast, steady-constrained, gradual-slowdown, repeated-dips, outage, recovery)

| Arm    | Runs (Done/Fail) | Total Stall (s) | Rebuffer % | Stall s/min | Stalls | Bitrate (kbps) | Switches (/min) | Startup p50 / p95 (ms) | Tier Minutes (360p / 480p / 720p) |
| ------ | ---------------: | --------------: | ---------: | ----------: | -----: | -------------: | --------------: | ---------------------: | --------------------------------: |
| a      |        12 (10/2) |            0.00 |      0.00% |        0.00 |      0 |           2032 |       48 (4.60) |             428 / 1835 |                2.24 / 1.98 / 6.22 |
| b      |        12 (10/2) |            0.04 |      0.01% |        0.00 |      1 |           1994 |       49 (4.86) |             849 / 2851 |                2.74 / 1.39 / 5.96 |
| c      |        12 (10/2) |            0.00 |      0.00% |        0.00 |      0 |           1848 |       56 (5.40) |             601 / 2751 |                3.92 / 0.96 / 5.50 |
| lowest |        12 (11/1) |            0.00 |      0.00% |        0.00 |      0 |            778 |        0 (0.00) |             448 / 1862 |               11.13 / 0.00 / 0.00 |

| Comparison           | Traces | Mean Stall Delta (ms) | Relative Stall Reduction        | Bitrate Delta (kbps)        | Relative Bitrate Change         | Startup Delta (ms)        |
| -------------------- | -----: | --------------------- | ------------------------------- | --------------------------- | ------------------------------- | ------------------------- |
| A vs C (product)     |     12 | +0 [95% CI: +0, +0]   | N/A                             | -122 [95% CI: -359, +97]    | -6.3% [95% CI: -17.0%, +4.9%]   | +302 [95% CI: +140, +517] |
| B vs C (ML delta)    |     12 | -4 [95% CI: -11, +0]  | 100.0% [95% CI: 100.0%, 100.0%] | -141 [95% CI: -353, +52]    | -7.1% [95% CI: -17.2%, +2.9%]   | -12 [95% CI: -32, +7]     |
| A vs Lowest (sanity) |     12 | +0 [95% CI: +0, +0]   | N/A                             | -1158 [95% CI: -1495, -753] | -59.8% [95% CI: -66.2%, -49.8%] | +14 [95% CI: +1, +28]     |

### Model & Policy Diagnostics (All Scripts)

| Arm | Decisions | Predictions | p50 MAE (ms) | p50 MedAE (ms) | p90 Pinball (ms) | p90 Coverage | Fallback Rate | Inference p50 / p95 / max (ms) |
| --- | --------: | ----------: | -----------: | -------------: | ---------------: | -----------: | ------------: | -----------------------------: |
| b   |       500 |         464 |        204.3 |           94.7 |              N/A |          N/A |         0.00% |                            N/A |
| c   |       460 |         428 |       7181.1 |          117.8 |            880.0 |        78.7% |         3.70% |    0.00 / 0.14 / 0.40 (n=1380) |

### Per-Script Breakdown (Total Stall s / Time-Weighted Bitrate kbps)

| Script             | Traces | Policy A          | Policy B          | Policy C          | Lowest           |
| ------------------ | -----: | ----------------- | ----------------- | ----------------- | ---------------- |
| steady-fast        |      2 | 0.00s / 2634 kbps | 0.00s / 2628 kbps | 0.00s / 2226 kbps | 0.00s / 778 kbps |
| steady-constrained |      2 | 0.00s / 900 kbps  | 0.00s / 863 kbps  | 0.00s / 902 kbps  | 0.00s / 777 kbps |
| gradual-slowdown   |      2 | 0.00s / 2630 kbps | 0.00s / 2602 kbps | 0.00s / 2602 kbps | 0.00s / 778 kbps |
| repeated-dips      |      2 | 0.00s / 1858 kbps | 0.00s / 1606 kbps | 0.00s / 1498 kbps | 0.00s / 778 kbps |
| outage             |      2 | 0.00s / 2339 kbps | 0.00s / 2237 kbps | 0.00s / 2048 kbps | 0.00s / 778 kbps |
| recovery           |      2 | 0.00s / 1250 kbps | 0.04s / 1950 kbps | 0.00s / 1602 kbps | 0.00s / 781 kbps |

### Failures

| Run Key                               | Trace                            | Arm    | Status           | Error                                                                 |
| ------------------------------------- | -------------------------------- | ------ | ---------------- | --------------------------------------------------------------------- |
| big-buck-bunny__recovery__seed-101__a | big-buck-bunny:recovery:seed-101 | a      | playback_failure | MEDIA_ELEMENT_ERROR: Format error                                     |
| big-buck-bunny__recovery__seed-101__b | big-buck-bunny:recovery:seed-101 | b      | playback_failure | MEDIA_ELEMENT_ERROR: Format error                                     |
| big-buck-bunny__recovery__seed-101__c | big-buck-bunny:recovery:seed-101 | c      | playback_failure | MEDIA_ELEMENT_ERROR: Format error                                     |
| sintel__recovery__seed-101__a         | sintel:recovery:seed-101         | a      | playback_failure | MEDIA_ELEMENT_ERROR: Format error                                     |
| sintel__recovery__seed-101__b         | sintel:recovery:seed-101         | b      | startup_failure  | Playback could not start.                                             |
| sintel__recovery__seed-101__c         | sintel:recovery:seed-101         | c      | playback_failure | MEDIA_ELEMENT_ERROR: Format error                                     |
| sintel__recovery__seed-101__lowest    | sintel:recovery:seed-101         | lowest | playback_failure | Adaptive playback failed, so the video switched to standard playback. |

## Reproducibility

Regenerate this scorecard from the saved inputs:

```bash
pnpm --filter @bufferless/lab scorecard -- --dir reports/benchmark-v1
```
