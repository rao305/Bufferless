# Bufferless Controlled A/B/C Benchmark Scorecard

> **Evidence Scope — Controlled Network Replay**: All numbers in this report come from controlled network replay (local userspace pacing proxy + desktop Chromium). They are not real-network shadow testing or live viewer A/B evidence.

Generated at: `2026-12-19T22:16:52.402Z`

## Frozen Gate Verdict (Holdout)

- **Verdict**: **FAIL** (evaluated on `holdout`; gates frozen at `2026-12-19T21:44:33.180Z`)
- **Recommendation**: One or more frozen benchmark gates failed. Do not enable Policy C for public playback; keep publicDefaultPolicy as Policy A and mlEnabled as false.

| Gate                                                           | Threshold                                            | Actual                                | Result |
| -------------------------------------------------------------- | ---------------------------------------------------- | ------------------------------------- | ------ |
| Policy C stall-time reduction vs Policy A on unstable scripts  | >= 15.0% reduction                                   | 70.5% (180.77s -> 53.35s)             | PASS   |
| Policy C stall time vs Policy B (ML delta) on unstable scripts | Policy C total stall < Policy B total stall          | 50.79s (B) vs 53.35s (C), delta 2.56s | FAIL   |
| Policy C time-weighted video bitrate vs Policy A (all scripts) | >= -5.0%                                             | -5.9% (1430 -> 1346 kbps)             | FAIL   |
| Policy C p95 startup delay vs Policy A (all scripts)           | <= +250 ms                                           | +4 ms (1247 -> 1251 ms)               | PASS   |
| Policy C completion rate vs Policy A (all scripts)             | Policy C completion rate >= Policy A completion rate | 100.0% (A) vs 100.0% (C)              | PASS   |

## Development Gate Check (Dev)

- **Verdict**: **FAIL** (evaluated on `dev`; gates frozen at `2026-12-19T21:44:33.180Z`)
- **Recommendation**: One or more frozen benchmark gates failed. Do not enable Policy C for public playback; keep publicDefaultPolicy as Policy A and mlEnabled as false.

| Gate                                                           | Threshold                                            | Actual                                | Result |
| -------------------------------------------------------------- | ---------------------------------------------------- | ------------------------------------- | ------ |
| Policy C stall-time reduction vs Policy A on unstable scripts  | >= 15.0% reduction                                   | 67.2% (83.64s -> 27.45s)              | PASS   |
| Policy C stall time vs Policy B (ML delta) on unstable scripts | Policy C total stall < Policy B total stall          | 26.53s (B) vs 27.45s (C), delta 0.92s | FAIL   |
| Policy C time-weighted video bitrate vs Policy A (all scripts) | >= -5.0%                                             | -4.9% (1405 -> 1337 kbps)             | PASS   |
| Policy C p95 startup delay vs Policy A (all scripts)           | <= +250 ms                                           | +6 ms (1189 -> 1195 ms)               | PASS   |
| Policy C completion rate vs Policy A (all scripts)             | Policy C completion rate >= Policy A completion rate | 100.0% (A) vs 100.0% (C)              | PASS   |

## Holdout Evaluation (`holdout`)

- **Independent traces**: 32 (128 total runs across 4 arms; clips: big-buck-bunny, sintel; seeds: 205, 206)
- **Training seed separation**: excluded `lab-v1` seeds [1, 2, 3, 4, 5, 6]
- **Provenance**: commit `72af5512a3ba5c99f45c2f0945c3a328c5020279`, Chromium `157.0.8103.78`, model `mlp-v3`, weights SHA-256 `fbf177eceafedd61...`
- **Media `segments.json` SHA-256**: big-buck-bunny=ae4c986f68f5..., sintel=0b6ed289fd5c...

### Unstable Set (outage, recovery, sharp-cliff, volatile-cellular, deep-congestion, bursty-mobile)

| Arm    | Runs (Done/Fail) | Total Stall (s) | Rebuffer % | Stall s/min | Stalls | Bitrate (kbps) | Switches (/min) | Startup p50 / p95 (ms) | Tier Minutes (360p / 480p / 720p) |
| ------ | ---------------: | --------------: | ---------: | ----------: | -----: | -------------: | --------------: | ---------------------: | --------------------------------: |
| a      |        24 (24/0) |          180.77 |     12.70% |        8.73 |     45 |           1310 |      143 (6.91) |             434 / 1014 |                9.37 / 8.02 / 3.32 |
| b      |        24 (24/0) |           50.79 |      3.57% |        2.22 |     10 |           1186 |      113 (4.94) |             421 / 1018 |               14.37 / 5.23 / 3.28 |
| c      |        24 (24/0) |           53.35 |      3.75% |        2.34 |     12 |           1217 |      127 (5.56) |             433 / 1024 |               12.84 / 6.83 / 3.16 |
| lowest |        24 (24/0) |           50.00 |      3.51% |        2.18 |     10 |            778 |        0 (0.00) |             425 / 1027 |               22.89 / 0.00 / 0.00 |

