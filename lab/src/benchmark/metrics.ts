import { mulberry32 } from "../random.js";
import {
  BENCHMARK_ARMS,
  type ArmAggregate,
  type BenchmarkArm,
  type BenchmarkGatesFile,
  type BenchmarkRunStatus,
  type BenchmarkRunSummary,
  type BenchmarkRunsFile,
  type BenchmarkSplit,
  type BootstrapCI,
  type DownloadCounts,
  type GateEvaluation,
  type GateResult,
  type InferenceLatencySummary,
  type ModelMetricsSummary,
  type PairedComparison,
  type ScorecardReport,
  type SplitReport,
  type SubsetSummary,
} from "./types.js";

/** Minimal subset of player SessionLog consumed by the benchmark summarizer. */
export interface RawSessionLog {
  runId: string;
  startedAtIso: string;
  policyVersion: string;
  modelVersion: string | null;
  records: RawLogRecord[];
  summary: {
    attemptToFirstFrameMs: number | null;
    playedDurationMs: number;
    rebufferCount: number;
    rebufferDurationMs: number;
    downloads: DownloadCounts;
  };
}

export type RawLogRecord =
  | {
      kind: "playback";
      type: "startup" | "user_pause" | "seek" | "background" | "rebuffer";
      phase: "start" | "end" | "cancel";
      tMs: number;
      mediaTimeS: number;
      durationMs?: number;
      attemptToFirstFrameMs?: number;
    }
  | {
      kind: "quality_change";
      tMs: number;
      mediaTimeS: number;
      mediaType: "video" | "audio";
      from: {
        representationId: string | null;
        height: number | null;
        bitrateBps: number | null;
      } | null;
      to: {
        representationId: string | null;
        height: number | null;
        bitrateBps: number | null;
      };
    }
  | {
      kind: "quality_sample";
      tMs: number;
      mediaTimeS: number;
      quality: {
        representationId: string | null;
        height: number | null;
        bitrateBps: number | null;
      };
    }
  | {
      kind: "quality_decision";
      tMs: number;
      nextSegmentNumber: number | null;
      chosenRepresentationId: string;
      reason: string;
      predictedMs: number | null;
      estimatorSource: string;
      modelVersion?: string | null;
      fallbackReason?: string | null;
      tiers: Array<{
        representationId: string;
        predictedMs: number | null;
        p50Ms?: number | null;
        p90Ms?: number | null;
        fallbackReason?: string | null;
      }>;
    }
  | {
      kind: "download";
      segmentNumber: number | null;
      representationId: string | null;
      mediaType: "video" | "audio" | "init";
      requestedBytes: number | null;
      transferredBytes: number | null;
      predictedMs: number | null;
      requestStartMs: number;
      completionMs: number;
      durationMs: number | null;
      status: "completed" | "failed" | "aborted" | "abandoned";
    }
  | { kind: string; [key: string]: unknown };

export interface RawInferenceStats {
  status: string;
  modelVersion: string | null;
  predictions: number;
  cacheHits: number;
  workerRestarts: number;
  latency: InferenceLatencySummary;
}

export interface SummarizeRunInput {
  runKey: string;
  traceKey: string;
  split: BenchmarkSplit;
  clip: string;
  script: string;
  scriptVersion: string;
  seed: number;
  arm: BenchmarkArm;
  startedAtIso: string;
  wallDurationMs: number;
  endNowMs: number;
  finalMediaTimeS: number;
  status: BenchmarkRunStatus;
  errorMessage: string | null;
  sessionLog: RawSessionLog | null;
  inferenceStats: RawInferenceStats | null;
  rawLogFile: string | null;
  proxyLogFile: string | null;
}

export function quantile(sorted: number[], q: number): number | null {
  if (sorted.length === 0) {
    return null;
  }
  if (sorted.length === 1) {
    return sorted[0]!;
  }
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  const frac = pos - lo;
  return sorted[lo]! * (1 - frac) + sorted[hi]! * frac;
}

export function median(values: number[]): number | null {
  if (values.length === 0) {
    return null;
  }
  const sorted = [...values].sort((a, b) => a - b);
  return quantile(sorted, 0.5);
}

export function percentile(values: number[], q: number): number | null {
  if (values.length === 0) {
    return null;
  }
  const sorted = [...values].sort((a, b) => a - b);
  return quantile(sorted, q);
}

export function pinballLoss(y: number, yhat: number, q: number): number {
  const diff = y - yhat;
  return diff >= 0 ? q * diff : (q - 1) * diff;
}

function tierKey(quality: {
  representationId: string | null;
  height: number | null;
}): string {
  if (typeof quality.height === "number" && quality.height > 0) {
    return quality.height + "p";
  }
  return quality.representationId ?? "unknown";
}

function emptyModelMetrics(): ModelMetricsSummary {
  return {
    predictionCount: 0,
    p50MaeMs: null,
    p50MedAeMs: null,
    p90PinballLossMs: null,
    p90EmpiricalCoverage: null,
    decisionCount: 0,
    fallbackCount: 0,
    fallbackRate: null,
    inferenceLatency: { count: 0, p50Ms: null, p95Ms: null, maxMs: null },
  };
}

