# Bufferless Controlled A/B/C Benchmark Scorecard

> **Evidence Scope — Controlled Network Replay**: All numbers in this report come from controlled network replay (local userspace pacing proxy + desktop Chromium). They are not real-network shadow testing or live viewer A/B evidence.

Generated at: `2026-12-20T01:09:13.474Z`

## Frozen Gate Verdict (Holdout)

- **Verdict**: **PASS** (evaluated on `holdout`; gates frozen at `2026-12-20T00:13:58.741Z`)
- **Recommendation**: All frozen benchmark gates passed on controlled network replay. Keep publicDefaultPolicy as Policy A until real-network shadow testing is completed.

| Gate                                                           | Threshold                                            | Actual                                 | Result |
| -------------------------------------------------------------- | ---------------------------------------------------- | -------------------------------------- | ------ |
| Policy C stall-time reduction vs Policy A on unstable scripts  | >= 15.0% reduction                                   | 70.7% (183.19s -> 53.63s)              | PASS   |
| Policy C stall time vs Policy B (ML delta) on unstable scripts | Policy C total stall < Policy B total stall          | 55.24s (B) vs 53.63s (C), delta -1.61s | PASS   |
| Policy C time-weighted video bitrate vs Policy A (all scripts) | >= -5.0%                                             | -3.5% (1434 -> 1384 kbps)              | PASS   |
| Policy C p95 startup delay vs Policy A (all scripts)           | <= +250 ms                                           | +26 ms (1233 -> 1259 ms)               | PASS   |
| Policy C completion rate vs Policy A (all scripts)             | Policy C completion rate >= Policy A completion rate | 100.0% (A) vs 100.0% (C)               | PASS   |

## Development Gate Check (Dev)

- **Verdict**: **FAIL** (evaluated on `dev`; gates frozen at `2026-12-20T00:13:58.741Z`)
- **Recommendation**: One or more frozen benchmark gates failed. Do not enable Policy C for public playback; keep publicDefaultPolicy as Policy A and mlEnabled as false.

| Gate                                                           | Threshold                                            | Actual                                | Result |
| -------------------------------------------------------------- | ---------------------------------------------------- | ------------------------------------- | ------ |
| Policy C stall-time reduction vs Policy A on unstable scripts  | >= 15.0% reduction                                   | 69.7% (89.90s -> 27.25s)              | PASS   |
| Policy C stall time vs Policy B (ML delta) on unstable scripts | Policy C total stall < Policy B total stall          | 26.55s (B) vs 27.25s (C), delta 0.71s | FAIL   |
| Policy C time-weighted video bitrate vs Policy A (all scripts) | >= -5.0%                                             | -2.5% (1422 -> 1386 kbps)             | PASS   |
| Policy C p95 startup delay vs Policy A (all scripts)           | <= +250 ms                                           | +4 ms (1194 -> 1198 ms)               | PASS   |
| Policy C completion rate vs Policy A (all scripts)             | Policy C completion rate >= Policy A completion rate | 100.0% (A) vs 100.0% (C)              | PASS   |

## Holdout Evaluation (`holdout`)

- **Independent traces**: 32 (128 total runs across 4 arms; clips: big-buck-bunny, sintel; seeds: 207, 208)
- **Training seed separation**: excluded `lab-v1` seeds [1, 2, 3, 4, 5, 6]
- **Provenance**: commit `f59f6459a5cad1df3da372c8a263b3a53c8b0cd7`, Chromium `157.0.8103.78`, model `mlp-v4`, weights SHA-256 `caa73bf1c3f83646...`
- **Media `segments.json` SHA-256**: big-buck-bunny=ae4c986f68f5..., sintel=0b6ed289fd5c...

### Unstable Set (outage, recovery, sharp-cliff, volatile-cellular, deep-congestion, bursty-mobile)

| Arm    | Runs (Done/Fail) | Total Stall (s) | Rebuffer % | Stall s/min | Stalls | Bitrate (kbps) | Switches (/min) | Startup p50 / p95 (ms) | Tier Minutes (360p / 480p / 720p) |
| ------ | ---------------: | --------------: | ---------: | ----------: | -----: | -------------: | --------------: | ---------------------: | --------------------------------: |
| a      |        24 (24/0) |          183.19 |     12.87% |        8.86 |     47 |           1319 |      146 (7.06) |             425 / 1032 |                9.66 / 7.43 / 3.58 |
| b      |        24 (24/0) |           55.24 |      3.88% |        2.42 |     13 |           1278 |      119 (5.22) |             419 / 1041 |               13.87 / 4.29 / 4.64 |
| c      |        24 (24/0) |           53.63 |      3.77% |        2.35 |     13 |           1232 |      135 (5.91) |             420 / 1032 |               13.19 / 6.08 / 3.56 |
| lowest |        24 (24/0) |           50.77 |      3.57% |        2.22 |     12 |            778 |        0 (0.00) |             433 / 1042 |               22.87 / 0.00 / 0.00 |