| Comparison           | Traces | Mean Stall Delta (ms)        | Relative Stall Reduction     | Bitrate Delta (kbps)      | Relative Bitrate Change         | Startup Delta (ms)  |
| -------------------- | -----: | ---------------------------- | ---------------------------- | ------------------------- | ------------------------------- | ------------------- |
| A vs C (product)     |     24 | -5309 [95% CI: -7475, -3309] | 70.5% [95% CI: 49.8%, 91.2%] | -72 [95% CI: -115, -32]   | -5.7% [95% CI: -8.7%, -2.5%]    | -1 [95% CI: -8, +5] |
| B vs C (ML delta)    |     24 | +107 [95% CI: -22, +266]     | -5.0% [95% CI: -17.3%, 2.0%] | +30 [95% CI: +4, +57]     | +2.6% [95% CI: +0.3%, +5.4%]    | -1 [95% CI: -7, +6] |
| A vs Lowest (sanity) |     24 | -5449 [95% CI: -7371, -3458] | 72.3% [95% CI: 52.1%, 92.4%] | -496 [95% CI: -674, -335] | -38.9% [95% CI: -46.5%, -29.7%] | +3 [95% CI: -2, +9] |

### All Scripts (steady-fast, steady-constrained, outage, recovery, sharp-cliff, volatile-cellular, deep-congestion, bursty-mobile)

| Arm    | Runs (Done/Fail) | Total Stall (s) | Rebuffer % | Stall s/min | Stalls | Bitrate (kbps) | Switches (/min) | Startup p50 / p95 (ms) | Tier Minutes (360p / 480p / 720p) |
| ------ | ---------------: | --------------: | ---------: | ----------: | -----: | -------------: | --------------: | ---------------------: | --------------------------------: |
| a      |        32 (32/0) |          180.77 |      9.53% |        6.32 |     45 |           1430 |      167 (5.84) |             275 / 1247 |               13.02 / 8.43 / 7.16 |
| b      |        32 (32/0) |           50.79 |      2.68% |        1.65 |     10 |           1318 |      131 (4.26) |             283 / 1252 |               18.13 / 5.74 / 6.91 |
| c      |        32 (32/0) |           53.35 |      2.81% |        1.74 |     12 |           1346 |      150 (4.88) |             285 / 1251 |               16.53 / 7.35 / 6.86 |
| lowest |        32 (32/0) |           50.00 |      2.63% |        1.62 |     10 |            778 |        0 (0.00) |             288 / 1250 |               30.80 / 0.00 / 0.00 |

| Comparison           | Traces | Mean Stall Delta (ms)        | Relative Stall Reduction     | Bitrate Delta (kbps)      | Relative Bitrate Change         | Startup Delta (ms)   |
| -------------------- | -----: | ---------------------------- | ---------------------------- | ------------------------- | ------------------------------- | -------------------- |
| A vs C (product)     |     32 | -3982 [95% CI: -5754, -2282] | 70.5% [95% CI: 48.9%, 91.5%] | -61 [95% CI: -95, -28]    | -4.4% [95% CI: -6.7%, -2.2%]    | +1 [95% CI: -5, +7]  |
| B vs C (ML delta)    |     32 | +80 [95% CI: -16, +197]      | -5.0% [95% CI: -19.1%, 1.9%] | +27 [95% CI: +7, +49]     | +2.1% [95% CI: +0.5%, +4.0%]    | -2 [95% CI: -7, +4]  |
| A vs Lowest (sanity) |     32 | -4087 [95% CI: -5839, -2391] | 72.3% [95% CI: 52.4%, 92.7%] | -612 [95% CI: -834, -401] | -44.0% [95% CI: -51.9%, -33.9%] | +8 [95% CI: +1, +15] |

### Model & Policy Diagnostics (All Scripts)

| Arm | Decisions | Predictions | p50 MAE (ms) | p50 MedAE (ms) | p90 Pinball (ms) | p90 Coverage | Fallback Rate | Inference p50 / p95 / max (ms) |
| --- | --------: | ----------: | -----------: | -------------: | ---------------: | -----------: | ------------: | -----------------------------: |
| b   |      1227 |        1121 |        643.9 |          226.0 |              N/A |          N/A |         0.00% |                            N/A |
| c   |      1205 |        1129 |        348.6 |           94.0 |            187.7 |        82.5% |         4.23% |    0.00 / 0.10 / 0.50 (n=3615) |

### Per-Script Breakdown (Total Stall s / Time-Weighted Bitrate kbps)