export function summarizeRunLog(input: SummarizeRunInput): BenchmarkRunSummary {
  const log = input.sessionLog;
  if (!log) {
    return {
      runKey: input.runKey,
      traceKey: input.traceKey,
      split: input.split,
      clip: input.clip,
      script: input.script,
      scriptVersion: input.scriptVersion,
      seed: input.seed,
      arm: input.arm,
      policyVersion: "unknown",
      modelVersion: input.inferenceStats?.modelVersion ?? null,
      startedAtIso: input.startedAtIso,
      wallDurationMs: Math.round(input.wallDurationMs),
      status: input.status,
      errorMessage: input.errorMessage,
      startupDelayMs: null,
      playedDurationMs: 0,
      rebufferCount: 0,
      rebufferDurationMs: 0,
      rebufferRatio: 0,
      stalledSecondsPerPlayedMinute: null,
      timeWeightedBitrateKbps: null,
      minutesPerTier: {},
      qualitySwitchCount: 0,
      qualitySwitchesPerMinute: null,
      deliveredBytes: 0,
      downloadCounts: { completed: 0, failed: 0, aborted: 0, abandoned: 0 },
      model: emptyModelMetrics(),
      rawLogFile: input.rawLogFile,
      proxyLogFile: input.proxyLogFile,
    };
  }

  // 1. Startup delay and rebuffer intervals (closing any open rebuffer at endNowMs)
  let startupDelayMs = log.summary.attemptToFirstFrameMs;
  let rebufferCount = 0;
  let rebufferDurationMs = 0;
  let openRebufferStartMs: number | null = null;

  for (const rec of log.records) {
    if (rec.kind !== "playback") {
      continue;
    }
    const pb = rec as Extract<RawLogRecord, { kind: "playback" }>;
    if (pb.type === "startup" && pb.phase === "end" && startupDelayMs === null) {
      startupDelayMs = pb.attemptToFirstFrameMs ?? pb.durationMs ?? null;
    }
    if (pb.type === "rebuffer") {
      if (pb.phase === "start") {
        rebufferCount += 1;
        openRebufferStartMs = pb.tMs;
      } else if (pb.phase === "end" || pb.phase === "cancel") {
        const dur =
          typeof pb.durationMs === "number"
            ? pb.durationMs
            : openRebufferStartMs !== null
              ? Math.max(0, pb.tMs - openRebufferStartMs)
              : 0;
        rebufferDurationMs += Math.max(0, dur);
        openRebufferStartMs = null;
      }
    }
  }
  if (openRebufferStartMs !== null && input.endNowMs > openRebufferStartMs) {
    rebufferDurationMs += input.endNowMs - openRebufferStartMs;
  }

  // 2. Played duration (media time advanced since 0 in no-seek benchmark)
  const playedDurationMs =
    startupDelayMs !== null
      ? Math.max(
          log.summary.playedDurationMs,
          Math.max(0, input.finalMediaTimeS * 1000),
        )
      : log.summary.playedDurationMs;
  const playedMediaS = playedDurationMs / 1000;

  const totalWatchMs = playedDurationMs + rebufferDurationMs;
  const rebufferRatio = totalWatchMs > 0 ? rebufferDurationMs / totalWatchMs : 0;
  const stalledSecondsPerPlayedMinute =
    playedDurationMs > 0
      ? rebufferDurationMs / 1000 / (playedDurationMs / 60_000)
      : null;

  // 3. Quality timeline (time-weighted video bitrate, minutes per tier, switches)
  interface QualityPoint {
    mediaTimeS: number;
    tMs: number;
    bitrateBps: number | null;
    tier: string;
  }
  const qualityPoints: QualityPoint[] = [];
  let qualitySwitchCount = 0;

  for (const rec of log.records) {
    if (rec.kind === "quality_change") {
      const qc = rec as Extract<RawLogRecord, { kind: "quality_change" }>;
      if (qc.mediaType !== "video") {
        continue;
      }
      if (
        qc.from !== null &&
        qc.from.representationId !== null &&
        qc.to.representationId !== null &&
        qc.from.representationId !== qc.to.representationId
      ) {
        qualitySwitchCount += 1;
      }
      qualityPoints.push({
        mediaTimeS: Math.max(0, qc.mediaTimeS),
        tMs: qc.tMs,
        bitrateBps: qc.to.bitrateBps,
        tier: tierKey(qc.to),
      });
    } else if (rec.kind === "quality_sample") {
      const qs = rec as Extract<RawLogRecord, { kind: "quality_sample" }>;
      qualityPoints.push({
        mediaTimeS: Math.max(0, qs.mediaTimeS),
        tMs: qs.tMs,
        bitrateBps: qs.quality.bitrateBps,
        tier: tierKey(qs.quality),
      });
    }
  }

  qualityPoints.sort((a, b) => a.mediaTimeS - b.mediaTimeS || a.tMs - b.tMs);

  let weightedBitrateSum = 0;
  let weightedBitrateTimeS = 0;
  const tierSeconds: Record<string, number> = {};

  if (qualityPoints.length > 0 && playedMediaS > 0) {
    // Attribute [0, firstPoint] to the first observed quality so full played media is covered.
    const first = qualityPoints[0]!;
    const leadS = Math.min(playedMediaS, Math.max(0, first.mediaTimeS));
    if (leadS > 0) {
      tierSeconds[first.tier] = (tierSeconds[first.tier] ?? 0) + leadS;
      if (typeof first.bitrateBps === "number" && first.bitrateBps > 0) {
        weightedBitrateSum += first.bitrateBps * leadS;
        weightedBitrateTimeS += leadS;
      }
    }
    for (let i = 0; i < qualityPoints.length; i += 1) {
      const cur = qualityPoints[i]!;
      const startS = Math.min(playedMediaS, Math.max(0, cur.mediaTimeS));
      const endS =
        i + 1 < qualityPoints.length
          ? Math.min(playedMediaS, Math.max(startS, qualityPoints[i + 1]!.mediaTimeS))
          : playedMediaS;
      const dt = Math.max(0, endS - startS);
      if (dt <= 0) {
        continue;
      }
      tierSeconds[cur.tier] = (tierSeconds[cur.tier] ?? 0) + dt;
      if (typeof cur.bitrateBps === "number" && cur.bitrateBps > 0) {
        weightedBitrateSum += cur.bitrateBps * dt;
        weightedBitrateTimeS += dt;
      }
    }
  }

  const timeWeightedBitrateKbps =
    weightedBitrateTimeS > 0 ? weightedBitrateSum / weightedBitrateTimeS / 1000 : null;
  const minutesPerTier: Record<string, number> = {};
  for (const [tier, sec] of Object.entries(tierSeconds).sort(([a], [b]) =>
    a.localeCompare(b),
  )) {
    minutesPerTier[tier] = Number((sec / 60).toFixed(4));
  }
  const qualitySwitchesPerMinute =
    playedDurationMs > 0 ? qualitySwitchCount / (playedDurationMs / 60_000) : null;

  // 4. Downloads & delivered bytes
  const downloadCounts: DownloadCounts = {
    completed: 0,
    failed: 0,
    aborted: 0,
    abandoned: 0,
  };
  let deliveredBytes = 0;

  const decisions: Array<Extract<RawLogRecord, { kind: "quality_decision" }>> = [];
  const videoCompletedDownloads: Array<Extract<RawLogRecord, { kind: "download" }>> =
    [];

  for (const rec of log.records) {
    if (rec.kind === "quality_decision") {
      decisions.push(rec as Extract<RawLogRecord, { kind: "quality_decision" }>);
    } else if (rec.kind === "download") {
      const dl = rec as Extract<RawLogRecord, { kind: "download" }>;
      downloadCounts[dl.status] = (downloadCounts[dl.status] ?? 0) + 1;
      if (dl.status === "completed") {
        deliveredBytes += dl.transferredBytes ?? dl.requestedBytes ?? 0;
        if (dl.mediaType === "video" && typeof dl.durationMs === "number") {
          videoCompletedDownloads.push(dl);
        }
      }
    }
  }

  // 5. Model & policy prediction metrics
  let fallbackCount = 0;
  for (const dec of decisions) {
    if (typeof dec.fallbackReason === "string" && dec.fallbackReason.length > 0) {
      fallbackCount += 1;
    }
  }

  const p50AbsErrors: number[] = [];
  const p90PinballLosses: number[] = [];
  let p90Covered = 0;

  for (const dl of videoCompletedDownloads) {
    const obs = dl.durationMs!;
    // Find latest decision at or before requestStartMs matching representationId
    let matchedTier: {
      predictedMs: number | null;
      p50Ms?: number | null;
      p90Ms?: number | null;
    } | null = null;
    for (let i = decisions.length - 1; i >= 0; i -= 1) {
      const dec = decisions[i]!;
      if (dec.tMs > dl.requestStartMs + 50) {
        continue;
      }
      if (
        dl.segmentNumber !== null &&
        dec.nextSegmentNumber !== null &&
        dec.nextSegmentNumber !== dl.segmentNumber
      ) {
        continue;
      }
      const tier = dec.tiers.find((t) => t.representationId === dl.representationId);
      if (tier) {
        matchedTier = tier;
        break;
      }
    }

    const p50 =
      matchedTier && typeof matchedTier.p50Ms === "number"
        ? matchedTier.p50Ms
        : matchedTier && typeof matchedTier.predictedMs === "number"
          ? matchedTier.predictedMs
          : typeof dl.predictedMs === "number"
            ? dl.predictedMs
            : null;
    const p90 =
      matchedTier && typeof matchedTier.p90Ms === "number" ? matchedTier.p90Ms : null;

    if (p50 !== null && Number.isFinite(p50)) {
      p50AbsErrors.push(Math.abs(obs - p50));
    }
    if (p90 !== null && Number.isFinite(p90)) {
      p90PinballLosses.push(pinballLoss(obs, p90, 0.9));
      if (obs <= p90) {
        p90Covered += 1;
      }
    }
  }

  const modelMetrics: ModelMetricsSummary = {
    predictionCount: p50AbsErrors.length,
    p50MaeMs:
      p50AbsErrors.length > 0
        ? p50AbsErrors.reduce((a, b) => a + b, 0) / p50AbsErrors.length
        : null,
    p50MedAeMs: median(p50AbsErrors),
    p90PinballLossMs:
      p90PinballLosses.length > 0
        ? p90PinballLosses.reduce((a, b) => a + b, 0) / p90PinballLosses.length
        : null,
    p90EmpiricalCoverage:
      p90PinballLosses.length > 0 ? p90Covered / p90PinballLosses.length : null,
    decisionCount: decisions.length,
    fallbackCount,
    fallbackRate: decisions.length > 0 ? fallbackCount / decisions.length : null,
    inferenceLatency: input.inferenceStats?.latency ?? {
      count: 0,
      p50Ms: null,
      p95Ms: null,
      maxMs: null,
    },
  };

  return {
    runKey: input.runKey,
    traceKey: input.traceKey,
    split: input.split,
    clip: input.clip,
    script: input.script,
    scriptVersion: input.scriptVersion,
    seed: input.seed,
    arm: input.arm,
    policyVersion: log.policyVersion,
    modelVersion: input.inferenceStats?.modelVersion ?? log.modelVersion,
    startedAtIso: input.startedAtIso,
    wallDurationMs: Math.round(input.wallDurationMs),
    status: input.status,
    errorMessage: input.errorMessage,
    startupDelayMs: startupDelayMs !== null ? Math.round(startupDelayMs) : null,
    playedDurationMs: Math.round(playedDurationMs),
    rebufferCount,
    rebufferDurationMs: Math.round(rebufferDurationMs),
    rebufferRatio: Number(rebufferRatio.toFixed(6)),
    stalledSecondsPerPlayedMinute:
      stalledSecondsPerPlayedMinute !== null
        ? Number(stalledSecondsPerPlayedMinute.toFixed(4))
        : null,
    timeWeightedBitrateKbps:
      timeWeightedBitrateKbps !== null
        ? Number(timeWeightedBitrateKbps.toFixed(2))
        : null,
    minutesPerTier,
    qualitySwitchCount,
    qualitySwitchesPerMinute:
      qualitySwitchesPerMinute !== null
        ? Number(qualitySwitchesPerMinute.toFixed(4))
        : null,
    deliveredBytes,
    downloadCounts,
    model: modelMetrics,
    rawLogFile: input.rawLogFile,
    proxyLogFile: input.proxyLogFile,
  };
}