| Comparison           | Traces | Mean Stall Delta (ms)        | Relative Stall Reduction     | Bitrate Delta (kbps)      | Relative Bitrate Change         | Startup Delta (ms)   |
| -------------------- | -----: | ---------------------------- | ---------------------------- | ------------------------- | ------------------------------- | -------------------- |
| A vs C (product)     |     24 | -5398 [95% CI: -7511, -3437] | 70.7% [95% CI: 50.2%, 90.9%] | -68 [95% CI: -127, -18]   | -5.3% [95% CI: -9.1%, -1.5%]    | +1 [95% CI: -6, +7]  |
| B vs C (ML delta)    |     24 | -67 [95% CI: -257, +118]     | 2.9% [95% CI: -7.6%, 11.4%]  | -45 [95% CI: -118, +21]   | -3.6% [95% CI: -8.6%, +1.8%]    | -0 [95% CI: -5, +4]  |
| A vs Lowest (sanity) |     24 | -5517 [95% CI: -7479, -3488] | 72.3% [95% CI: 51.5%, 92.8%] | -505 [95% CI: -688, -342] | -39.4% [95% CI: -47.1%, -30.2%] | +5 [95% CI: -1, +12] |

### All Scripts (steady-fast, steady-constrained, outage, recovery, sharp-cliff, volatile-cellular, deep-congestion, bursty-mobile)

| Arm    | Runs (Done/Fail) | Total Stall (s) | Rebuffer % | Stall s/min | Stalls | Bitrate (kbps) | Switches (/min) | Startup p50 / p95 (ms) | Tier Minutes (360p / 480p / 720p) |
| ------ | ---------------: | --------------: | ---------: | ----------: | -----: | -------------: | --------------: | ---------------------: | --------------------------------: |
| a      |        32 (32/0) |          183.19 |      9.65% |        6.41 |     47 |           1434 |      164 (5.74) |             283 / 1233 |               13.40 / 7.77 / 7.41 |
| b      |        32 (32/0) |           55.24 |      2.91% |        1.80 |     13 |           1421 |      141 (4.59) |             294 / 1247 |               15.95 / 6.41 / 8.35 |
| c      |        32 (32/0) |           53.63 |      2.83% |        1.75 |     13 |           1384 |      159 (5.17) |             283 / 1259 |               15.45 / 8.02 / 7.27 |
| lowest |        32 (32/0) |           50.77 |      2.68% |        1.65 |     12 |            778 |        0 (0.00) |             292 / 1269 |               30.78 / 0.00 / 0.00 |

| Comparison           | Traces | Mean Stall Delta (ms)        | Relative Stall Reduction     | Bitrate Delta (kbps)      | Relative Bitrate Change         | Startup Delta (ms)   |
| -------------------- | -----: | ---------------------------- | ---------------------------- | ------------------------- | ------------------------------- | -------------------- |
| A vs C (product)     |     32 | -4049 [95% CI: -5786, -2416] | 70.7% [95% CI: 49.8%, 91.1%] | -29 [95% CI: -85, +26]    | -2.1% [95% CI: -5.7%, +1.8%]    | +3 [95% CI: -4, +10] |
| B vs C (ML delta)    |     32 | -50 [95% CI: -193, +91]      | 2.9% [95% CI: -7.9%, 11.4%]  | -37 [95% CI: -92, +14]    | -2.6% [95% CI: -6.5%, +1.0%]    | -3 [95% CI: -7, +1]  |
| A vs Lowest (sanity) |     32 | -4138 [95% CI: -5922, -2491] | 72.3% [95% CI: 50.9%, 93.2%] | -617 [95% CI: -843, -408] | -44.2% [95% CI: -52.2%, -34.2%] | +9 [95% CI: +3, +15] |

### Model & Policy Diagnostics (All Scripts)

| Arm | Decisions | Predictions | p50 MAE (ms) | p50 MedAE (ms) | p90 Pinball (ms) | p90 Coverage | Fallback Rate | Inference p50 / p95 / max (ms) |
| --- | --------: | ----------: | -----------: | -------------: | ---------------: | -----------: | ------------: | -----------------------------: |
| b   |      1192 |        1083 |        667.1 |          368.8 |              N/A |          N/A |         0.00% |                            N/A |
| c   |      1191 |        1112 |        356.4 |           92.5 |            174.3 |        84.2% |         4.53% |    0.00 / 0.10 / 1.00 (n=3573) |

### Per-Script Breakdown (Total Stall s / Time-Weighted Bitrate kbps)