| Script             | Traces | Policy A           | Policy B          | Policy C          | Lowest            |
| ------------------ | -----: | ------------------ | ----------------- | ----------------- | ----------------- |
| steady-fast        |      4 | 0.00s / 2635 kbps  | 0.00s / 2535 kbps | 0.00s / 2567 kbps | 0.00s / 778 kbps  |
| steady-constrained |      4 | 0.00s / 838 kbps   | 0.00s / 854 kbps  | 0.00s / 854 kbps  | 0.00s / 778 kbps  |
| outage             |      4 | 0.00s / 2157 kbps  | 0.00s / 2054 kbps | 0.00s / 2010 kbps | 0.00s / 778 kbps  |
| recovery           |      4 | 0.00s / 1306 kbps  | 0.00s / 1323 kbps | 0.00s / 1295 kbps | 0.00s / 778 kbps  |
| sharp-cliff        |      4 | 44.26s / 1240 kbps | 0.00s / 1114 kbps | 1.13s / 1143 kbps | 0.00s / 778 kbps  |
| volatile-cellular  |      4 | 23.85s / 1037 kbps | 0.00s / 859 kbps  | 0.00s / 980 kbps  | 0.00s / 778 kbps  |
| deep-congestion    |      4 | 65.72s / 819 kbps  | 50.79s / 778 kbps | 52.22s / 793 kbps | 50.00s / 778 kbps |
| bursty-mobile      |      4 | 46.93s / 1075 kbps | 0.00s / 895 kbps  | 0.00s / 986 kbps  | 0.00s / 778 kbps  |

### Failures

No run failures recorded in this split.

## Development Evaluation (`dev`)

- **Independent traces**: 16 (64 total runs across 4 arms; clips: big-buck-bunny, sintel; seeds: 103)
- **Training seed separation**: excluded `lab-v1` seeds [1, 2, 3, 4, 5, 6]
- **Provenance**: commit `4cfc6f58327838fab593cd18dfebe28836d22932`, Chromium `157.0.8103.78`, model `mlp-v3`, weights SHA-256 `fbf177eceafedd61...`
- **Media `segments.json` SHA-256**: big-buck-bunny=ae4c986f68f5..., sintel=0b6ed289fd5c...

### Unstable Set (outage, recovery, sharp-cliff, volatile-cellular, deep-congestion, bursty-mobile)

| Arm    | Runs (Done/Fail) | Total Stall (s) | Rebuffer % | Stall s/min | Stalls | Bitrate (kbps) | Switches (/min) | Startup p50 / p95 (ms) | Tier Minutes (360p / 480p / 720p) |
| ------ | ---------------: | --------------: | ---------: | ----------: | -----: | -------------: | --------------: | ---------------------: | --------------------------------: |
| a      |        12 (12/0) |           83.64 |     11.76% |        7.99 |     22 |           1283 |       75 (7.17) |              416 / 935 |                5.15 / 3.67 / 1.65 |
| b      |        12 (12/0) |           26.53 |      3.73% |        2.32 |      6 |           1186 |       61 (5.34) |              406 / 931 |                7.15 / 2.63 / 1.63 |
| c      |        12 (12/0) |           27.45 |      3.86% |        2.41 |      6 |           1205 |       71 (6.23) |              412 / 947 |                6.39 / 3.55 / 1.46 |
| lowest |        12 (12/0) |           24.98 |      3.51% |        2.18 |      5 |            778 |        0 (0.00) |              406 / 931 |               11.44 / 0.00 / 0.00 |

| Comparison           | Traces | Mean Stall Delta (ms)        | Relative Stall Reduction       | Bitrate Delta (kbps)      | Relative Bitrate Change         | Startup Delta (ms)   |
| -------------------- | -----: | ---------------------------- | ------------------------------ | ------------------------- | ------------------------------- | -------------------- |
| A vs C (product)     |     12 | -4683 [95% CI: -7215, -2389] | 67.2% [95% CI: 39.3%, 100.0%]  | -61 [95% CI: -124, -6]    | -4.9% [95% CI: -9.4%, -0.5%]    | -2 [95% CI: -12, +9] |
| B vs C (ML delta)    |     12 | +76 [95% CI: -259, +485]     | -3.5% [95% CI: -16.5%, 100.0%] | +18 [95% CI: -43, +68]    | +1.6% [95% CI: -3.4%, +6.9%]    | +3 [95% CI: -5, +11] |
| A vs Lowest (sanity) |     12 | -4889 [95% CI: -7253, -2439] | 70.1% [95% CI: 44.1%, 100.0%]  | -473 [95% CI: -712, -271] | -37.8% [95% CI: -48.1%, -25.2%] | +2 [95% CI: -8, +11] |

### All Scripts (steady-fast, steady-constrained, outage, recovery, sharp-cliff, volatile-cellular, deep-congestion, bursty-mobile)