export function aggregateArmRuns(
  arm: BenchmarkArm,
  runs: BenchmarkRunSummary[],
): ArmAggregate {
  const failureBreakdown: Record<Exclude<BenchmarkRunStatus, "completed">, number> = {
    startup_failure: 0,
    playback_failure: 0,
    timeout: 0,
  };
  let completedCount = 0;
  let totalPlayedMs = 0;
  let totalRebufferMs = 0;
  let totalRebufferCount = 0;
  let totalQualitySwitches = 0;
  let totalDeliveredBytes = 0;
  const startups: number[] = [];

  let weightedBitrateSum = 0;
  let weightedBitrateMs = 0;
  const minutesPerTier: Record<string, number> = {};

  let totalPredictions = 0;
  let p50MaeWeightedSum = 0;
  const runMedAes: number[] = [];
  let p90PinballWeightedSum = 0;
  let p90CovWeightedSum = 0;
  let p90Count = 0;
  let totalDecisions = 0;
  let totalFallbacks = 0;
  let latencyCount = 0;
  const latencyP50s: number[] = [];
  const latencyP95s: number[] = [];
  let latencyMax: number | null = null;

  for (const run of runs) {
    if (run.status === "completed") {
      completedCount += 1;
    } else {
      failureBreakdown[run.status] += 1;
    }
    totalPlayedMs += run.playedDurationMs;
    totalRebufferMs += run.rebufferDurationMs;
    totalRebufferCount += run.rebufferCount;
    totalQualitySwitches += run.qualitySwitchCount;
    totalDeliveredBytes += run.deliveredBytes;
    if (run.startupDelayMs !== null) {
      startups.push(run.startupDelayMs);
    }
    if (run.timeWeightedBitrateKbps !== null && run.playedDurationMs > 0) {
      weightedBitrateSum += run.timeWeightedBitrateKbps * run.playedDurationMs;
      weightedBitrateMs += run.playedDurationMs;
    }
    for (const [tier, mins] of Object.entries(run.minutesPerTier)) {
      minutesPerTier[tier] = Number(((minutesPerTier[tier] ?? 0) + mins).toFixed(4));
    }

    totalDecisions += run.model.decisionCount;
    totalFallbacks += run.model.fallbackCount;
    if (run.model.predictionCount > 0 && run.model.p50MaeMs !== null) {
      totalPredictions += run.model.predictionCount;
      p50MaeWeightedSum += run.model.p50MaeMs * run.model.predictionCount;
    }
    if (run.model.p50MedAeMs !== null) {
      runMedAes.push(run.model.p50MedAeMs);
    }
    if (
      run.model.predictionCount > 0 &&
      run.model.p90PinballLossMs !== null &&
      run.model.p90EmpiricalCoverage !== null
    ) {
      p90Count += run.model.predictionCount;
      p90PinballWeightedSum += run.model.p90PinballLossMs * run.model.predictionCount;
      p90CovWeightedSum += run.model.p90EmpiricalCoverage * run.model.predictionCount;
    }
    if (run.model.inferenceLatency.count > 0) {
      latencyCount += run.model.inferenceLatency.count;
      if (run.model.inferenceLatency.p50Ms !== null) {
        latencyP50s.push(run.model.inferenceLatency.p50Ms);
      }
      if (run.model.inferenceLatency.p95Ms !== null) {
        latencyP95s.push(run.model.inferenceLatency.p95Ms);
      }
      if (run.model.inferenceLatency.maxMs !== null) {
        latencyMax =
          latencyMax === null
            ? run.model.inferenceLatency.maxMs
            : Math.max(latencyMax, run.model.inferenceLatency.maxMs);
      }
    }
  }

  const runCount = runs.length;
  const failedCount = runCount - completedCount;
  const totalWatchMs = totalPlayedMs + totalRebufferMs;
  const rebufferRatio = totalWatchMs > 0 ? totalRebufferMs / totalWatchMs : 0;
  const totalPlayedMinutes = totalPlayedMs / 60_000;

  return {
    arm,
    runCount,
    completedCount,
    failedCount,
    failureBreakdown,
    completionRate: runCount > 0 ? completedCount / runCount : 0,
    totalPlayedMs,
    totalPlayedMinutes: Number(totalPlayedMinutes.toFixed(3)),
    totalRebufferMs,
    meanRebufferMs: runCount > 0 ? totalRebufferMs / runCount : 0,
    totalRebufferCount,
    rebufferRatio: Number(rebufferRatio.toFixed(6)),
    rebufferPercent: Number((rebufferRatio * 100).toFixed(3)),
    stalledSecondsPerPlayedMinute:
      totalPlayedMinutes > 0
        ? Number((totalRebufferMs / 1000 / totalPlayedMinutes).toFixed(4))
        : null,
    startupMedianMs: median(startups),
    startupP95Ms: percentile(startups, 0.95),
    timeWeightedBitrateKbps:
      weightedBitrateMs > 0
        ? Number((weightedBitrateSum / weightedBitrateMs).toFixed(2))
        : null,
    minutesPerTier,
    totalQualitySwitches,
    qualitySwitchesPerMinute:
      totalPlayedMinutes > 0
        ? Number((totalQualitySwitches / totalPlayedMinutes).toFixed(4))
        : null,
    totalDeliveredBytes,
    model: {
      predictionCount: totalPredictions,
      p50MaeMs:
        totalPredictions > 0
          ? Number((p50MaeWeightedSum / totalPredictions).toFixed(2))
          : null,
      p50MedAeMs:
        runMedAes.length > 0 ? Number((median(runMedAes) ?? 0).toFixed(2)) : null,
      p90PinballLossMs:
        p90Count > 0 ? Number((p90PinballWeightedSum / p90Count).toFixed(2)) : null,
      p90EmpiricalCoverage:
        p90Count > 0 ? Number((p90CovWeightedSum / p90Count).toFixed(4)) : null,
      decisionCount: totalDecisions,
      fallbackCount: totalFallbacks,
      fallbackRate:
        totalDecisions > 0
          ? Number((totalFallbacks / totalDecisions).toFixed(4))
          : null,
      inferenceLatency: {
        count: latencyCount,
        p50Ms:
          latencyP50s.length > 0 ? Number((median(latencyP50s) ?? 0).toFixed(3)) : null,
        p95Ms:
          latencyP95s.length > 0
            ? Number((percentile(latencyP95s, 0.95) ?? 0).toFixed(3))
            : null,
        maxMs: latencyMax !== null ? Number(latencyMax.toFixed(3)) : null,
      },
    },
  };
}

