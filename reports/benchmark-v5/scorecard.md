# Bufferless Controlled A/B/C Benchmark Scorecard

> **Evidence Scope — Controlled Network Replay**: All numbers in this report come from controlled network replay (local userspace pacing proxy + desktop Chromium). They are not real-network shadow testing or live viewer A/B evidence.

Generated at: `2026-12-20T04:57:30.330Z`

## Frozen Gate Verdict (Holdout)

- **Verdict**: **PASS** (evaluated on `holdout`; gates frozen at `2026-12-20T03:16:52.283Z`)
- **Recommendation**: All frozen benchmark gates passed on controlled network replay. Keep publicDefaultPolicy as Policy A until real-network shadow testing is completed.

| Gate                                                           | Threshold                                            | Actual                                 | Result |
| -------------------------------------------------------------- | ---------------------------------------------------- | -------------------------------------- | ------ |
| Policy C stall-time reduction vs Policy A on unstable scripts  | >= 15.0% reduction                                   | 71.3% (180.07s -> 51.62s)              | PASS   |
| Policy C stall time vs Policy B (ML delta) on unstable scripts | Policy C total stall < Policy B total stall          | 53.27s (B) vs 51.62s (C), delta -1.65s | PASS   |
| Policy C time-weighted video bitrate vs Policy A (all scripts) | >= -5.0%                                             | -1.5% (1403 -> 1382 kbps)              | PASS   |
| Policy C p95 startup delay vs Policy A (all scripts)           | <= +250 ms                                           | -2 ms (1246 -> 1244 ms)                | PASS   |
| Policy C completion rate vs Policy A (all scripts)             | Policy C completion rate >= Policy A completion rate | 100.0% (A) vs 100.0% (C)               | PASS   |

## Development Gate Check (Dev)

- **Verdict**: **PASS** (evaluated on `dev`; gates frozen at `2026-12-20T03:16:52.283Z`)
- **Recommendation**: All frozen benchmark gates passed on controlled network replay. Keep publicDefaultPolicy as Policy A until real-network shadow testing is completed.

| Gate                                                           | Threshold                                            | Actual                                 | Result |
| -------------------------------------------------------------- | ---------------------------------------------------- | -------------------------------------- | ------ |
| Policy C stall-time reduction vs Policy A on unstable scripts  | >= 15.0% reduction                                   | 73.2% (89.86s -> 24.09s)               | PASS   |
| Policy C stall time vs Policy B (ML delta) on unstable scripts | Policy C total stall < Policy B total stall          | 29.47s (B) vs 24.09s (C), delta -5.38s | PASS   |
| Policy C time-weighted video bitrate vs Policy A (all scripts) | >= -5.0%                                             | -3.0% (1449 -> 1405 kbps)              | PASS   |
| Policy C p95 startup delay vs Policy A (all scripts)           | <= +250 ms                                           | -4 ms (1144 -> 1140 ms)                | PASS   |
| Policy C completion rate vs Policy A (all scripts)             | Policy C completion rate >= Policy A completion rate | 100.0% (A) vs 100.0% (C)               | PASS   |

## Holdout Evaluation (`holdout`)

- **Independent traces**: 32 (128 total runs across 4 arms; clips: big-buck-bunny, sintel; seeds: 209, 210)
- **Training seed separation**: excluded `lab-v1` seeds [1, 2, 3, 4, 5, 6]
- **Provenance**: commit `c6d6faff0614f745e6a4cb387564a3bffded2ed7`, Chromium `157.0.8103.78`, model `mlp-v5`, weights SHA-256 `b1e5844fa721c386...`
- **Media `segments.json` SHA-256**: big-buck-bunny=ae4c986f68f5..., sintel=0b6ed289fd5c...

### Unstable Set (outage, recovery, sharp-cliff, volatile-cellular, deep-congestion, bursty-mobile)

| Arm    | Runs (Done/Fail) | Total Stall (s) | Rebuffer % | Stall s/min | Stalls | Bitrate (kbps) | Switches (/min) | Startup p50 / p95 (ms) | Tier Minutes (360p / 480p / 720p) |
| ------ | ---------------: | --------------: | ---------: | ----------: | -----: | -------------: | --------------: | ---------------------: | --------------------------------: |
| a      |        24 (24/0) |          180.07 |     12.65% |        8.69 |     44 |           1272 |      145 (7.00) |              434 / 990 |               10.26 / 7.34 / 3.12 |
| b      |        24 (24/0) |           53.27 |      3.74% |        2.33 |     13 |           1277 |      113 (4.95) |              439 / 984 |               14.09 / 4.04 / 4.70 |
| c      |        24 (24/0) |           51.62 |      3.63% |        2.26 |     13 |           1228 |      143 (6.26) |              436 / 994 |               13.16 / 6.22 / 3.47 |
| lowest |        24 (24/0) |           50.31 |      3.54% |        2.20 |     12 |            778 |        0 (0.00) |              433 / 987 |               22.88 / 0.00 / 0.00 |

