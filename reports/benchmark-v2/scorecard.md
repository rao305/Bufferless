# Bufferless Controlled A/B/C Benchmark Scorecard

> **Evidence Scope — Controlled Network Replay**: All numbers in this report come from controlled network replay (local userspace pacing proxy + desktop Chromium). They are not real-network shadow testing or live viewer A/B evidence.

Generated at: `2026-12-19T16:31:33.382Z`

## Frozen Gate Verdict (Holdout)

- **Verdict**: **FAIL** (evaluated on `holdout`; gates frozen at `2026-12-19T15:59:16.918Z`)
- **Recommendation**: One or more frozen benchmark gates failed. Do not enable Policy C for public playback; keep publicDefaultPolicy as Policy A and mlEnabled as false.

| Gate                                                           | Threshold                                            | Actual                                   | Result |
| -------------------------------------------------------------- | ---------------------------------------------------- | ---------------------------------------- | ------ |
| Policy C stall-time reduction vs Policy A on unstable scripts  | >= 15.0% reduction                                   | -42.6% (173.10s -> 246.91s)              | FAIL   |
| Policy C stall time vs Policy B (ML delta) on unstable scripts | Policy C total stall < Policy B total stall          | 225.50s (B) vs 246.91s (C), delta 21.41s | FAIL   |
| Policy C time-weighted video bitrate vs Policy A (all scripts) | >= -5.0%                                             | +12.5% (1424 -> 1602 kbps)               | PASS   |
| Policy C p95 startup delay vs Policy A (all scripts)           | <= +250 ms                                           | -7 ms (1238 -> 1230 ms)                  | PASS   |
| Policy C completion rate vs Policy A (all scripts)             | Policy C completion rate >= Policy A completion rate | 100.0% (A) vs 100.0% (C)                 | PASS   |

## Development Gate Check (Dev)

- **Verdict**: **FAIL** (evaluated on `dev`; gates frozen at `2026-12-19T15:59:16.918Z`)
- **Recommendation**: One or more frozen benchmark gates failed. Do not enable Policy C for public playback; keep publicDefaultPolicy as Policy A and mlEnabled as false.

| Gate                                                           | Threshold                                            | Actual                                   | Result |
| -------------------------------------------------------------- | ---------------------------------------------------- | ---------------------------------------- | ------ |
| Policy C stall-time reduction vs Policy A on unstable scripts  | >= 15.0% reduction                                   | -56.5% (85.64s -> 134.03s)               | FAIL   |
| Policy C stall time vs Policy B (ML delta) on unstable scripts | Policy C total stall < Policy B total stall          | 111.64s (B) vs 134.03s (C), delta 22.39s | FAIL   |
| Policy C time-weighted video bitrate vs Policy A (all scripts) | >= -5.0%                                             | +14.9% (1401 -> 1610 kbps)               | PASS   |
| Policy C p95 startup delay vs Policy A (all scripts)           | <= +250 ms                                           | +1 ms (1179 -> 1180 ms)                  | PASS   |
| Policy C completion rate vs Policy A (all scripts)             | Policy C completion rate >= Policy A completion rate | 100.0% (A) vs 100.0% (C)                 | PASS   |

## Holdout Evaluation (`holdout`)

- **Independent traces**: 32 (128 total runs across 4 arms; clips: big-buck-bunny, sintel; seeds: 203, 204)
- **Training seed separation**: excluded `lab-v1` seeds [1, 2, 3, 4, 5, 6]
- **Provenance**: commit `0b45c5aca73ab8f17efacad178838ac0b5ffd006`, Chromium `157.0.8103.78`, model `mlp-v2`, weights SHA-256 `7117b76d753c5fad...`
- **Media `segments.json` SHA-256**: big-buck-bunny=ae4c986f68f5..., sintel=0b6ed289fd5c...

### Unstable Set (outage, recovery, sharp-cliff, volatile-cellular, deep-congestion, bursty-mobile)