function bootstrapTraceStatistic<T>(
  pairs: T[],
  stat: (sample: T[]) => number | null,
  resamples: number,
  seed: number,
): BootstrapCI {
  const n = pairs.length;
  const estimate = stat(pairs);
  if (n === 0 || estimate === null) {
    return { estimate, ciLow: null, ciHigh: null, nTraces: n };
  }
  if (n === 1) {
    return { estimate, ciLow: estimate, ciHigh: estimate, nTraces: 1 };
  }
  const rng = mulberry32(seed);
  const draws: number[] = [];
  const sample: T[] = new Array(n);
  for (let r = 0; r < resamples; r += 1) {
    for (let i = 0; i < n; i += 1) {
      sample[i] = pairs[Math.floor(rng() * n)]!;
    }
    const val = stat(sample);
    if (val !== null && Number.isFinite(val)) {
      draws.push(val);
    }
  }
  if (draws.length === 0) {
    return { estimate, ciLow: null, ciHigh: null, nTraces: n };
  }
  draws.sort((a, b) => a - b);
  return {
    estimate,
    ciLow: quantile(draws, 0.025),
    ciHigh: quantile(draws, 0.975),
    nTraces: n,
  };
}

/**
 * Computes matched (clip, script, seed) paired deltas between baseline and
 * candidate arms, with 95% confidence intervals resampled at the trace/seed level.
 */