| Comparison           | Traces | Mean Stall Delta (ms)        | Relative Stall Reduction     | Bitrate Delta (kbps)      | Relative Bitrate Change         | Startup Delta (ms)   |
| -------------------- | -----: | ---------------------------- | ---------------------------- | ------------------------- | ------------------------------- | -------------------- |
| A vs C (product)     |     24 | -5352 [95% CI: -7430, -3323] | 71.3% [95% CI: 51.7%, 90.7%] | -28 [95% CI: -65, +12]    | -2.2% [95% CI: -5.1%, +1.0%]    | -5 [95% CI: -10, -1] |
| B vs C (ML delta)    |     24 | -69 [95% CI: -189, +6]       | 3.1% [95% CI: -0.3%, 7.1%]   | -47 [95% CI: -117, +18]   | -3.7% [95% CI: -8.1%, +1.6%]    | -6 [95% CI: -11, -2] |
| A vs Lowest (sanity) |     24 | -5407 [95% CI: -7342, -3360] | 72.1% [95% CI: 51.3%, 92.5%] | -461 [95% CI: -624, -315] | -37.2% [95% CI: -44.6%, -28.7%] | +1 [95% CI: -4, +5]  |

### All Scripts (steady-fast, steady-constrained, outage, recovery, sharp-cliff, volatile-cellular, deep-congestion, bursty-mobile)

| Arm    | Runs (Done/Fail) | Total Stall (s) | Rebuffer % | Stall s/min | Stalls | Bitrate (kbps) | Switches (/min) | Startup p50 / p95 (ms) | Tier Minutes (360p / 480p / 720p) |
| ------ | ---------------: | --------------: | ---------: | ----------: | -----: | -------------: | --------------: | ---------------------: | --------------------------------: |
| a      |        32 (32/0) |          180.07 |      9.49% |        6.29 |     44 |           1403 |      168 (5.87) |             275 / 1246 |               13.84 / 7.82 / 6.96 |
| b      |        32 (32/0) |           53.27 |      2.81% |        1.73 |     13 |           1420 |      135 (4.39) |             299 / 1257 |               16.17 / 6.16 / 8.40 |
| c      |        32 (32/0) |           51.62 |      2.72% |        1.68 |     13 |           1382 |      165 (5.36) |             286 / 1244 |               15.31 / 8.27 / 7.17 |
| lowest |        32 (32/0) |           50.31 |      2.65% |        1.63 |     12 |            778 |        0 (0.00) |             311 / 1248 |               30.79 / 0.00 / 0.00 |

| Comparison           | Traces | Mean Stall Delta (ms)        | Relative Stall Reduction     | Bitrate Delta (kbps)      | Relative Bitrate Change         | Startup Delta (ms)   |
| -------------------- | -----: | ---------------------------- | ---------------------------- | ------------------------- | ------------------------------- | -------------------- |
| A vs C (product)     |     32 | -4014 [95% CI: -5762, -2407] | 71.3% [95% CI: 50.7%, 91.2%] | +0 [95% CI: -39, +45]     | +0.0% [95% CI: -2.9%, +3.3%]    | -4 [95% CI: -9, +1]  |
| B vs C (ML delta)    |     32 | -52 [95% CI: -144, +4]       | 3.1% [95% CI: -0.3%, 6.9%]   | -36 [95% CI: -87, +12]    | -2.6% [95% CI: -6.1%, +0.9%]    | -9 [95% CI: -14, -4] |
| A vs Lowest (sanity) |     32 | -4055 [95% CI: -5826, -2349] | 72.1% [95% CI: 51.6%, 92.8%] | -587 [95% CI: -810, -384] | -43.0% [95% CI: -51.1%, -33.2%] | +3 [95% CI: -3, +9]  |

### Model & Policy Diagnostics (All Scripts)

| Arm | Decisions | Predictions | p50 MAE (ms) | p50 MedAE (ms) | p90 Pinball (ms) | p90 Coverage | Fallback Rate | Inference p50 / p95 / max (ms) |
| --- | --------: | ----------: | -----------: | -------------: | ---------------: | -----------: | ------------: | -----------------------------: |
| b   |      1196 |        1088 |        654.1 |          285.6 |              N/A |          N/A |         0.00% |                            N/A |
| c   |      1192 |        1113 |        362.3 |           83.8 |            182.5 |        86.4% |         4.11% |    0.00 / 0.10 / 1.40 (n=3576) |

### Per-Script Breakdown (Total Stall s / Time-Weighted Bitrate kbps)