| Arm    | Runs (Done/Fail) | Total Stall (s) | Rebuffer % | Stall s/min | Stalls | Bitrate (kbps) | Switches (/min) | Startup p50 / p95 (ms) | Tier Minutes (360p / 480p / 720p) |
| ------ | ---------------: | --------------: | ---------: | ----------: | -----: | -------------: | --------------: | ---------------------: | --------------------------------: |
| a      |        16 (16/0) |           83.64 |      8.82% |        5.80 |     22 |           1405 |       85 (5.89) |             277 / 1189 |                7.06 / 3.79 / 3.57 |
| b      |        16 (16/0) |           26.53 |      2.80% |        1.73 |      6 |           1323 |       71 (4.62) |             289 / 1197 |                9.00 / 2.89 / 3.48 |
| c      |        16 (16/0) |           27.45 |      2.89% |        1.79 |      6 |           1337 |       83 (5.41) |             290 / 1195 |                8.23 / 3.81 / 3.31 |
| lowest |        16 (16/0) |           24.98 |      2.63% |        1.62 |      5 |            778 |        0 (0.00) |             284 / 1191 |               15.39 / 0.00 / 0.00 |

| Comparison           | Traces | Mean Stall Delta (ms)        | Relative Stall Reduction       | Bitrate Delta (kbps)      | Relative Bitrate Change         | Startup Delta (ms)    |
| -------------------- | -----: | ---------------------------- | ------------------------------ | ------------------------- | ------------------------------- | --------------------- |
| A vs C (product)     |     16 | -3513 [95% CI: -5700, -1532] | 67.2% [95% CI: 41.2%, 100.0%]  | -49 [95% CI: -102, -3]    | -3.6% [95% CI: -7.0%, -0.2%]    | +7 [95% CI: -5, +19]  |
| B vs C (ML delta)    |     16 | +57 [95% CI: -194, +364]     | -3.5% [95% CI: -16.5%, 100.0%] | +14 [95% CI: -33, +51]    | +1.1% [95% CI: -2.1%, +5.1%]    | -0 [95% CI: -7, +7]   |
| A vs Lowest (sanity) |     16 | -3666 [95% CI: -5883, -1699] | 70.1% [95% CI: 45.2%, 100.0%]  | -591 [95% CI: -920, -314] | -43.2% [95% CI: -53.7%, -29.7%] | +10 [95% CI: -1, +20] |

### Model & Policy Diagnostics (All Scripts)

| Arm | Decisions | Predictions | p50 MAE (ms) | p50 MedAE (ms) | p90 Pinball (ms) | p90 Coverage | Fallback Rate | Inference p50 / p95 / max (ms) |
| --- | --------: | ----------: | -----------: | -------------: | ---------------: | -----------: | ------------: | -----------------------------: |
| b   |       611 |         557 |        643.5 |          346.3 |              N/A |          N/A |         0.00% |                            N/A |
| c   |       597 |         559 |        355.1 |           88.7 |            191.5 |        83.4% |         4.02% |    0.00 / 0.10 / 0.40 (n=1791) |

### Per-Script Breakdown (Total Stall s / Time-Weighted Bitrate kbps)

| Script             | Traces | Policy A           | Policy B          | Policy C          | Lowest            |
| ------------------ | -----: | ------------------ | ----------------- | ----------------- | ----------------- |
| steady-fast        |      2 | 0.00s / 2631 kbps  | 0.00s / 2567 kbps | 0.00s / 2567 kbps | 0.00s / 778 kbps  |
| steady-constrained |      2 | 0.00s / 813 kbps   | 0.00s / 854 kbps  | 0.00s / 854 kbps  | 0.00s / 778 kbps  |
| outage             |      2 | 0.00s / 2082 kbps  | 0.00s / 2073 kbps | 0.00s / 1913 kbps | 0.00s / 778 kbps  |
| recovery           |      2 | 0.00s / 1307 kbps  | 0.00s / 1312 kbps | 0.00s / 1321 kbps | 0.00s / 778 kbps  |
| sharp-cliff        |      2 | 20.14s / 1228 kbps | 1.05s / 1108 kbps | 0.00s / 1127 kbps | 0.00s / 778 kbps  |
| volatile-cellular  |      2 | 11.45s / 967 kbps  | 0.00s / 850 kbps  | 0.00s / 972 kbps  | 0.00s / 778 kbps  |
| deep-congestion    |      2 | 35.32s / 851 kbps  | 25.48s / 778 kbps | 27.45s / 810 kbps | 24.98s / 778 kbps |
| bursty-mobile      |      2 | 16.73s / 1061 kbps | 0.00s / 905 kbps  | 0.00s / 991 kbps  | 0.00s / 778 kbps  |

### Failures

No run failures recorded in this split.

## Reproducibility

Regenerate this scorecard from the saved inputs:

```bash
pnpm --filter @bufferless/lab scorecard -- --dir reports/benchmark-v3
```