export function pairedBootstrapComparison(
  runs: BenchmarkRunSummary[],
  baseline: BenchmarkArm,
  candidate: BenchmarkArm,
  options: { resamples?: number; seed?: number } = {},
): PairedComparison {
  const resamples = options.resamples ?? 2000;
  const seed = options.seed ?? 42;

  const byTrace = new Map<
    string,
    { base?: BenchmarkRunSummary; cand?: BenchmarkRunSummary }
  >();
  for (const run of runs) {
    if (run.arm !== baseline && run.arm !== candidate) {
      continue;
    }
    const entry = byTrace.get(run.traceKey) ?? {};
    if (run.arm === baseline) {
      entry.base = run;
    } else {
      entry.cand = run;
    }
    byTrace.set(run.traceKey, entry);
  }

  const pairs: Array<{ base: BenchmarkRunSummary; cand: BenchmarkRunSummary }> = [];
  for (const key of [...byTrace.keys()].sort()) {
    const entry = byTrace.get(key)!;
    if (entry.base && entry.cand) {
      pairs.push({ base: entry.base, cand: entry.cand });
    }
  }

  const stallDeltaMs = bootstrapTraceStatistic(
    pairs,
    (sample) => {
      let sum = 0;
      for (const p of sample) {
        sum += p.cand.rebufferDurationMs - p.base.rebufferDurationMs;
      }
      return sum / sample.length;
    },
    resamples,
    seed + 1,
  );

  const stallReductionFraction = bootstrapTraceStatistic(
    pairs,
    (sample) => {
      let baseSum = 0;
      let candSum = 0;
      for (const p of sample) {
        baseSum += p.base.rebufferDurationMs;
        candSum += p.cand.rebufferDurationMs;
      }
      if (baseSum <= 0) {
        return null;
      }
      return (baseSum - candSum) / baseSum;
    },
    resamples,
    seed + 2,
  );

  const bitratePairs = pairs.filter(
    (p) =>
      p.base.timeWeightedBitrateKbps !== null &&
      p.cand.timeWeightedBitrateKbps !== null,
  );

  const bitrateDeltaKbps = bootstrapTraceStatistic(
    bitratePairs,
    (sample) => {
      let sum = 0;
      for (const p of sample) {
        sum += p.cand.timeWeightedBitrateKbps! - p.base.timeWeightedBitrateKbps!;
      }
      return sum / sample.length;
    },
    resamples,
    seed + 3,
  );

  const bitrateRelativeChange = bootstrapTraceStatistic(
    bitratePairs,
    (sample) => {
      let baseSum = 0;
      let candSum = 0;
      for (const p of sample) {
        baseSum += p.base.timeWeightedBitrateKbps!;
        candSum += p.cand.timeWeightedBitrateKbps!;
      }
      if (baseSum <= 0) {
        return null;
      }
      return (candSum - baseSum) / baseSum;
    },
    resamples,
    seed + 4,
  );

  const startupPairs = pairs.filter(
    (p) => p.base.startupDelayMs !== null && p.cand.startupDelayMs !== null,
  );

  const startupDeltaMs = bootstrapTraceStatistic(
    startupPairs,
    (sample) => {
      let sum = 0;
      for (const p of sample) {
        sum += p.cand.startupDelayMs! - p.base.startupDelayMs!;
      }
      return sum / sample.length;
    },
    resamples,
    seed + 5,
  );

  return {
    baseline,
    candidate,
    nTraces: pairs.length,
    stallDeltaMs,
    stallReductionFraction,
    bitrateDeltaKbps,
    bitrateRelativeChange,
    startupDeltaMs,
  };
}

function buildSubsetSummary(
  label: string,
  scripts: string[],
  runs: BenchmarkRunSummary[],
  bootstrapResamples: number,
  bootstrapSeed: number,
): SubsetSummary {
  const traceKeys = new Set(runs.map((r) => r.traceKey));
  const arms = {} as Record<BenchmarkArm, ArmAggregate>;
  for (const arm of BENCHMARK_ARMS) {
    arms[arm] = aggregateArmRuns(
      arm,
      runs.filter((r) => r.arm === arm),
    );
  }
  return {
    label,
    scripts,
    traceCount: traceKeys.size,
    arms,
    comparisons: {
      aVsC: pairedBootstrapComparison(runs, "a", "c", {
        resamples: bootstrapResamples,
        seed: bootstrapSeed,
      }),
      bVsC: pairedBootstrapComparison(runs, "b", "c", {
        resamples: bootstrapResamples,
        seed: bootstrapSeed + 100,
      }),
      aVsLowest: pairedBootstrapComparison(runs, "a", "lowest", {
        resamples: bootstrapResamples,
        seed: bootstrapSeed + 200,
      }),
    },
  };
}

export function buildSplitReport(
  runsFile: BenchmarkRunsFile,
  options: { bootstrapResamples?: number; bootstrapSeed?: number } = {},
): SplitReport {
  const bootstrapResamples = options.bootstrapResamples ?? 2000;
  const bootstrapSeed = options.bootstrapSeed ?? 2026;
  const { manifest, runs } = runsFile;
  const unstableSet = new Set(manifest.unstableScripts);
  const steadyScripts = manifest.scripts.filter((s) => !unstableSet.has(s));

  const unstableRuns = runs.filter((r) => unstableSet.has(r.script));
  const steadyRuns = runs.filter((r) => !unstableSet.has(r.script));

  const byScript: Record<string, SubsetSummary> = {};
  for (const script of manifest.scripts) {
    const scriptRuns = runs.filter((r) => r.script === script);
    byScript[script] = buildSubsetSummary(
      script,
      [script],
      scriptRuns,
      bootstrapResamples,
      bootstrapSeed + script.length * 17,
    );
  }

  const failures = runs
    .filter((r) => r.status !== "completed")
    .map((r) => ({
      runKey: r.runKey,
      traceKey: r.traceKey,
      arm: r.arm,
      status: r.status,
      errorMessage: r.errorMessage,
    }));

  const traceKeys = new Set(runs.map((r) => r.traceKey));

  return {
    split: runsFile.split,
    executedAtIso: runsFile.executedAtIso,
    gitCommit: runsFile.gitCommit,
    chromiumVersion: runsFile.chromiumVersion,
    modelVersion: runsFile.modelVersion,
    weightsSha256: runsFile.weightsSha256,
    mediaSegmentsSha256: runsFile.mediaSegmentsSha256,
    scriptVersions: runsFile.scriptVersions,
    clips: manifest.clips,
    seeds: manifest.seeds,
    excludedTrainingSeeds: manifest.excludedTrainingSeeds,
    traceCount: traceKeys.size,
    runCount: runs.length,
    all: buildSubsetSummary(
      "all",
      manifest.scripts,
      runs,
      bootstrapResamples,
      bootstrapSeed,
    ),
    unstable: buildSubsetSummary(
      "unstable",
      manifest.unstableScripts,
      unstableRuns,
      bootstrapResamples,
      bootstrapSeed + 1000,
    ),
    steady: buildSubsetSummary(
      "steady",
      steadyScripts,
      steadyRuns,
      bootstrapResamples,
      bootstrapSeed + 2000,
    ),
    byScript,
    failures,
  };
}

