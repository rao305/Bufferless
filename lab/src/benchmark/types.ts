export const BENCHMARK_ARMS = ["a", "b", "c", "lowest"] as const;
export type BenchmarkArm = (typeof BENCHMARK_ARMS)[number];

export type BenchmarkSplit = "dev" | "holdout";

export type BenchmarkRunStatus =
  | "completed"
  | "startup_failure"
  | "playback_failure"
  | "timeout";

export interface BenchmarkManifest {
  schemaVersion: 1;
  benchmarkId: string;
  split: BenchmarkSplit;
  description: string;
  createdAtIso: string;
  clips: string[];
  scripts: string[];
  unstableScripts: string[];
  seeds: number[];
  excludedTrainingSeeds: number[];
  arms: BenchmarkArm[];
  durationMs: number;
  startupTimeoutMs: number;
  runTimeoutMs: number;
  concurrency: number;
  traceStartEvent: string;
  cachePolicy: string;
}

export interface BenchmarkGatesFile {
  schemaVersion: 1;
  frozenAtIso: string;
  frozenFromSplit: "dev";
  devRunCount: number;
  unstableScripts: string[];
  bootstrapResamples: number;
  bootstrapSeed: number;
  gates: {
    /** Minimum relative stall-time reduction for Policy C vs Policy A on unstable scripts (e.g. 0.15 = 15%). */
    minStallReductionVsAUnstable: number;
    /** Policy C must have strictly lower total stall time than Policy B on unstable scripts. */
    requireStallImprovementVsBUnstable: boolean;
    /** Maximum allowed relative time-weighted video bitrate drop for Policy C vs Policy A (e.g. 0.05 = 5%). */
    maxBitrateDropVsA: number;
    /** Maximum allowed p95 startup delay increase for Policy C vs Policy A in ms (e.g. 250). */
    maxStartupP95RegressionMsVsA: number;
    /** Policy C completion rate must be >= Policy A completion rate. */
    requireCompletionRateNoRegression: boolean;
  };
  notes: string;
}

export interface InferenceLatencySummary {
  count: number;
  p50Ms: number | null;
  p95Ms: number | null;
  maxMs: number | null;
}

export interface DownloadCounts {
  completed: number;
  failed: number;
  aborted: number;
  abandoned: number;
}

export interface ModelMetricsSummary {
  predictionCount: number;
  p50MaeMs: number | null;
  p50MedAeMs: number | null;
  p90PinballLossMs: number | null;
  p90EmpiricalCoverage: number | null;
  decisionCount: number;
  fallbackCount: number;
  fallbackRate: number | null;
  inferenceLatency: InferenceLatencySummary;
}

export interface BenchmarkRunSummary {
  runKey: string;
  traceKey: string;
  split: BenchmarkSplit;
  clip: string;
  script: string;
  scriptVersion: string;
  seed: number;
  arm: BenchmarkArm;
  policyVersion: string;
  modelVersion: string | null;
  startedAtIso: string;
  wallDurationMs: number;
  status: BenchmarkRunStatus;
  errorMessage: string | null;
  startupDelayMs: number | null;
  playedDurationMs: number;
  rebufferCount: number;
  rebufferDurationMs: number;
  rebufferRatio: number;
  stalledSecondsPerPlayedMinute: number | null;
  timeWeightedBitrateKbps: number | null;
  minutesPerTier: Record<string, number>;
  qualitySwitchCount: number;
  qualitySwitchesPerMinute: number | null;
  deliveredBytes: number;
  downloadCounts: DownloadCounts;
  model: ModelMetricsSummary;
  rawLogFile: string | null;
  proxyLogFile: string | null;
}