| Script             | Traces | Policy A           | Policy B          | Policy C          | Lowest            |
| ------------------ | -----: | ------------------ | ----------------- | ----------------- | ----------------- |
| steady-fast        |      4 | 0.00s / 2633 kbps  | 0.00s / 2567 kbps | 0.00s / 2566 kbps | 0.00s / 778 kbps  |
| steady-constrained |      4 | 0.00s / 849 kbps   | 0.00s / 1091 kbps | 0.00s / 1081 kbps | 0.00s / 778 kbps  |
| outage             |      4 | 0.00s / 2031 kbps  | 0.00s / 2118 kbps | 0.00s / 1926 kbps | 0.00s / 778 kbps  |
| recovery           |      4 | 0.00s / 1304 kbps  | 0.00s / 1753 kbps | 0.00s / 1450 kbps | 0.00s / 778 kbps  |
| sharp-cliff        |      4 | 47.58s / 1225 kbps | 2.85s / 1132 kbps | 2.84s / 1118 kbps | 0.00s / 778 kbps  |
| volatile-cellular  |      4 | 23.18s / 979 kbps  | 0.00s / 868 kbps  | 0.00s / 1000 kbps | 0.00s / 778 kbps  |
| deep-congestion    |      4 | 63.05s / 834 kbps  | 50.42s / 778 kbps | 48.77s / 778 kbps | 50.31s / 778 kbps |
| bursty-mobile      |      4 | 46.26s / 1061 kbps | 0.00s / 899 kbps  | 0.00s / 996 kbps  | 0.00s / 778 kbps  |

### Failures

No run failures recorded in this split.

## Development Evaluation (`dev`)

- **Independent traces**: 16 (64 total runs across 4 arms; clips: big-buck-bunny, sintel; seeds: 106)
- **Training seed separation**: excluded `lab-v1` seeds [1, 2, 3, 4, 5, 6]
- **Provenance**: commit `c6d6faff0614f745e6a4cb387564a3bffded2ed7`, Chromium `157.0.8103.78`, model `mlp-v5`, weights SHA-256 `b1e5844fa721c386...`
- **Media `segments.json` SHA-256**: big-buck-bunny=ae4c986f68f5..., sintel=0b6ed289fd5c...

### Unstable Set (outage, recovery, sharp-cliff, volatile-cellular, deep-congestion, bursty-mobile)

| Arm    | Runs (Done/Fail) | Total Stall (s) | Rebuffer % | Stall s/min | Stalls | Bitrate (kbps) | Switches (/min) | Startup p50 / p95 (ms) | Tier Minutes (360p / 480p / 720p) |
| ------ | ---------------: | --------------: | ---------: | ----------: | -----: | -------------: | --------------: | ---------------------: | --------------------------------: |
| a      |        12 (12/0) |           89.86 |     12.63% |        8.67 |     21 |           1342 |       76 (7.34) |              469 / 988 |                4.46 / 4.09 / 1.81 |
| b      |        12 (12/0) |           29.47 |      4.14% |        2.59 |      7 |           1289 |       62 (5.45) |              448 / 995 |                6.88 / 2.11 / 2.38 |
| c      |        12 (12/0) |           24.09 |      3.38% |        2.10 |      5 |           1259 |       73 (6.37) |              437 / 985 |                6.67 / 2.74 / 2.04 |
| lowest |        12 (12/0) |           24.03 |      3.38% |        2.10 |      5 |            778 |        0 (0.00) |              442 / 989 |               11.46 / 0.00 / 0.00 |

| Comparison           | Traces | Mean Stall Delta (ms)        | Relative Stall Reduction      | Bitrate Delta (kbps)      | Relative Bitrate Change         | Startup Delta (ms)     |
| -------------------- | -----: | ---------------------------- | ----------------------------- | ------------------------- | ------------------------------- | ---------------------- |
| A vs C (product)     |     12 | -5480 [95% CI: -8297, -2783] | 73.2% [95% CI: 47.2%, 100.0%] | -63 [95% CI: -155, +36]   | -4.9% [95% CI: -10.9%, +3.1%]   | +6 [95% CI: -15, +38]  |
| B vs C (ML delta)    |     12 | -448 [95% CI: -1029, +0]     | 18.3% [95% CI: 6.2%, 100.0%]  | -27 [95% CI: -98, +40]    | -2.1% [95% CI: -6.7%, +4.1%]    | -4 [95% CI: -14, +7]   |
| A vs Lowest (sanity) |     12 | -5486 [95% CI: -8247, -2808] | 73.3% [95% CI: 46.7%, 100.0%] | -528 [95% CI: -792, -302] | -40.4% [95% CI: -50.9%, -27.8%] | +13 [95% CI: -10, +45] |

### All Scripts (steady-fast, steady-constrained, outage, recovery, sharp-cliff, volatile-cellular, deep-congestion, bursty-mobile)