export function evaluateGates(
  splitReport: SplitReport,
  gatesFile: BenchmarkGatesFile,
): GateEvaluation {
  const g = gatesFile.gates;
  const unstableA = splitReport.unstable.arms.a;
  const unstableB = splitReport.unstable.arms.b;
  const unstableC = splitReport.unstable.arms.c;
  const allA = splitReport.all.arms.a;
  const allC = splitReport.all.arms.c;

  const gates: GateResult[] = [];

  // Gate 1: >= 15% stall reduction vs Policy A on unstable set
  const stallReductionVsA =
    unstableA.totalRebufferMs > 0
      ? (unstableA.totalRebufferMs - unstableC.totalRebufferMs) /
        unstableA.totalRebufferMs
      : null;
  const gate1Passed =
    stallReductionVsA !== null && stallReductionVsA >= g.minStallReductionVsAUnstable;
  gates.push({
    id: "stall_reduction_vs_a_unstable",
    description: "Policy C stall-time reduction vs Policy A on unstable scripts",
    threshold: `>= ${(g.minStallReductionVsAUnstable * 100).toFixed(1)}% reduction`,
    actual:
      stallReductionVsA !== null
        ? `${(stallReductionVsA * 100).toFixed(1)}% (${(unstableA.totalRebufferMs / 1000).toFixed(2)}s -> ${(unstableC.totalRebufferMs / 1000).toFixed(2)}s)`
        : `N/A (Policy A had 0.00s stall; Policy C had ${(unstableC.totalRebufferMs / 1000).toFixed(2)}s)`,
    passed: gate1Passed,
  });

  // Gate 2: Improvement over Policy B on unstable set
  const stallDiffVsB = unstableC.totalRebufferMs - unstableB.totalRebufferMs;
  const gate2Passed = !g.requireStallImprovementVsBUnstable || stallDiffVsB < 0;
  gates.push({
    id: "stall_improvement_vs_b_unstable",
    description: "Policy C stall time vs Policy B (ML delta) on unstable scripts",
    threshold: "Policy C total stall < Policy B total stall",
    actual: `${(unstableB.totalRebufferMs / 1000).toFixed(2)}s (B) vs ${(unstableC.totalRebufferMs / 1000).toFixed(2)}s (C), delta ${(stallDiffVsB / 1000).toFixed(2)}s`,
    passed: gate2Passed,
  });

  // Gate 3: <= 5% lower time-weighted bitrate vs Policy A across all scripts
  const bitrateChange =
    allA.timeWeightedBitrateKbps !== null &&
    allC.timeWeightedBitrateKbps !== null &&
    allA.timeWeightedBitrateKbps > 0
      ? (allC.timeWeightedBitrateKbps - allA.timeWeightedBitrateKbps) /
        allA.timeWeightedBitrateKbps
      : null;
  const gate3Passed = bitrateChange !== null && bitrateChange >= -g.maxBitrateDropVsA;
  gates.push({
    id: "bitrate_regression_vs_a",
    description: "Policy C time-weighted video bitrate vs Policy A (all scripts)",
    threshold: `>= -${(g.maxBitrateDropVsA * 100).toFixed(1)}%`,
    actual:
      bitrateChange !== null
        ? `${bitrateChange >= 0 ? "+" : ""}${(bitrateChange * 100).toFixed(1)}% (${allA.timeWeightedBitrateKbps!.toFixed(0)} -> ${allC.timeWeightedBitrateKbps!.toFixed(0)} kbps)`
        : "N/A (missing bitrate)",
    passed: gate3Passed,
  });

  // Gate 4: <= 250 ms worse p95 startup delay vs Policy A across all scripts
  const startupP95Delta =
    allA.startupP95Ms !== null && allC.startupP95Ms !== null
      ? allC.startupP95Ms - allA.startupP95Ms
      : null;
  const gate4Passed =
    startupP95Delta !== null && startupP95Delta <= g.maxStartupP95RegressionMsVsA;
  gates.push({
    id: "startup_p95_regression_vs_a",
    description: "Policy C p95 startup delay vs Policy A (all scripts)",
    threshold: `<= +${g.maxStartupP95RegressionMsVsA} ms`,
    actual:
      startupP95Delta !== null
        ? `${startupP95Delta >= 0 ? "+" : ""}${startupP95Delta.toFixed(0)} ms (${allA.startupP95Ms!.toFixed(0)} -> ${allC.startupP95Ms!.toFixed(0)} ms)`
        : "N/A (missing startup delay)",
    passed: gate4Passed,
  });

  // Gate 5: Completion rate no regression vs Policy A
  const gate5Passed =
    !g.requireCompletionRateNoRegression || allC.completionRate >= allA.completionRate;
  gates.push({
    id: "completion_rate_no_regression",
    description: "Policy C completion rate vs Policy A (all scripts)",
    threshold: "Policy C completion rate >= Policy A completion rate",
    actual: `${(allA.completionRate * 100).toFixed(1)}% (A) vs ${(allC.completionRate * 100).toFixed(1)}% (C)`,
    passed: gate5Passed,
  });

  const overallPassed = gates.every((gate) => gate.passed);
  const recommendation = overallPassed
    ? "All frozen benchmark gates passed on controlled network replay. Keep publicDefaultPolicy as Policy A until real-network shadow testing is completed."
    : "One or more frozen benchmark gates failed. Do not enable Policy C for public playback; keep publicDefaultPolicy as Policy A and mlEnabled as false.";

  return {
    evaluatedOnSplit: splitReport.split,
    gatesFrozenAtIso: gatesFile.frozenAtIso,
    overallPassed,
    gates,
    recommendation,
  };
}