| Script             | Traces | Policy A           | Policy B          | Policy C          | Lowest            |
| ------------------ | -----: | ------------------ | ----------------- | ----------------- | ----------------- |
| steady-fast        |      4 | 0.00s / 2631 kbps  | 0.00s / 2567 kbps | 0.00s / 2566 kbps | 0.00s / 778 kbps  |
| steady-constrained |      4 | 0.00s / 827 kbps   | 0.00s / 1091 kbps | 0.00s / 1069 kbps | 0.00s / 778 kbps  |
| outage             |      4 | 0.00s / 2167 kbps  | 0.00s / 2094 kbps | 0.00s / 1975 kbps | 0.00s / 778 kbps  |
| recovery           |      4 | 0.00s / 1307 kbps  | 0.00s / 1756 kbps | 0.00s / 1396 kbps | 0.00s / 778 kbps  |
| sharp-cliff        |      4 | 47.15s / 1274 kbps | 2.88s / 1133 kbps | 2.71s / 1130 kbps | 0.00s / 778 kbps  |
| volatile-cellular  |      4 | 28.09s / 1004 kbps | 0.00s / 868 kbps  | 0.00s / 1007 kbps | 0.00s / 778 kbps  |
| deep-congestion    |      4 | 62.80s / 815 kbps  | 52.36s / 793 kbps | 50.92s / 778 kbps | 50.77s / 778 kbps |
| bursty-mobile      |      4 | 45.14s / 1126 kbps | 0.00s / 914 kbps  | 0.00s / 1001 kbps | 0.00s / 778 kbps  |

### Failures

No run failures recorded in this split.

## Development Evaluation (`dev`)

- **Independent traces**: 16 (64 total runs across 4 arms; clips: big-buck-bunny, sintel; seeds: 104)
- **Training seed separation**: excluded `lab-v1` seeds [1, 2, 3, 4, 5, 6]
- **Provenance**: commit `af6ff05e3494df40bfa92616ac3fb83faf94ab93`, Chromium `157.0.8103.78`, model `mlp-v4`, weights SHA-256 `caa73bf1c3f83646...`
- **Media `segments.json` SHA-256**: big-buck-bunny=ae4c986f68f5..., sintel=0b6ed289fd5c...

### Unstable Set (outage, recovery, sharp-cliff, volatile-cellular, deep-congestion, bursty-mobile)

| Arm    | Runs (Done/Fail) | Total Stall (s) | Rebuffer % | Stall s/min | Stalls | Bitrate (kbps) | Switches (/min) | Startup p50 / p95 (ms) | Tier Minutes (360p / 480p / 720p) |
| ------ | ---------------: | --------------: | ---------: | ----------: | -----: | -------------: | --------------: | ---------------------: | --------------------------------: |
| a      |        12 (12/0) |           89.90 |     12.63% |        8.68 |     23 |           1306 |       74 (7.14) |              411 / 975 |                4.66 / 4.09 / 1.61 |
| b      |        12 (12/0) |           26.55 |      3.73% |        2.33 |      6 |           1272 |       57 (4.99) |              417 / 981 |                7.06 / 2.04 / 2.32 |
| c      |        12 (12/0) |           27.25 |      3.83% |        2.39 |      6 |           1238 |       68 (5.96) |              409 / 973 |                6.57 / 3.01 / 1.82 |
| lowest |        12 (12/0) |           27.15 |      3.82% |        2.38 |      5 |            778 |        0 (0.00) |              416 / 975 |               11.41 / 0.00 / 0.00 |

| Comparison           | Traces | Mean Stall Delta (ms)        | Relative Stall Reduction      | Bitrate Delta (kbps)      | Relative Bitrate Change         | Startup Delta (ms)    |
| -------------------- | -----: | ---------------------------- | ----------------------------- | ------------------------- | ------------------------------- | --------------------- |
| A vs C (product)     |     12 | -5221 [95% CI: -8066, -2372] | 69.7% [95% CI: 38.3%, 100.0%] | -52 [95% CI: -108, +6]    | -4.1% [95% CI: -8.6%, +0.3%]    | -9 [95% CI: -18, +0]  |
| B vs C (ML delta)    |     12 | +59 [95% CI: -44, +208]      | -2.7% [95% CI: -7.2%, 1.5%]   | -33 [95% CI: -135, +49]   | -2.7% [95% CI: -9.6%, +5.0%]    | -12 [95% CI: -19, -5] |
| A vs Lowest (sanity) |     12 | -5229 [95% CI: -8024, -2455] | 69.8% [95% CI: 37.1%, 100.0%] | -494 [95% CI: -729, -289] | -38.9% [95% CI: -48.8%, -27.0%] | -5 [95% CI: -13, +2]  |

### All Scripts (steady-fast, steady-constrained, outage, recovery, sharp-cliff, volatile-cellular, deep-congestion, bursty-mobile)