| Arm    | Runs (Done/Fail) | Total Stall (s) | Rebuffer % | Stall s/min | Stalls | Bitrate (kbps) | Switches (/min) | Startup p50 / p95 (ms) | Tier Minutes (360p / 480p / 720p) |
| ------ | ---------------: | --------------: | ---------: | ----------: | -----: | -------------: | --------------: | ---------------------: | --------------------------------: |
| a      |        16 (16/0) |           89.86 |      9.47% |        6.28 |     21 |           1449 |       85 (5.94) |             311 / 1144 |                6.37 / 4.22 / 3.73 |
| b      |        16 (16/0) |           29.47 |      3.11% |        1.92 |      7 |           1428 |       74 (4.83) |             310 / 1146 |                7.95 / 3.14 / 4.24 |
| c      |        16 (16/0) |           24.09 |      2.54% |        1.56 |      5 |           1405 |       83 (5.39) |             316 / 1140 |                7.75 / 3.77 / 3.89 |
| lowest |        16 (16/0) |           24.03 |      2.53% |        1.56 |      5 |            778 |        0 (0.00) |             296 / 1141 |               15.41 / 0.00 / 0.00 |

| Comparison           | Traces | Mean Stall Delta (ms)        | Relative Stall Reduction      | Bitrate Delta (kbps)      | Relative Bitrate Change         | Startup Delta (ms)    |
| -------------------- | -----: | ---------------------------- | ----------------------------- | ------------------------- | ------------------------------- | --------------------- |
| A vs C (product)     |     16 | -4110 [95% CI: -6505, -1772] | 73.2% [95% CI: 48.0%, 100.0%] | -22 [95% CI: -112, +73]   | -1.6% [95% CI: -7.4%, +6.1%]    | +9 [95% CI: -10, +34] |
| B vs C (ML delta)    |     16 | -336 [95% CI: -797, +0]      | 18.3% [95% CI: 6.2%, 100.0%]  | -20 [95% CI: -75, +30]    | -1.4% [95% CI: -5.0%, +2.9%]    | -7 [95% CI: -17, +4]  |
| A vs Lowest (sanity) |     16 | -4114 [95% CI: -6582, -1939] | 73.3% [95% CI: 49.0%, 100.0%] | -632 [95% CI: -972, -351] | -44.8% [95% CI: -55.0%, -31.7%] | +16 [95% CI: -2, +39] |

### Model & Policy Diagnostics (All Scripts)

| Arm | Decisions | Predictions | p50 MAE (ms) | p50 MedAE (ms) | p90 Pinball (ms) | p90 Coverage | Fallback Rate | Inference p50 / p95 / max (ms) |
| --- | --------: | ----------: | -----------: | -------------: | ---------------: | -----------: | ------------: | -----------------------------: |
| b   |       599 |         545 |        658.6 |          491.9 |              N/A |          N/A |         0.00% |                            N/A |
| c   |       597 |         557 |        373.6 |          109.3 |            185.2 |        84.9% |         4.52% |    0.00 / 0.10 / 0.90 (n=1791) |

### Per-Script Breakdown (Total Stall s / Time-Weighted Bitrate kbps)

| Script             | Traces | Policy A           | Policy B          | Policy C          | Lowest            |
| ------------------ | -----: | ------------------ | ----------------- | ----------------- | ----------------- |
| steady-fast        |      2 | 0.00s / 2631 kbps  | 0.00s / 2567 kbps | 0.00s / 2566 kbps | 0.00s / 778 kbps  |
| steady-constrained |      2 | 0.00s / 814 kbps   | 0.00s / 1081 kbps | 0.00s / 1082 kbps | 0.00s / 778 kbps  |
| outage             |      2 | 0.00s / 2242 kbps  | 0.00s / 2094 kbps | 0.00s / 1959 kbps | 0.00s / 778 kbps  |
| recovery           |      2 | 0.00s / 1307 kbps  | 0.00s / 1774 kbps | 0.00s / 1550 kbps | 0.00s / 778 kbps  |
| sharp-cliff        |      2 | 23.61s / 1288 kbps | 1.45s / 1133 kbps | 0.00s / 1147 kbps | 0.00s / 778 kbps  |
| volatile-cellular  |      2 | 8.84s / 995 kbps   | 0.00s / 858 kbps  | 0.00s / 1004 kbps | 0.00s / 778 kbps  |
| deep-congestion    |      2 | 34.37s / 870 kbps  | 28.02s / 809 kbps | 24.09s / 778 kbps | 24.03s / 778 kbps |
| bursty-mobile      |      2 | 23.04s / 1129 kbps | 0.00s / 944 kbps  | 0.00s / 1013 kbps | 0.00s / 778 kbps  |

### Failures

No run failures recorded in this split.

## Reproducibility

Regenerate this scorecard from the saved inputs:

```bash
pnpm --filter @bufferless/lab scorecard -- --dir reports/benchmark-v5
```