export interface BenchmarkRunsFile {
  schemaVersion: 1;
  benchmarkId: string;
  split: BenchmarkSplit;
  executedAtIso: string;
  gitCommit: string;
  chromiumVersion: string;
  modelVersion: string | null;
  weightsSha256: string | null;
  mediaSegmentsSha256: Record<string, string>;
  scriptVersions: Record<string, { version: string; sha256: string }>;
  manifest: BenchmarkManifest;
  runs: BenchmarkRunSummary[];
}

export interface ArmAggregate {
  arm: BenchmarkArm;
  runCount: number;
  completedCount: number;
  failedCount: number;
  failureBreakdown: Record<Exclude<BenchmarkRunStatus, "completed">, number>;
  completionRate: number;
  totalPlayedMs: number;
  totalPlayedMinutes: number;
  totalRebufferMs: number;
  meanRebufferMs: number;
  totalRebufferCount: number;
  rebufferRatio: number;
  rebufferPercent: number;
  stalledSecondsPerPlayedMinute: number | null;
  startupMedianMs: number | null;
  startupP95Ms: number | null;
  timeWeightedBitrateKbps: number | null;
  minutesPerTier: Record<string, number>;
  totalQualitySwitches: number;
  qualitySwitchesPerMinute: number | null;
  totalDeliveredBytes: number;
  model: ModelMetricsSummary;
}

export interface BootstrapCI {
  estimate: number | null;
  ciLow: number | null;
  ciHigh: number | null;
  nTraces: number;
}

export interface PairedComparison {
  baseline: BenchmarkArm;
  candidate: BenchmarkArm;
  nTraces: number;
  /** Candidate minus baseline mean stall ms per trace (negative = candidate stalls less). */
  stallDeltaMs: BootstrapCI;
  /** Relative stall reduction: (baseline - candidate) / baseline (positive = candidate stalls less). */
  stallReductionFraction: BootstrapCI;
  /** Candidate minus baseline time-weighted bitrate kbps (positive = higher bitrate). */
  bitrateDeltaKbps: BootstrapCI;
  /** Relative bitrate change: (candidate - baseline) / baseline. */
  bitrateRelativeChange: BootstrapCI;
  /** Candidate minus baseline startup delay ms (negative = faster startup). */
  startupDeltaMs: BootstrapCI;
}

export interface SubsetSummary {
  label: string;
  scripts: string[];
  traceCount: number;
  arms: Record<BenchmarkArm, ArmAggregate>;
  comparisons: {
    aVsC: PairedComparison;
    bVsC: PairedComparison;
    aVsLowest: PairedComparison;
  };
}

export interface GateResult {
  id: string;
  description: string;
  threshold: string;
  actual: string;
  passed: boolean;
}

export interface GateEvaluation {
  evaluatedOnSplit: BenchmarkSplit;
  gatesFrozenAtIso: string;
  overallPassed: boolean;
  gates: GateResult[];
  recommendation: string;
}

export interface SplitReport {
  split: BenchmarkSplit;
  executedAtIso: string;
  gitCommit: string;
  chromiumVersion: string;
  modelVersion: string | null;
  weightsSha256: string | null;
  mediaSegmentsSha256: Record<string, string>;
  scriptVersions: Record<string, { version: string; sha256: string }>;
  clips: string[];
  seeds: number[];
  excludedTrainingSeeds: number[];
  traceCount: number;
  runCount: number;
  all: SubsetSummary;
  unstable: SubsetSummary;
  steady: SubsetSummary;
  byScript: Record<string, SubsetSummary>;
  failures: Array<{
    runKey: string;
    traceKey: string;
    arm: BenchmarkArm;
    status: BenchmarkRunStatus;
    errorMessage: string | null;
  }>;
}

export interface ScorecardReport {
  schemaVersion: 1;
  generatedAtIso: string;
  evidenceType: "controlled_network_replay";
  disclaimer: string;
  hasRuns: boolean;
  dev: SplitReport | null;
  holdout: SplitReport | null;
  devGateCheck: GateEvaluation | null;
  holdoutGateCheck: GateEvaluation | null;
}