| Arm    | Runs (Done/Fail) | Total Stall (s) | Rebuffer % | Stall s/min | Stalls | Bitrate (kbps) | Switches (/min) | Startup p50 / p95 (ms) | Tier Minutes (360p / 480p / 720p) |
| ------ | ---------------: | --------------: | ---------: | ----------: | -----: | -------------: | --------------: | ---------------------: | --------------------------------: |
| a      |        24 (24/0) |          173.10 |     12.16% |        8.31 |     45 |           1301 |      145 (6.96) |             423 / 1010 |                9.78 / 7.69 / 3.35 |
| b      |        24 (24/0) |          225.50 |     15.85% |       11.30 |     54 |           1421 |      137 (6.86) |             417 / 1015 |               12.24 / 1.50 / 6.21 |
| c      |        24 (24/0) |          246.91 |     17.35% |       12.60 |     58 |           1548 |      175 (8.93) |              416 / 999 |               10.78 / 1.38 / 7.44 |
| lowest |        24 (24/0) |           49.71 |      3.49% |        2.17 |     10 |            778 |        0 (0.00) |             427 / 1015 |               22.89 / 0.00 / 0.00 |

| Comparison           | Traces | Mean Stall Delta (ms)        | Relative Stall Reduction        | Bitrate Delta (kbps)      | Relative Bitrate Change         | Startup Delta (ms)   |
| -------------------- | -----: | ---------------------------- | ------------------------------- | ------------------------- | ------------------------------- | -------------------- |
| A vs C (product)     |     24 | +3075 [95% CI: +2155, +4114] | -42.6% [95% CI: -65.2%, -26.7%] | +232 [95% CI: +161, +301] | +18.3% [95% CI: +12.6%, +24.8%] | -5 [95% CI: -9, -1]  |
| B vs C (ML delta)    |     24 | +892 [95% CI: -328, +2205]   | -9.5% [95% CI: -27.9%, 3.2%]    | +128 [95% CI: +51, +207]  | +9.3% [95% CI: +3.3%, +16.4%]   | -3 [95% CI: -9, +2]  |
| A vs Lowest (sanity) |     24 | -5141 [95% CI: -6832, -3310] | 71.3% [95% CI: 51.4%, 92.0%]    | -486 [95% CI: -672, -318] | -38.4% [95% CI: -46.5%, -28.7%] | +5 [95% CI: -1, +12] |

### All Scripts (steady-fast, steady-constrained, outage, recovery, sharp-cliff, volatile-cellular, deep-congestion, bursty-mobile)

| Arm    | Runs (Done/Fail) | Total Stall (s) | Rebuffer % | Stall s/min | Stalls | Bitrate (kbps) | Switches (/min) | Startup p50 / p95 (ms) | Tier Minutes (360p / 480p / 720p) |
| ------ | ---------------: | --------------: | ---------: | ----------: | -----: | -------------: | --------------: | ---------------------: | --------------------------------: |
| a      |        32 (32/0) |          173.10 |      9.12% |        6.02 |     45 |           1424 |      173 (6.02) |             279 / 1238 |               13.35 / 8.19 / 7.20 |
| b      |        32 (32/0) |          225.50 |     11.89% |        8.09 |     54 |           1527 |      187 (6.71) |             289 / 1248 |              15.24 / 2.54 / 10.09 |
| c      |        32 (32/0) |          246.91 |     13.02% |        8.98 |     58 |           1602 |      201 (7.31) |             285 / 1230 |              14.51 / 1.72 / 11.28 |
| lowest |        32 (32/0) |           49.71 |      2.62% |        1.61 |     10 |            778 |        0 (0.00) |             300 / 1253 |               30.79 / 0.00 / 0.00 |