export function generateScorecard(input: {
  devRuns: BenchmarkRunsFile | null;
  holdoutRuns: BenchmarkRunsFile | null;
  gatesFile: BenchmarkGatesFile | null;
  generatedAtIso?: string;
}): ScorecardReport {
  const generatedAtIso = input.generatedAtIso ?? new Date().toISOString();
  const bootstrapResamples = input.gatesFile?.bootstrapResamples ?? 2000;
  const bootstrapSeed = input.gatesFile?.bootstrapSeed ?? 2026;

  const dev =
    input.devRuns && input.devRuns.runs.length > 0
      ? buildSplitReport(input.devRuns, { bootstrapResamples, bootstrapSeed })
      : null;
  const holdout =
    input.holdoutRuns && input.holdoutRuns.runs.length > 0
      ? buildSplitReport(input.holdoutRuns, {
          bootstrapResamples,
          bootstrapSeed: bootstrapSeed + 5000,
        })
      : null;

  const hasRuns = dev !== null || holdout !== null;
  const devGateCheck =
    dev && input.gatesFile ? evaluateGates(dev, input.gatesFile) : null;
  const holdoutGateCheck =
    holdout && input.gatesFile ? evaluateGates(holdout, input.gatesFile) : null;

  return {
    schemaVersion: 1,
    generatedAtIso,
    evidenceType: "controlled_network_replay",
    disclaimer:
      "All numbers in this report come from controlled network replay (local userspace pacing proxy + desktop Chromium). They are not real-network shadow testing or live viewer A/B evidence.",
    hasRuns,
    dev,
    holdout,
    devGateCheck,
    holdoutGateCheck,
  };
}

function fmtNum(val: number | null, digits = 1, suffix = ""): string {
  if (val === null || !Number.isFinite(val)) {
    return "N/A";
  }
  return val.toFixed(digits) + suffix;
}

function fmtPct(val: number | null, digits = 1): string {
  if (val === null || !Number.isFinite(val)) {
    return "N/A";
  }
  return (val * 100).toFixed(digits) + "%";
}

function fmtCI(ci: BootstrapCI, format: (v: number) => string): string {
  if (ci.estimate === null) {
    return "N/A";
  }
  const est = format(ci.estimate);
  if (ci.ciLow === null || ci.ciHigh === null) {
    return est;
  }
  return `${est} [95% CI: ${format(ci.ciLow)}, ${format(ci.ciHigh)}]`;
}

function renderArmTable(subset: SubsetSummary): string[] {
  const lines: string[] = [];
  lines.push(
    "| Arm | Runs (Done/Fail) | Total Stall (s) | Rebuffer % | Stall s/min | Stalls | Bitrate (kbps) | Switches (/min) | Startup p50 / p95 (ms) | Tier Minutes (360p / 480p / 720p) |",
  );
  lines.push("| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |");
  for (const arm of BENCHMARK_ARMS) {
    const a = subset.arms[arm];
    const m360 = (a.minutesPerTier["360p"] ?? 0).toFixed(2);
    const m480 = (a.minutesPerTier["480p"] ?? 0).toFixed(2);
    const m720 = (a.minutesPerTier["720p"] ?? 0).toFixed(2);
    lines.push(
      `| ${arm} | ${a.runCount} (${a.completedCount}/${a.failedCount}) | ${(a.totalRebufferMs / 1000).toFixed(2)} | ${a.rebufferPercent.toFixed(2)}% | ${fmtNum(a.stalledSecondsPerPlayedMinute, 2)} | ${a.totalRebufferCount} | ${fmtNum(a.timeWeightedBitrateKbps, 0)} | ${a.totalQualitySwitches} (${fmtNum(a.qualitySwitchesPerMinute, 2)}) | ${fmtNum(a.startupMedianMs, 0)} / ${fmtNum(a.startupP95Ms, 0)} | ${m360} / ${m480} / ${m720} |`,
    );
  }
  return lines;
}

function renderComparisonTable(subset: SubsetSummary): string[] {
  const lines: string[] = [];
  lines.push(
    "| Comparison | Traces | Mean Stall Delta (ms) | Relative Stall Reduction | Bitrate Delta (kbps) | Relative Bitrate Change | Startup Delta (ms) |",
  );
  lines.push("| --- | ---: | --- | --- | --- | --- | --- |");
  const entries: Array<[string, PairedComparison]> = [
    ["A vs C (product)", subset.comparisons.aVsC],
    ["B vs C (ML delta)", subset.comparisons.bVsC],
    ["A vs Lowest (sanity)", subset.comparisons.aVsLowest],
  ];
  for (const [label, cmp] of entries) {
    lines.push(
      `| ${label} | ${cmp.nTraces} | ${fmtCI(cmp.stallDeltaMs, (v) => `${v >= 0 ? "+" : ""}${v.toFixed(0)}`)} | ${fmtCI(cmp.stallReductionFraction, (v) => `${(v * 100).toFixed(1)}%`)} | ${fmtCI(cmp.bitrateDeltaKbps, (v) => `${v >= 0 ? "+" : ""}${v.toFixed(0)}`)} | ${fmtCI(cmp.bitrateRelativeChange, (v) => `${v >= 0 ? "+" : ""}${(v * 100).toFixed(1)}%`)} | ${fmtCI(cmp.startupDeltaMs, (v) => `${v >= 0 ? "+" : ""}${v.toFixed(0)}`)} |`,
    );
  }
  return lines;
}

function renderModelTable(subset: SubsetSummary): string[] {
  const lines: string[] = [];
  lines.push(
    "| Arm | Decisions | Predictions | p50 MAE (ms) | p50 MedAE (ms) | p90 Pinball (ms) | p90 Coverage | Fallback Rate | Inference p50 / p95 / max (ms) |",
  );
  lines.push("| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |");
  for (const arm of ["b", "c"] as const) {
    const m = subset.arms[arm].model;
    const lat = m.inferenceLatency;
    const latStr =
      lat.count > 0
        ? `${fmtNum(lat.p50Ms, 2)} / ${fmtNum(lat.p95Ms, 2)} / ${fmtNum(lat.maxMs, 2)} (n=${lat.count})`
        : "N/A";
    lines.push(
      `| ${arm} | ${m.decisionCount} | ${m.predictionCount} | ${fmtNum(m.p50MaeMs, 1)} | ${fmtNum(m.p50MedAeMs, 1)} | ${fmtNum(m.p90PinballLossMs, 1)} | ${fmtPct(m.p90EmpiricalCoverage, 1)} | ${fmtPct(m.fallbackRate, 2)} | ${latStr} |`,
    );
  }
  return lines;
}

