import { describe, expect, it } from "vitest";

import {
  aggregateArmRuns,
  generateScorecard,
  pairedBootstrapComparison,
  pinballLoss,
  renderScorecardMarkdown,
  summarizeRunLog,
  type RawSessionLog,
} from "../src/benchmark/metrics.js";
import type {
  BenchmarkArm,
  BenchmarkGatesFile,
  BenchmarkManifest,
  BenchmarkRunSummary,
  BenchmarkRunsFile,
} from "../src/benchmark/types.js";
import { deriveGeneratedAtIso } from "../src/scorecard-cli.js";

function makeSessionLog(): RawSessionLog {
  return {
    runId: "run-1",
    startedAtIso: "2026-12-19T00:00:00.000Z",
    policyVersion: "policy-c-mlp-v1",
    modelVersion: "mlp-v1",
    records: [
      {
        kind: "playback",
        type: "startup",
        phase: "end",
        tMs: 800,
        mediaTimeS: 0,
        durationMs: 750,
        attemptToFirstFrameMs: 750,
      },
      {
        kind: "quality_change",
        tMs: 800,
        mediaTimeS: 0,
        mediaType: "video",
        from: null,
        to: { representationId: "360p", height: 360, bitrateBps: 800_000 },
      },
      {
        kind: "quality_change",
        tMs: 10_800,
        mediaTimeS: 10,
        mediaType: "video",
        from: { representationId: "360p", height: 360, bitrateBps: 800_000 },
        to: { representationId: "720p", height: 720, bitrateBps: 2_800_000 },
      },
      {
        kind: "playback",
        type: "rebuffer",
        phase: "start",
        tMs: 15_000,
        mediaTimeS: 14,
      },
      {
        kind: "playback",
        type: "rebuffer",
        phase: "end",
        tMs: 16_500,
        mediaTimeS: 14,
        durationMs: 1500,
      },
      {
        kind: "playback",
        type: "rebuffer",
        phase: "start",
        tMs: 29_500,
        mediaTimeS: 27,
      },
      {
        kind: "quality_decision",
        tMs: 1000,
        nextSegmentNumber: 2,
        chosenRepresentationId: "360p",
        reason: "highest_fitting_tier",
        predictedMs: 400,
        estimatorSource: "learned",
        modelVersion: "mlp-v1",
        fallbackReason: null,
        tiers: [
          {
            representationId: "360p",
            predictedMs: 400,
            p50Ms: 300,
            p90Ms: 400,
            fallbackReason: null,
          },
        ],
      },
      {
        kind: "quality_decision",
        tMs: 3000,
        nextSegmentNumber: 3,
        chosenRepresentationId: "360p",
        reason: "model_fallback",
        predictedMs: 500,
        estimatorSource: "throughput",
        modelVersion: null,
        fallbackReason: "worker_not_ready",
        tiers: [
          {
            representationId: "360p",
            predictedMs: 500,
            p50Ms: 350,
            p90Ms: 500,
            fallbackReason: "worker_not_ready",
          },
        ],
      },
      {
        kind: "download",
        segmentNumber: 2,
        representationId: "360p",
        mediaType: "video",
        requestedBytes: 200_000,
        transferredBytes: 200_000,
        predictedMs: 400,
        requestStartMs: 1010,
        completionMs: 1360,
        durationMs: 350,
        status: "completed",
      },
      {
        kind: "download",
        segmentNumber: 3,
        representationId: "360p",
        mediaType: "video",
        requestedBytes: 210_000,
        transferredBytes: 210_000,
        predictedMs: 500,
        requestStartMs: 3010,
        completionMs: 3610,
        durationMs: 600,
        status: "completed",
      },
    ],
    summary: {
      attemptToFirstFrameMs: 750,
      playedDurationMs: 27_000,
      rebufferCount: 1,
      rebufferDurationMs: 1500,
      downloads: { completed: 2, failed: 0, aborted: 0, abandoned: 0 },
    },
  };
}