| Comparison           | Traces | Mean Stall Delta (ms)        | Relative Stall Reduction        | Bitrate Delta (kbps)      | Relative Bitrate Change         | Startup Delta (ms)   |
| -------------------- | -----: | ---------------------------- | ------------------------------- | ------------------------- | ------------------------------- | -------------------- |
| A vs C (product)     |     32 | +2307 [95% CI: +1477, +3241] | -42.6% [95% CI: -65.5%, -26.5%] | +170 [95% CI: +108, +236] | +12.3% [95% CI: +7.4%, +17.9%]  | +2 [95% CI: -4, +10] |
| B vs C (ML delta)    |     32 | +669 [95% CI: -260, +1705]   | -9.5% [95% CI: -27.8%, 3.4%]    | +81 [95% CI: +17, +150]   | +5.5% [95% CI: +1.2%, +10.8%]   | -0 [95% CI: -7, +7]  |
| A vs Lowest (sanity) |     32 | -3856 [95% CI: -5419, -2366] | 71.3% [95% CI: 51.4%, 92.5%]    | -605 [95% CI: -834, -388] | -43.8% [95% CI: -51.8%, -33.4%] | +9 [95% CI: +2, +17] |

### Model & Policy Diagnostics (All Scripts)

| Arm | Decisions | Predictions | p50 MAE (ms) | p50 MedAE (ms) | p90 Pinball (ms) | p90 Coverage | Fallback Rate | Inference p50 / p95 / max (ms) |
| --- | --------: | ----------: | -----------: | -------------: | ---------------: | -----------: | ------------: | -----------------------------: |
| b   |      1252 |        1143 |        731.3 |          422.9 |              N/A |          N/A |         0.00% |                            N/A |
| c   |      1215 |        1137 |        499.5 |          211.7 |            321.0 |        71.7% |         4.12% |    0.00 / 0.10 / 1.00 (n=3645) |

### Per-Script Breakdown (Total Stall s / Time-Weighted Bitrate kbps)

| Script             | Traces | Policy A           | Policy B           | Policy C           | Lowest            |
| ------------------ | -----: | ------------------ | ------------------ | ------------------ | ----------------- |
| steady-fast        |      4 | 0.00s / 2633 kbps  | 0.00s / 2630 kbps  | 0.00s / 2631 kbps  | 0.00s / 778 kbps  |
| steady-constrained |      4 | 0.00s / 851 kbps   | 0.00s / 948 kbps   | 0.00s / 828 kbps   | 0.00s / 778 kbps  |
| outage             |      4 | 0.00s / 2210 kbps  | 0.00s / 2352 kbps  | 0.00s / 2391 kbps  | 0.00s / 778 kbps  |
| recovery           |      4 | 0.00s / 1306 kbps  | 11.83s / 1660 kbps | 13.01s / 1665 kbps | 0.00s / 778 kbps  |
| sharp-cliff        |      4 | 40.81s / 1204 kbps | 64.38s / 1454 kbps | 61.26s / 1568 kbps | 0.00s / 778 kbps  |
| volatile-cellular  |      4 | 30.63s / 998 kbps  | 40.35s / 891 kbps  | 43.15s / 1129 kbps | 0.00s / 778 kbps  |
| deep-congestion    |      4 | 63.81s / 835 kbps  | 71.45s / 780 kbps  | 69.35s / 802 kbps  | 49.71s / 778 kbps |
| bursty-mobile      |      4 | 37.85s / 1025 kbps | 37.49s / 1063 kbps | 60.14s / 1410 kbps | 0.00s / 778 kbps  |

### Failures

No run failures recorded in this split.

## Development Evaluation (`dev`)

- **Independent traces**: 16 (64 total runs across 4 arms; clips: big-buck-bunny, sintel; seeds: 102)
- **Training seed separation**: excluded `lab-v1` seeds [1, 2, 3, 4, 5, 6]
- **Provenance**: commit `ee08ec6a5122f725ac60afe7ac94262faa967cbe`, Chromium `157.0.8103.78`, model `mlp-v2`, weights SHA-256 `7117b76d753c5fad...`
- **Media `segments.json` SHA-256**: big-buck-bunny=ae4c986f68f5..., sintel=0b6ed289fd5c...