function renderGateSection(title: string, evalResult: GateEvaluation): string[] {
  const lines: string[] = [];
  lines.push("## " + title);
  lines.push("");
  lines.push(
    "- **Verdict**: **" +
      (evalResult.overallPassed ? "PASS" : "FAIL") +
      "** (evaluated on `" +
      evalResult.evaluatedOnSplit +
      "`; gates frozen at `" +
      evalResult.gatesFrozenAtIso +
      "`)",
  );
  lines.push("- **Recommendation**: " + evalResult.recommendation);
  lines.push("");
  lines.push("| Gate | Threshold | Actual | Result |");
  lines.push("| --- | --- | --- | --- |");
  for (const g of evalResult.gates) {
    lines.push(
      "| " +
        g.description +
        " | " +
        g.threshold +
        " | " +
        g.actual +
        " | " +
        (g.passed ? "PASS" : "FAIL") +
        " |",
    );
  }
  lines.push("");
  return lines;
}

function renderSplitSection(split: SplitReport): string[] {
  const lines: string[] = [];
  const label =
    split.split === "holdout" ? "Holdout Evaluation" : "Development Evaluation";
  lines.push("## " + label + " (`" + split.split + "`)");
  lines.push("");
  lines.push(
    "- **Independent traces**: " +
      split.traceCount +
      " (" +
      split.runCount +
      " total runs across 4 arms; clips: " +
      split.clips.join(", ") +
      "; seeds: " +
      split.seeds.join(", ") +
      ")",
  );
  lines.push(
    "- **Training seed separation**: excluded `lab-v1` seeds [" +
      split.excludedTrainingSeeds.join(", ") +
      "]",
  );
  lines.push(
    "- **Provenance**: commit `" +
      split.gitCommit +
      "`, Chromium `" +
      split.chromiumVersion +
      "`, model `" +
      (split.modelVersion ?? "none") +
      "`, weights SHA-256 `" +
      (split.weightsSha256 ? split.weightsSha256.slice(0, 16) + "..." : "N/A") +
      "`",
  );
  const segHashes = Object.entries(split.mediaSegmentsSha256)
    .map(([clip, sha]) => clip + "=" + sha.slice(0, 12) + "...")
    .join(", ");
  if (segHashes) {
    lines.push("- **Media `segments.json` SHA-256**: " + segHashes);
  }
  lines.push("");

  lines.push("### Unstable Set (" + split.unstable.scripts.join(", ") + ")");
  lines.push("");
  lines.push(...renderArmTable(split.unstable));
  lines.push("");
  lines.push(...renderComparisonTable(split.unstable));
  lines.push("");

  lines.push("### All Scripts (" + split.all.scripts.join(", ") + ")");
  lines.push("");
  lines.push(...renderArmTable(split.all));
  lines.push("");
  lines.push(...renderComparisonTable(split.all));
  lines.push("");

  lines.push("### Model & Policy Diagnostics (All Scripts)");
  lines.push("");
  lines.push(...renderModelTable(split.all));
  lines.push("");

  lines.push("### Per-Script Breakdown (Total Stall s / Time-Weighted Bitrate kbps)");
  lines.push("");
  lines.push("| Script | Traces | Policy A | Policy B | Policy C | Lowest |");
  lines.push("| --- | ---: | --- | --- | --- | --- |");
  for (const [script, sub] of Object.entries(split.byScript)) {
    const cell = (arm: BenchmarkArm) => {
      const a = sub.arms[arm];
      return (
        (a.totalRebufferMs / 1000).toFixed(2) +
        "s / " +
        fmtNum(a.timeWeightedBitrateKbps, 0) +
        " kbps"
      );
    };
    lines.push(
      "| " +
        script +
        " | " +
        sub.traceCount +
        " | " +
        cell("a") +
        " | " +
        cell("b") +
        " | " +
        cell("c") +
        " | " +
        cell("lowest") +
        " |",
    );
  }
  lines.push("");

  lines.push("### Failures");
  lines.push("");
  if (split.failures.length === 0) {
    lines.push("No run failures recorded in this split.");
  } else {
    lines.push("| Run Key | Trace | Arm | Status | Error |");
    lines.push("| --- | --- | --- | --- | --- |");
    for (const f of split.failures) {
      lines.push(
        "| " +
          f.runKey +
          " | " +
          f.traceKey +
          " | " +
          f.arm +
          " | " +
          f.status +
          " | " +
          (f.errorMessage ?? "") +
          " |",
      );
    }
  }
  lines.push("");
  return lines;
}

export function renderScorecardMarkdown(
  report: ScorecardReport,
  reportDir = "reports/benchmark-v1",
): string {
  const lines: string[] = [];
  lines.push("# Bufferless Controlled A/B/C Benchmark Scorecard");
  lines.push("");
  lines.push("> **Evidence Scope — Controlled Network Replay**: " + report.disclaimer);
  lines.push("");
  lines.push("Generated at: `" + report.generatedAtIso + "`");
  lines.push("");

  if (!report.hasRuns) {
    lines.push("## Status");
    lines.push("");
    lines.push("No benchmark runs have been executed yet.");
    lines.push("");
    lines.push(
      "Run the benchmark harness to generate development and holdout results, then regenerate this scorecard with:",
    );
    lines.push("");
    lines.push("```bash");
    lines.push("pnpm --filter @bufferless/lab scorecard -- --dir " + reportDir);
    lines.push("```");
    lines.push("");
    return lines.join("\n");
  }

  if (report.holdoutGateCheck) {
    lines.push(
      ...renderGateSection("Frozen Gate Verdict (Holdout)", report.holdoutGateCheck),
    );
  }
  if (report.devGateCheck) {
    lines.push(
      ...renderGateSection("Development Gate Check (Dev)", report.devGateCheck),
    );
  }
  if (report.holdout) {
    lines.push(...renderSplitSection(report.holdout));
  }
  if (report.dev) {
    lines.push(...renderSplitSection(report.dev));
  }

  lines.push("## Reproducibility");
  lines.push("");
  lines.push("Regenerate this scorecard from the saved inputs:");
  lines.push("");
  lines.push("```bash");
  lines.push("pnpm --filter @bufferless/lab scorecard -- --dir " + reportDir);
  lines.push("```");
  lines.push("");
  return lines.join("\n");
}