function makeSyntheticRun(
  overrides: Partial<BenchmarkRunSummary>,
): BenchmarkRunSummary {
  return {
    runKey: "big-buck-bunny__gradual-slowdown__seed-201__a",
    traceKey: "big-buck-bunny:gradual-slowdown:seed-201",
    split: "holdout",
    clip: "big-buck-bunny",
    script: "gradual-slowdown",
    scriptVersion: "1.0.0",
    seed: 201,
    arm: "a",
    policyVersion: "stock-dashjs-5.3.0",
    modelVersion: null,
    startedAtIso: "2026-12-19T00:00:00.000Z",
    wallDurationMs: 60_000,
    status: "completed",
    errorMessage: null,
    startupDelayMs: 600,
    playedDurationMs: 55_000,
    rebufferCount: 2,
    rebufferDurationMs: 3000,
    rebufferRatio: 3000 / 58_000,
    stalledSecondsPerPlayedMinute: 3 / (55 / 60),
    timeWeightedBitrateKbps: 1800,
    minutesPerTier: { "360p": 0.2, "480p": 0.4, "720p": 0.3167 },
    qualitySwitchCount: 3,
    qualitySwitchesPerMinute: 3 / (55 / 60),
    deliveredBytes: 10_000_000,
    downloadCounts: { completed: 50, failed: 0, aborted: 0, abandoned: 0 },
    model: {
      predictionCount: 0,
      p50MaeMs: null,
      p50MedAeMs: null,
      p90PinballLossMs: null,
      p90EmpiricalCoverage: null,
      decisionCount: 0,
      fallbackCount: 0,
      fallbackRate: null,
      inferenceLatency: { count: 0, p50Ms: null, p95Ms: null, maxMs: null },
    },
    rawLogFile: null,
    proxyLogFile: null,
    ...overrides,
  };
}