### Unstable Set (outage, recovery, sharp-cliff, volatile-cellular, deep-congestion, bursty-mobile)

| Arm    | Runs (Done/Fail) | Total Stall (s) | Rebuffer % | Stall s/min | Stalls | Bitrate (kbps) | Switches (/min) | Startup p50 / p95 (ms) | Tier Minutes (360p / 480p / 720p) |
| ------ | ---------------: | --------------: | ---------: | ----------: | -----: | -------------: | --------------: | ---------------------: | --------------------------------: |
| a      |        12 (12/0) |           85.64 |     12.04% |        8.21 |     25 |           1275 |       73 (7.00) |              435 / 994 |                5.07 / 3.81 / 1.55 |
| b      |        12 (12/0) |          111.64 |     15.69% |       11.17 |     28 |           1403 |       78 (7.80) |              430 / 989 |                5.79 / 1.38 / 2.83 |
| c      |        12 (12/0) |          134.03 |     18.84% |       13.93 |     29 |           1564 |       87 (9.04) |              427 / 984 |                5.08 / 0.87 / 3.67 |
| lowest |        12 (12/0) |           25.94 |      3.65% |        2.27 |      5 |            778 |        0 (0.00) |              448 / 999 |               11.43 / 0.00 / 0.00 |

| Comparison           | Traces | Mean Stall Delta (ms)        | Relative Stall Reduction         | Bitrate Delta (kbps)      | Relative Bitrate Change         | Startup Delta (ms)   |
| -------------------- | -----: | ---------------------------- | -------------------------------- | ------------------------- | ------------------------------- | -------------------- |
| A vs C (product)     |     12 | +4033 [95% CI: +1999, +6078] | -56.5% [95% CI: -121.2%, -23.7%] | +265 [95% CI: +171, +357] | +21.4% [95% CI: +14.4%, +30.1%] | -6 [95% CI: -15, +3] |
| B vs C (ML delta)    |     12 | +1866 [95% CI: +390, +3628]  | -20.1% [95% CI: -44.9%, -3.6%]   | +162 [95% CI: +42, +291]  | +12.0% [95% CI: +2.9%, +25.0%]  | -3 [95% CI: -9, +2]  |
| A vs Lowest (sanity) |     12 | -4975 [95% CI: -7414, -2545] | 69.7% [95% CI: 44.3%, 100.0%]    | -464 [95% CI: -693, -263] | -37.4% [95% CI: -47.4%, -25.3%] | +7 [95% CI: -3, +15] |

### All Scripts (steady-fast, steady-constrained, outage, recovery, sharp-cliff, volatile-cellular, deep-congestion, bursty-mobile)

| Arm    | Runs (Done/Fail) | Total Stall (s) | Rebuffer % | Stall s/min | Stalls | Bitrate (kbps) | Switches (/min) | Startup p50 / p95 (ms) | Tier Minutes (360p / 480p / 720p) |
| ------ | ---------------: | --------------: | ---------: | ----------: | -----: | -------------: | --------------: | ---------------------: | --------------------------------: |
| a      |        16 (16/0) |           85.64 |      9.03% |        5.95 |     25 |           1401 |       83 (5.77) |             289 / 1179 |                6.96 / 3.95 / 3.47 |
| b      |        16 (16/0) |          111.64 |     11.77% |        8.00 |     28 |           1504 |      100 (7.17) |             319 / 1179 |                7.49 / 1.71 / 4.75 |
| c      |        16 (16/0) |          134.03 |     14.13% |        9.87 |     29 |           1610 |       93 (6.85) |             298 / 1180 |                7.05 / 0.93 / 5.60 |
| lowest |        16 (16/0) |           25.94 |      2.73% |        1.69 |      5 |            778 |        0 (0.00) |             311 / 1186 |               15.38 / 0.00 / 0.00 |