| Arm    | Runs (Done/Fail) | Total Stall (s) | Rebuffer % | Stall s/min | Stalls | Bitrate (kbps) | Switches (/min) | Startup p50 / p95 (ms) | Tier Minutes (360p / 480p / 720p) |
| ------ | ---------------: | --------------: | ---------: | ----------: | -----: | -------------: | --------------: | ---------------------: | --------------------------------: |
| a      |        16 (16/0) |           89.90 |      9.48% |        6.28 |     23 |           1422 |       82 (5.73) |             280 / 1194 |                6.58 / 4.20 / 3.53 |
| b      |        16 (16/0) |           26.55 |      2.80% |        1.73 |      6 |           1414 |       66 (4.30) |             287 / 1206 |                8.10 / 3.12 / 4.14 |
| c      |        16 (16/0) |           27.25 |      2.87% |        1.77 |      6 |           1386 |       82 (5.34) |             285 / 1198 |                7.75 / 3.94 / 3.67 |
| lowest |        16 (16/0) |           27.15 |      2.86% |        1.77 |      5 |            778 |        0 (0.00) |             298 / 1193 |               15.36 / 0.00 / 0.00 |

| Comparison           | Traces | Mean Stall Delta (ms)        | Relative Stall Reduction      | Bitrate Delta (kbps)      | Relative Bitrate Change         | Startup Delta (ms)   |
| -------------------- | -----: | ---------------------------- | ----------------------------- | ------------------------- | ------------------------------- | -------------------- |
| A vs C (product)     |     16 | -3915 [95% CI: -6389, -1697] | 69.7% [95% CI: 40.0%, 100.0%] | -17 [95% CI: -82, +54]    | -1.2% [95% CI: -5.8%, +4.4%]    | -5 [95% CI: -13, +4] |
| B vs C (ML delta)    |     16 | +44 [95% CI: -28, +156]      | -2.7% [95% CI: -7.2%, 1.5%]   | -27 [95% CI: -102, +35]   | -2.0% [95% CI: -7.0%, +3.1%]    | -8 [95% CI: -15, -2] |
| A vs Lowest (sanity) |     16 | -3922 [95% CI: -6421, -1698] | 69.8% [95% CI: 40.2%, 100.0%] | -607 [95% CI: -927, -332] | -43.8% [95% CI: -54.1%, -30.5%] | -2 [95% CI: -12, +9] |

### Model & Policy Diagnostics (All Scripts)

| Arm | Decisions | Predictions | p50 MAE (ms) | p50 MedAE (ms) | p90 Pinball (ms) | p90 Coverage | Fallback Rate | Inference p50 / p95 / max (ms) |
| --- | --------: | ----------: | -----------: | -------------: | ---------------: | -----------: | ------------: | -----------------------------: |
| b   |       597 |         542 |        659.5 |          358.0 |              N/A |          N/A |         0.00% |                            N/A |
| c   |       597 |         556 |        329.9 |           85.9 |            160.1 |        85.7% |         4.19% |    0.00 / 0.10 / 0.80 (n=1791) |

### Per-Script Breakdown (Total Stall s / Time-Weighted Bitrate kbps)

| Script             | Traces | Policy A           | Policy B          | Policy C          | Lowest            |
| ------------------ | -----: | ------------------ | ----------------- | ----------------- | ----------------- |
| steady-fast        |      2 | 0.00s / 2635 kbps  | 0.00s / 2538 kbps | 0.00s / 2567 kbps | 0.00s / 778 kbps  |
| steady-constrained |      2 | 0.00s / 808 kbps   | 0.00s / 1100 kbps | 0.00s / 1051 kbps | 0.00s / 778 kbps  |
| outage             |      2 | 0.00s / 2082 kbps  | 0.00s / 2093 kbps | 0.00s / 1999 kbps | 0.00s / 778 kbps  |
| recovery           |      2 | 0.00s / 1306 kbps  | 0.00s / 1757 kbps | 0.00s / 1418 kbps | 0.00s / 778 kbps  |
| sharp-cliff        |      2 | 23.23s / 1286 kbps | 0.00s / 1118 kbps | 0.07s / 1122 kbps | 0.00s / 778 kbps  |
| volatile-cellular  |      2 | 11.45s / 1034 kbps | 0.00s / 867 kbps  | 0.00s / 1001 kbps | 0.00s / 778 kbps  |
| deep-congestion    |      2 | 31.90s / 815 kbps  | 26.55s / 778 kbps | 27.18s / 778 kbps | 27.15s / 778 kbps |
| bursty-mobile      |      2 | 23.31s / 1106 kbps | 0.00s / 905 kbps  | 0.00s / 999 kbps  | 0.00s / 778 kbps  |

### Failures

No run failures recorded in this split.

## Reproducibility

Regenerate this scorecard from the saved inputs:

```bash
pnpm --filter @bufferless/lab scorecard -- --dir reports/benchmark-v4
```