describe("benchmark metrics & scorecard", () => {
  it("summarizes playback, open rebuffer at run end, quality timeline, and model accuracy", () => {
    const summary = summarizeRunLog({
      runKey: "big-buck-bunny__outage__seed-101__c",
      traceKey: "big-buck-bunny:outage:seed-101",
      split: "dev",
      clip: "big-buck-bunny",
      script: "outage",
      scriptVersion: "1.0.0",
      seed: 101,
      arm: "c",
      startedAtIso: "2026-12-19T00:00:00.000Z",
      wallDurationMs: 30_000,
      endNowMs: 30_000,
      finalMediaTimeS: 27,
      status: "completed",
      errorMessage: null,
      sessionLog: makeSessionLog(),
      inferenceStats: {
        status: "ready",
        modelVersion: "mlp-v1",
        predictions: 10,
        cacheHits: 8,
        workerRestarts: 0,
        latency: { count: 10, p50Ms: 1.2, p95Ms: 2.5, maxMs: 3.1 },
      },
      rawLogFile: null,
      proxyLogFile: null,
    });

    // 1500ms closed rebuffer + 500ms open rebuffer (30000 - 29500)
    expect(summary.rebufferCount).toBe(2);
    expect(summary.rebufferDurationMs).toBe(2000);
    expect(summary.startupDelayMs).toBe(750);
    expect(summary.playedDurationMs).toBe(27_000);
    expect(summary.qualitySwitchCount).toBe(1);
    // 10s @ 800 kbps + 17s @ 2800 kbps = (8000 + 47600) / 27 = 2059.26 kbps
    expect(summary.timeWeightedBitrateKbps).toBeCloseTo(2059.26, 1);
    expect(summary.deliveredBytes).toBe(410_000);

    // Model metrics: seg 2 (obs=350, p50=300, p90=400 -> err=50, covered=true)
    // seg 3 (obs=600, p50=350, p90=500 -> err=250, covered=false)
    expect(summary.model.predictionCount).toBe(2);
    expect(summary.model.p50MaeMs).toBeCloseTo(150, 2);
    expect(summary.model.p50MedAeMs).toBeCloseTo(150, 2);
    expect(summary.model.p90EmpiricalCoverage).toBeCloseTo(0.5, 4);
    expect(summary.model.p90PinballLossMs).toBeCloseTo(
      (pinballLoss(350, 400, 0.9) + pinballLoss(600, 500, 0.9)) / 2,
      4,
    );
    expect(summary.model.decisionCount).toBe(2);
    expect(summary.model.fallbackCount).toBe(1);
    expect(summary.model.fallbackRate).toBeCloseTo(0.5, 4);
    expect(summary.model.inferenceLatency.p95Ms).toBe(2.5);
  });

  it("computes deterministic trace-level paired bootstrap CIs", () => {
    const runs: BenchmarkRunSummary[] = [];
    for (const seed of [201, 202, 203, 204]) {
      const traceKey = `big-buck-bunny:gradual-slowdown:seed-${seed}`;
      runs.push(
        makeSyntheticRun({
          traceKey,
          seed,
          arm: "a",
          rebufferDurationMs: 4000 + (seed - 201) * 200,
          timeWeightedBitrateKbps: 1800,
          startupDelayMs: 600,
        }),
        makeSyntheticRun({
          traceKey,
          seed,
          arm: "c",
          rebufferDurationMs: 2000 + (seed - 201) * 100,
          timeWeightedBitrateKbps: 1750,
          startupDelayMs: 650,
        }),
      );
    }

    const cmp1 = pairedBootstrapComparison(runs, "a", "c", {
      resamples: 500,
      seed: 77,
    });
    const cmp2 = pairedBootstrapComparison(runs, "a", "c", {
      resamples: 500,
      seed: 77,
    });
    expect(cmp1).toEqual(cmp2);
    expect(cmp1.nTraces).toBe(4);
    expect(cmp1.stallReductionFraction.estimate).toBeCloseTo(0.5, 4);
    expect(cmp1.stallDeltaMs.estimate).toBeLessThan(0);
    expect(cmp1.stallDeltaMs.ciHigh!).toBeLessThan(0);
    expect(cmp1.bitrateDeltaKbps.estimate).toBeCloseTo(-50, 2);
    expect(cmp1.startupDeltaMs.estimate).toBeCloseTo(50, 2);
  });

  it("evaluates frozen gates accurately for both pass and fail cases", () => {
    const manifest: BenchmarkManifest = {
      schemaVersion: 1,
      benchmarkId: "benchmark-v1",
      split: "holdout",
      description: "test",
      createdAtIso: "2026-12-19T00:00:00.000Z",
      clips: ["big-buck-bunny"],
      scripts: ["gradual-slowdown", "steady-fast"],
      unstableScripts: ["gradual-slowdown"],
      seeds: [201, 202],
      excludedTrainingSeeds: [1, 2, 3, 4, 5, 6],
      arms: ["a", "b", "c", "lowest"],
      durationMs: 60_000,
      startupTimeoutMs: 20_000,
      runTimeoutMs: 90_000,
      concurrency: 2,
      traceStartEvent: "startRun_before_goto",
      cachePolicy: "disabled",
    };

    const gatesFile: BenchmarkGatesFile = {
      schemaVersion: 1,
      frozenAtIso: "2026-12-19T00:00:00.000Z",
      frozenFromSplit: "dev",
      devRunCount: 48,
      unstableScripts: ["gradual-slowdown"],
      bootstrapResamples: 200,
      bootstrapSeed: 2026,
      gates: {
        minStallReductionVsAUnstable: 0.15,
        requireStallImprovementVsBUnstable: true,
        maxBitrateDropVsA: 0.05,
        maxStartupP95RegressionMsVsA: 250,
        requireCompletionRateNoRegression: true,
      },
      notes: "frozen test gates",
    };

    const makeRunsFile = (
      cStallMs: number,
      cBitrateKbps: number,
    ): BenchmarkRunsFile => {
      const arms: Array<{
        arm: BenchmarkArm;
        stall: number;
        kbps: number;
        startup: number;
      }> = [
        { arm: "a", stall: 4000, kbps: 1800, startup: 600 },
        { arm: "b", stall: 3200, kbps: 1760, startup: 620 },
        { arm: "c", stall: cStallMs, kbps: cBitrateKbps, startup: 680 },
        { arm: "lowest", stall: 500, kbps: 800, startup: 500 },
      ];
      const runs: BenchmarkRunSummary[] = [];
      for (const script of manifest.scripts) {
        for (const seed of manifest.seeds) {
          for (const cfg of arms) {
            runs.push(
              makeSyntheticRun({
                script,
                seed,
                arm: cfg.arm,
                traceKey: `big-buck-bunny:${script}:seed-${seed}`,
                runKey: `big-buck-bunny__${script}__seed-${seed}__${cfg.arm}`,
                rebufferDurationMs: script === "steady-fast" ? 0 : cfg.stall,
                timeWeightedBitrateKbps: cfg.kbps,
                startupDelayMs: cfg.startup,
              }),
            );
          }
        }
      }
      return {
        schemaVersion: 1,
        benchmarkId: "benchmark-v1",
        split: "holdout",
        executedAtIso: "2026-12-19T00:00:00.000Z",
        gitCommit: "abc1234",
        chromiumVersion: "157.0",
        modelVersion: "mlp-v1",
        weightsSha256: "deadbeef",
        mediaSegmentsSha256: { "big-buck-bunny": "cafebabe" },
        scriptVersions: {
          "gradual-slowdown": { version: "1.0.0", sha256: "1111" },
          "steady-fast": { version: "1.0.0", sha256: "2222" },
        },
        manifest,
        runs,
      };
    };

    const passingCard = generateScorecard({
      devRuns: null,
      holdoutRuns: makeRunsFile(2500, 1750),
      gatesFile,
    });
    expect(passingCard.holdoutGateCheck?.overallPassed).toBe(true);

    const failingCard = generateScorecard({
      devRuns: null,
      holdoutRuns: makeRunsFile(3600, 1500),
      gatesFile,
    });
    expect(failingCard.holdoutGateCheck?.overallPassed).toBe(false);
    const failedIds = failingCard.holdoutGateCheck?.gates
      .filter((g) => !g.passed)
      .map((g) => g.id);
    expect(failedIds).toContain("stall_reduction_vs_a_unstable");
    expect(failedIds).toContain("stall_improvement_vs_b_unstable");
    expect(failedIds).toContain("bitrate_regression_vs_a");
  });

  it("includes failures explicitly in arm aggregates and split reports", () => {
    const runs = [
      makeSyntheticRun({ arm: "a", status: "completed", rebufferDurationMs: 1000 }),
      makeSyntheticRun({
        arm: "a",
        status: "startup_failure",
        errorMessage: "timeout",
        startupDelayMs: null,
        playedDurationMs: 0,
        rebufferDurationMs: 0,
      }),
    ];
    const agg = aggregateArmRuns("a", runs);
    expect(agg.runCount).toBe(2);
    expect(agg.completedCount).toBe(1);
    expect(agg.failedCount).toBe(1);
    expect(agg.failureBreakdown.startup_failure).toBe(1);
    expect(agg.completionRate).toBeCloseTo(0.5, 4);
  });

  it("produces an honest empty-run scorecard with zero sample numbers when no runs exist", () => {
    const report = generateScorecard({
      devRuns: null,
      holdoutRuns: null,
      gatesFile: null,
      generatedAtIso: "2026-12-19T00:00:00.000Z",
    });
    expect(report.hasRuns).toBe(false);
    expect(report.dev).toBeNull();
    expect(report.holdout).toBeNull();

    const md = renderScorecardMarkdown(report);
    expect(md).toContain("No benchmark runs have been executed yet.");
    expect(md).toContain("controlled network replay");
    expect(md).not.toContain("| Policy A |");
    expect(md).not.toContain("kbps");
  });

  it("derives a deterministic scorecard timestamp from the saved inputs", () => {
    const dev = { executedAtIso: "2026-12-19T05:00:09.472Z" } as BenchmarkRunsFile;
    const holdout = {
      executedAtIso: "2026-12-19T05:22:16.899Z",
    } as BenchmarkRunsFile;
    const gates = {
      frozenAtIso: "2026-12-19T05:00:43.904Z",
    } as BenchmarkGatesFile;

    expect(deriveGeneratedAtIso(dev, holdout, gates)).toBe("2026-12-19T05:22:16.899Z");
    expect(deriveGeneratedAtIso(dev, null, gates)).toBe("2026-12-19T05:00:09.472Z");
    expect(deriveGeneratedAtIso(null, null, gates)).toBe("2026-12-19T05:00:43.904Z");
    expect(deriveGeneratedAtIso(null, null, null)).toBe("1970-01-01T00:00:00.000Z");
  });
});