| Comparison           | Traces | Mean Stall Delta (ms)        | Relative Stall Reduction         | Bitrate Delta (kbps)      | Relative Bitrate Change         | Startup Delta (ms)   |
| -------------------- | -----: | ---------------------------- | -------------------------------- | ------------------------- | ------------------------------- | -------------------- |
| A vs C (product)     |     16 | +3024 [95% CI: +1383, +4685] | -56.5% [95% CI: -123.1%, -23.5%] | +196 [95% CI: +106, +290] | +14.4% [95% CI: +7.6%, +23.4%]  | -2 [95% CI: -10, +7] |
| B vs C (ML delta)    |     16 | +1400 [95% CI: +257, +2767]  | -20.1% [95% CI: -46.8%, -3.5%]   | +112 [95% CI: +16, +217]  | +7.7% [95% CI: +1.2%, +17.7%]   | -4 [95% CI: -10, +2] |
| A vs Lowest (sanity) |     16 | -3731 [95% CI: -6043, -1768] | 69.7% [95% CI: 44.6%, 100.0%]    | -585 [95% CI: -909, -310] | -42.9% [95% CI: -53.4%, -29.3%] | +8 [95% CI: -1, +17] |

### Model & Policy Diagnostics (All Scripts)

| Arm | Decisions | Predictions | p50 MAE (ms) | p50 MedAE (ms) | p90 Pinball (ms) | p90 Coverage | Fallback Rate | Inference p50 / p95 / max (ms) |
| --- | --------: | ----------: | -----------: | -------------: | ---------------: | -----------: | ------------: | -----------------------------: |
| b   |       636 |         581 |        749.8 |          572.6 |              N/A |          N/A |         0.00% |                            N/A |
| c   |       616 |         577 |        492.0 |          148.7 |            321.9 |        68.8% |         4.38% |    0.00 / 0.10 / 0.50 (n=1848) |

### Per-Script Breakdown (Total Stall s / Time-Weighted Bitrate kbps)

| Script             | Traces | Policy A           | Policy B           | Policy C           | Lowest            |
| ------------------ | -----: | ------------------ | ------------------ | ------------------ | ----------------- |
| steady-fast        |      2 | 0.00s / 2635 kbps  | 0.00s / 2635 kbps  | 0.00s / 2634 kbps  | 0.00s / 778 kbps  |
| steady-constrained |      2 | 0.00s / 818 kbps   | 0.00s / 873 kbps   | 0.00s / 794 kbps   | 0.00s / 778 kbps  |
| outage             |      2 | 0.00s / 2030 kbps  | 0.00s / 2298 kbps  | 0.00s / 2313 kbps  | 0.00s / 778 kbps  |
| recovery           |      2 | 0.00s / 1317 kbps  | 5.58s / 1701 kbps  | 7.62s / 1705 kbps  | 0.00s / 778 kbps  |
| sharp-cliff        |      2 | 23.85s / 1268 kbps | 30.91s / 1340 kbps | 30.88s / 1485 kbps | 0.00s / 778 kbps  |
| volatile-cellular  |      2 | 12.58s / 968 kbps  | 19.39s / 879 kbps  | 30.13s / 1275 kbps | 0.00s / 778 kbps  |
| deep-congestion    |      2 | 36.14s / 843 kbps  | 37.82s / 777 kbps  | 37.15s / 832 kbps  | 25.94s / 778 kbps |
| bursty-mobile      |      2 | 13.07s / 1026 kbps | 17.94s / 1078 kbps | 28.25s / 1422 kbps | 0.00s / 778 kbps  |

### Failures

No run failures recorded in this split.

## Reproducibility

Regenerate this scorecard from the saved inputs:

```bash
pnpm --filter @bufferless/lab scorecard -- --dir reports/benchmark-v2
```
