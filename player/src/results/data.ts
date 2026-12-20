/**
 * Parsing and filtering for the Results page. Everything shown on the page is
 * read from the committed benchmark-v5 artifacts served under /results-data/.
 */

export type ExperimentId = "controlledReplay" | "shadowTesting" | "liveAbPilot";
export type ExperimentStatus = "completed" | "unrun";
export type SplitName = "holdout" | "dev";
export type SubsetName = "all" | "unstable";
export type ArmName = "a" | "b" | "c" | "lowest";

export const EXPERIMENT_IDS: ExperimentId[] = [
  "controlledReplay",
  "shadowTesting",
  "liveAbPilot",
];
export const ARM_NAMES: ArmName[] = ["a", "b", "c", "lowest"];

export interface ExperimentEntry {
  id: ExperimentId;
  title: string;
  status: ExperimentStatus;
  benchmarkId: string | null;
  artifacts: Record<string, string>;
}

export interface ExperimentsManifest {
  schemaVersion: number;
  experiments: ExperimentEntry[];
}

export interface BootstrapCI {
  estimate: number | null;
  ciLow: number | null;
  ciHigh: number | null;
  nTraces: number;
}

export interface ModelSummary {
  predictionCount: number;
  p50MaeMs: number | null;
  p50MedAeMs: number | null;
  p90PinballLossMs: number | null;
  p90EmpiricalCoverage: number | null;
  decisionCount: number;
  fallbackCount: number;
  fallbackRate: number | null;
  inferenceP50Ms: number | null;
  inferenceP95Ms: number | null;
}

export interface ArmSummary {
  arm: ArmName;
  runCount: number;
  completedCount: number;
  failedCount: number;
  completionRate: number;
  totalRebufferMs: number;
  stalledSecondsPerPlayedMinute: number;
  startupMedianMs: number | null;
  startupP95Ms: number | null;
  timeWeightedBitrateKbps: number | null;
  totalQualitySwitches: number;
  qualitySwitchesPerMinute: number | null;
  minutesPerTier: Record<string, number>;
  model: ModelSummary;
}

export interface PairedComparison {
  baseline: string;
  candidate: string;
  nTraces: number;
  stallDeltaMs: BootstrapCI;
  stallReductionFraction: BootstrapCI;
  bitrateDeltaKbps: BootstrapCI;
  bitrateRelativeChange: BootstrapCI;
  startupDeltaMs: BootstrapCI;
}

export interface SubsetSummary {
  label: string;
  scripts: string[];
  traceCount: number;
  arms: Record<ArmName, ArmSummary>;
  comparisons: Record<"aVsC" | "bVsC" | "aVsLowest", PairedComparison>;
}

export interface SplitSummary {
  split: SplitName;
  executedAtIso: string;
  gitCommit: string;
  chromiumVersion: string;
  modelVersion: string;
  weightsSha256: string;
  clips: string[];
  seeds: number[];
  traceCount: number;
  runCount: number;
  subsets: Record<SubsetName, SubsetSummary>;
}

export interface GateResult {
  id: string;
  description: string;
  threshold: string;
  actual: string;
  passed: boolean;
}

export interface GateCheck {
  evaluatedOnSplit: string;
  gatesFrozenAtIso: string;
  overallPassed: boolean;
  gates: GateResult[];
  recommendation: string;
}

export interface Scorecard {
  generatedAtIso: string;
  evidenceType: string;
  disclaimer: string;
  splits: Record<SplitName, SplitSummary>;
  gateChecks: Record<SplitName, GateCheck>;
}

export interface RunRecord {
  runKey: string;
  split: string;
  clip: string;
  script: string;
  seed: number;
  arm: ArmName;
  policyVersion: string;
  status: string;
  errorMessage: string | null;
  startupDelayMs: number | null;
  rebufferDurationMs: number;
  timeWeightedBitrateKbps: number | null;
  qualitySwitchCount: number;
}

export interface RunFile {
  split: string;
  gitCommit: string;
  runs: RunRecord[];
}

export interface RunFilter {
  status: "all" | "failures" | "completed";
  arm: ArmName | "all";
  script: string;
  clip: string;
}

type Json = Record<string, unknown>;

function fail(what: string): never {
  throw new Error("Invalid results artifact: " + what);
}

function obj(value: unknown, what: string): Json {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    fail(what + " must be an object");
  }
  return value as Json;
}

function arr(value: unknown, what: string): unknown[] {
  if (!Array.isArray(value)) {
    fail(what + " must be an array");
  }
  return value;
}

function str(value: unknown, what: string): string {
  if (typeof value !== "string") {
    fail(what + " must be a string");
  }
  return value;
}

function num(value: unknown, what: string): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    fail(what + " must be a finite number");
  }
  return value;
}

function numOrNull(value: unknown, what: string): number | null {
  if (value === null || value === undefined) {
    return null;
  }
  return num(value, what);
}

function strOrNull(value: unknown, what: string): string | null {
  if (value === null || value === undefined) {
    return null;
  }
  return str(value, what);
}

function bool(value: unknown, what: string): boolean {
  if (typeof value !== "boolean") {
    fail(what + " must be a boolean");
  }
  return value;
}

function strList(value: unknown, what: string): string[] {
  return arr(value, what).map((item, i) => str(item, what + "[" + i + "]"));
}

function isArm(value: unknown): value is ArmName {
  return typeof value === "string" && (ARM_NAMES as string[]).includes(value);
}

export function parseExperimentsManifest(input: unknown): ExperimentsManifest {
  const root = obj(input, "experiments manifest");
  const experiments = arr(root.experiments, "experiments").map((raw, i) => {
    const entry = obj(raw, "experiments[" + i + "]");
    const id = str(entry.id, "experiments[" + i + "].id");
    if (!(EXPERIMENT_IDS as string[]).includes(id)) {
      fail("unknown experiment id " + id);
    }
    const status = str(entry.status, "experiments[" + i + "].status");
    if (status !== "completed" && status !== "unrun") {
      fail("unknown experiment status " + status);
    }
    const artifacts: Record<string, string> = {};
    if (entry.artifacts !== undefined) {
      for (const [key, value] of Object.entries(obj(entry.artifacts, "artifacts"))) {
        artifacts[key] = str(value, "artifacts." + key);
      }
    }
    if (status === "unrun" && Object.keys(artifacts).length > 0) {
      fail(id + " is unrun but lists artifacts");
    }
    return {
      id: id as ExperimentId,
      title: str(entry.title, "experiments[" + i + "].title"),
      status: status as ExperimentStatus,
      benchmarkId: strOrNull(entry.benchmarkId, "benchmarkId"),
      artifacts,
    };
  });
  for (const id of EXPERIMENT_IDS) {
    if (!experiments.some((entry) => entry.id === id)) {
      fail("experiments manifest is missing " + id);
    }
  }
  return { schemaVersion: num(root.schemaVersion, "schemaVersion"), experiments };
}

export function findExperiment(
  manifest: ExperimentsManifest,
  id: ExperimentId,
): ExperimentEntry {
  const entry = manifest.experiments.find((item) => item.id === id);
  if (!entry) {
    fail("experiments manifest is missing " + id);
  }
  return entry;
}

function parseCI(value: unknown, what: string): BootstrapCI {
  const ci = obj(value, what);
  return {
    estimate: numOrNull(ci.estimate, what + ".estimate"),
    ciLow: numOrNull(ci.ciLow, what + ".ciLow"),
    ciHigh: numOrNull(ci.ciHigh, what + ".ciHigh"),
    nTraces: num(ci.nTraces, what + ".nTraces"),
  };
}

function parseModel(value: unknown, what: string): ModelSummary {
  const m = obj(value, what);
  const latency =
    m.inferenceLatency === undefined
      ? {}
      : obj(m.inferenceLatency, what + ".inferenceLatency");
  return {
    predictionCount: num(m.predictionCount, what + ".predictionCount"),
    p50MaeMs: numOrNull(m.p50MaeMs, what + ".p50MaeMs"),
    p50MedAeMs: numOrNull(m.p50MedAeMs, what + ".p50MedAeMs"),
    p90PinballLossMs: numOrNull(m.p90PinballLossMs, what + ".p90PinballLossMs"),
    p90EmpiricalCoverage: numOrNull(
      m.p90EmpiricalCoverage,
      what + ".p90EmpiricalCoverage",
    ),
    decisionCount: num(m.decisionCount, what + ".decisionCount"),
    fallbackCount: num(m.fallbackCount, what + ".fallbackCount"),
    fallbackRate: numOrNull(m.fallbackRate, what + ".fallbackRate"),
    inferenceP50Ms: numOrNull(latency.p50Ms, what + ".inferenceLatency.p50Ms"),
    inferenceP95Ms: numOrNull(latency.p95Ms, what + ".inferenceLatency.p95Ms"),
  };
}

function parseArm(value: unknown, what: string): ArmSummary {
  const a = obj(value, what);
  const arm = str(a.arm, what + ".arm");
  if (!isArm(arm)) {
    fail(what + ".arm is unknown: " + arm);
  }
  const minutesPerTier: Record<string, number> = {};
  if (a.minutesPerTier !== undefined) {
    for (const [tier, minutes] of Object.entries(
      obj(a.minutesPerTier, what + ".minutesPerTier"),
    )) {
      minutesPerTier[tier] = num(minutes, what + ".minutesPerTier." + tier);
    }
  }
  return {
    arm,
    runCount: num(a.runCount, what + ".runCount"),
    completedCount: num(a.completedCount, what + ".completedCount"),
    failedCount: num(a.failedCount, what + ".failedCount"),
    completionRate: num(a.completionRate, what + ".completionRate"),
    totalRebufferMs: num(a.totalRebufferMs, what + ".totalRebufferMs"),
    stalledSecondsPerPlayedMinute: num(
      a.stalledSecondsPerPlayedMinute,
      what + ".stalledSecondsPerPlayedMinute",
    ),
    startupMedianMs: numOrNull(a.startupMedianMs, what + ".startupMedianMs"),
    startupP95Ms: numOrNull(a.startupP95Ms, what + ".startupP95Ms"),
    timeWeightedBitrateKbps: numOrNull(
      a.timeWeightedBitrateKbps,
      what + ".timeWeightedBitrateKbps",
    ),
    totalQualitySwitches: num(a.totalQualitySwitches, what + ".totalQualitySwitches"),
    qualitySwitchesPerMinute: numOrNull(
      a.qualitySwitchesPerMinute,
      what + ".qualitySwitchesPerMinute",
    ),
    minutesPerTier,
    model: parseModel(a.model, what + ".model"),
  };
}

function parseComparison(value: unknown, what: string): PairedComparison {
  const c = obj(value, what);
  return {
    baseline: str(c.baseline, what + ".baseline"),
    candidate: str(c.candidate, what + ".candidate"),
    nTraces: num(c.nTraces, what + ".nTraces"),
    stallDeltaMs: parseCI(c.stallDeltaMs, what + ".stallDeltaMs"),
    stallReductionFraction: parseCI(
      c.stallReductionFraction,
      what + ".stallReductionFraction",
    ),
    bitrateDeltaKbps: parseCI(c.bitrateDeltaKbps, what + ".bitrateDeltaKbps"),
    bitrateRelativeChange: parseCI(
      c.bitrateRelativeChange,
      what + ".bitrateRelativeChange",
    ),
    startupDeltaMs: parseCI(c.startupDeltaMs, what + ".startupDeltaMs"),
  };
}

function parseSubset(value: unknown, what: string): SubsetSummary {
  const s = obj(value, what);
  const armsRaw = obj(s.arms, what + ".arms");
  const arms = {} as Record<ArmName, ArmSummary>;
  for (const arm of ARM_NAMES) {
    arms[arm] = parseArm(armsRaw[arm], what + ".arms." + arm);
  }
  const cmp = obj(s.comparisons, what + ".comparisons");
  return {
    label: str(s.label, what + ".label"),
    scripts: strList(s.scripts, what + ".scripts"),
    traceCount: num(s.traceCount, what + ".traceCount"),
    arms,
    comparisons: {
      aVsC: parseComparison(cmp.aVsC, what + ".comparisons.aVsC"),
      bVsC: parseComparison(cmp.bVsC, what + ".comparisons.bVsC"),
      aVsLowest: parseComparison(cmp.aVsLowest, what + ".comparisons.aVsLowest"),
    },
  };
}

function parseSplit(value: unknown, split: SplitName): SplitSummary {
  const s = obj(value, split);
  return {
    split,
    executedAtIso: str(s.executedAtIso, split + ".executedAtIso"),
    gitCommit: str(s.gitCommit, split + ".gitCommit"),
    chromiumVersion: str(s.chromiumVersion, split + ".chromiumVersion"),
    modelVersion: str(s.modelVersion, split + ".modelVersion"),
    weightsSha256: str(s.weightsSha256, split + ".weightsSha256"),
    clips: strList(s.clips, split + ".clips"),
    seeds: arr(s.seeds, split + ".seeds").map((seed, i) =>
      num(seed, split + ".seeds[" + i + "]"),
    ),
    traceCount: num(s.traceCount, split + ".traceCount"),
    runCount: num(s.runCount, split + ".runCount"),
    subsets: {
      all: parseSubset(s.all, split + ".all"),
      unstable: parseSubset(s.unstable, split + ".unstable"),
    },
  };
}

function parseGateCheck(value: unknown, what: string): GateCheck {
  const g = obj(value, what);
  return {
    evaluatedOnSplit: str(g.evaluatedOnSplit, what + ".evaluatedOnSplit"),
    gatesFrozenAtIso: str(g.gatesFrozenAtIso, what + ".gatesFrozenAtIso"),
    overallPassed: bool(g.overallPassed, what + ".overallPassed"),
    recommendation: str(g.recommendation, what + ".recommendation"),
    gates: arr(g.gates, what + ".gates").map((raw, i) => {
      const gate = obj(raw, what + ".gates[" + i + "]");
      return {
        id: str(gate.id, "gate.id"),
        description: str(gate.description, "gate.description"),
        threshold: str(gate.threshold, "gate.threshold"),
        actual: str(gate.actual, "gate.actual"),
        passed: bool(gate.passed, "gate.passed"),
      };
    }),
  };
}

export function parseScorecard(input: unknown): Scorecard {
  const root = obj(input, "scorecard");
  return {
    generatedAtIso: str(root.generatedAtIso, "generatedAtIso"),
    evidenceType: str(root.evidenceType, "evidenceType"),
    disclaimer: str(root.disclaimer, "disclaimer"),
    splits: {
      holdout: parseSplit(root.holdout, "holdout"),
      dev: parseSplit(root.dev, "dev"),
    },
    gateChecks: {
      holdout: parseGateCheck(root.holdoutGateCheck, "holdoutGateCheck"),
      dev: parseGateCheck(root.devGateCheck, "devGateCheck"),
    },
  };
}

export function parseRunFile(input: unknown): RunFile {
  const root = obj(input, "run file");
  const runs = arr(root.runs, "runs").map((raw, i) => {
    const r = obj(raw, "runs[" + i + "]");
    const arm = str(r.arm, "runs[" + i + "].arm");
    if (!isArm(arm)) {
      fail("runs[" + i + "].arm is unknown: " + arm);
    }
    return {
      runKey: str(r.runKey, "runs[" + i + "].runKey"),
      split: str(r.split, "runs[" + i + "].split"),
      clip: str(r.clip, "runs[" + i + "].clip"),
      script: str(r.script, "runs[" + i + "].script"),
      seed: num(r.seed, "runs[" + i + "].seed"),
      arm,
      policyVersion: str(r.policyVersion, "runs[" + i + "].policyVersion"),
      status: str(r.status, "runs[" + i + "].status"),
      errorMessage: strOrNull(r.errorMessage, "runs[" + i + "].errorMessage"),
      startupDelayMs: numOrNull(r.startupDelayMs, "runs[" + i + "].startupDelayMs"),
      rebufferDurationMs: num(
        r.rebufferDurationMs,
        "runs[" + i + "].rebufferDurationMs",
      ),
      timeWeightedBitrateKbps: numOrNull(
        r.timeWeightedBitrateKbps,
        "runs[" + i + "].timeWeightedBitrateKbps",
      ),
      qualitySwitchCount: num(
        r.qualitySwitchCount,
        "runs[" + i + "].qualitySwitchCount",
      ),
    };
  });
  return {
    split: str(root.split, "split"),
    gitCommit: str(root.gitCommit, "gitCommit"),
    runs,
  };
}

export function isFailedRun(run: RunRecord): boolean {
  return run.status !== "completed";
}

export function filterRuns(runs: RunRecord[], filter: RunFilter): RunRecord[] {
  return runs.filter((run) => {
    if (filter.status === "failures" && !isFailedRun(run)) {
      return false;
    }
    if (filter.status === "completed" && isFailedRun(run)) {
      return false;
    }
    if (filter.arm !== "all" && run.arm !== filter.arm) {
      return false;
    }
    if (filter.script !== "all" && run.script !== filter.script) {
      return false;
    }
    if (filter.clip !== "all" && run.clip !== filter.clip) {
      return false;
    }
    return true;
  });
}

/** Scenario id used by the Compare page, e.g. big-buck-bunny__recovery__seed-201. */
export function scenarioIdForRun(run: RunRecord): string {
  return run.clip + "__" + run.script + "__seed-" + run.seed;
}

/** Ids of scenarios that have a recorded replay in /replays/index.json. */
export function parseRecordedScenarioIds(input: unknown): Set<string> {
  const root = obj(input, "replay index");
  const ids = new Set<string>();
  for (const raw of arr(root.scenarios, "replay index scenarios")) {
    const entry = obj(raw, "replay scenario");
    if (entry.recorded === true && typeof entry.id === "string") {
      ids.add(entry.id);
    }
  }
  return ids;
}

export function compareLinkForRun(
  run: RunRecord,
  recordedScenarioIds: ReadonlySet<string>,
): string | null {
  const id = scenarioIdForRun(run);
  return recordedScenarioIds.has(id)
    ? "/compare.html?scenario=" + encodeURIComponent(id)
    : null;
}

// Real-network shadow testing ----------------------------------------------

export interface ShadowLatency {
  p50: number | null;
  p95: number | null;
  max: number | null;
}

export interface ShadowMetrics {
  matchedChunks: number;
  skippedChunks: number | null;
  p50MaeMs: number | null;
  p50MedAeMs: number | null;
  p90Coverage: number | null;
  inferenceMs: ShadowLatency;
}

export interface ShadowSession {
  clip: string;
  url: string;
  playbackSeconds: number;
  policy: string | null;
  customQualityRule: string | null;
  metrics: ShadowMetrics;
}

export interface ShadowReport {
  id: string;
  executedAtIso: string;
  executedOnLocalDate: string | null;
  modelVersion: string;
  disclaimer: string;
  network: string;
  client: string;
  sessions: ShadowSession[];
  combined: ShadowMetrics;
}

function parseShadowMetrics(input: unknown, what: string): ShadowMetrics {
  const root = obj(input, what);
  const latency = obj(root.inferenceMs, what + ".inferenceMs");
  return {
    matchedChunks: num(root.matchedChunks, what + ".matchedChunks"),
    skippedChunks:
      root.skippedChunks === undefined
        ? null
        : numOrNull(root.skippedChunks, what + ".skippedChunks"),
    p50MaeMs: numOrNull(root.p50MaeMs, what + ".p50MaeMs"),
    p50MedAeMs: numOrNull(root.p50MedAeMs, what + ".p50MedAeMs"),
    p90Coverage: numOrNull(root.p90Coverage, what + ".p90Coverage"),
    inferenceMs: {
      p50: numOrNull(latency.p50, what + ".inferenceMs.p50"),
      p95: numOrNull(latency.p95, what + ".inferenceMs.p95"),
      max: numOrNull(latency.max, what + ".inferenceMs.max"),
    },
  };
}

export function parseShadowReport(input: unknown): ShadowReport {
  const root = obj(input, "shadow report");
  const environment = obj(root.environment, "shadow report environment");
  const sessions = arr(root.sessions, "shadow report sessions").map((raw, i) => {
    const session = obj(raw, "shadow sessions[" + i + "]");
    const policyConfig =
      session.policyConfig === undefined
        ? null
        : obj(session.policyConfig, "shadow sessions[" + i + "].policyConfig");
    return {
      clip: str(session.clip, "shadow sessions[" + i + "].clip"),
      url: str(session.url, "shadow sessions[" + i + "].url"),
      playbackSeconds: num(
        session.playbackSeconds,
        "shadow sessions[" + i + "].playbackSeconds",
      ),
      policy: policyConfig
        ? strOrNull(policyConfig.policy, "shadow sessions[" + i + "].policy")
        : null,
      customQualityRule: policyConfig
        ? strOrNull(
            policyConfig.customQualityRule,
            "shadow sessions[" + i + "].customQualityRule",
          )
        : null,
      metrics: parseShadowMetrics(
        session.summary,
        "shadow sessions[" + i + "].summary",
      ),
    };
  });
  if (sessions.length === 0) {
    fail("shadow report has no sessions");
  }
  return {
    id: str(root.id, "shadow report id"),
    executedAtIso: str(root.executedAtIso, "shadow report executedAtIso"),
    executedOnLocalDate:
      root.executedOnLocalDate === undefined
        ? null
        : str(root.executedOnLocalDate, "shadow report executedOnLocalDate"),
    modelVersion: str(root.modelVersion, "shadow report modelVersion"),
    disclaimer: str(root.disclaimer, "shadow report disclaimer"),
    network: str(environment.network, "shadow report environment.network"),
    client: str(environment.client, "shadow report environment.client"),
    sessions,
    combined: parseShadowMetrics(root.combined, "shadow report combined"),
  };
}

// Small opt-in A/B pilot -----------------------------------------------------

export interface PilotArmSummary {
  arm: string;
  label: string;
  sessions: number;
  completedSessions: number;
  completionRate: number;
  totalPlayedSeconds: number;
  totalStallMs: number;
  stallCount: number;
  startupMedianMs: number | null;
  startupMeanMs: number | null;
  startupMaxMs: number | null;
  qualitySwitches: number;
  failedDownloads: number;
  consoleErrors: number;
  failedRequests: number;
}

export interface PilotSessionSummary {
  index: number;
  clip: string;
  assignedArm: string;
  effectivePolicy: string;
  startupDelayMs: number | null;
  playedSeconds: number;
  stallMs: number;
  finalQuality: string | null;
  completed: boolean;
}

export interface PilotReport {
  id: string;
  executedAtIso: string;
  executedOnLocalDate: string | null;
  modelVersion: string;
  disclaimer: string;
  network: string;
  playback: string;
  assignmentMethod: string;
  pageAssignmentNote: string;
  sessions: PilotSessionSummary[];
  arms: { a: PilotArmSummary; c: PilotArmSummary };
  observations: string[];
}

function parsePilotArm(input: unknown, what: string): PilotArmSummary {
  const root = obj(input, what);
  return {
    arm: str(root.arm, what + ".arm"),
    label: str(root.label, what + ".label"),
    sessions: num(root.sessions, what + ".sessions"),
    completedSessions: num(root.completedSessions, what + ".completedSessions"),
    completionRate: num(root.completionRate, what + ".completionRate"),
    totalPlayedSeconds: num(root.totalPlayedSeconds, what + ".totalPlayedSeconds"),
    totalStallMs: num(root.totalStallMs, what + ".totalStallMs"),
    stallCount: num(root.stallCount, what + ".stallCount"),
    startupMedianMs: numOrNull(root.startupMedianMs, what + ".startupMedianMs"),
    startupMeanMs: numOrNull(root.startupMeanMs, what + ".startupMeanMs"),
    startupMaxMs: numOrNull(root.startupMaxMs, what + ".startupMaxMs"),
    qualitySwitches: num(root.qualitySwitches, what + ".qualitySwitches"),
    failedDownloads: num(root.failedDownloads, what + ".failedDownloads"),
    consoleErrors: num(root.consoleErrors, what + ".consoleErrors"),
    failedRequests: num(root.failedRequests, what + ".failedRequests"),
  };
}

export function parsePilotReport(input: unknown): PilotReport {
  const root = obj(input, "pilot report");
  const environment = obj(root.environment, "pilot report environment");
  const assignment = obj(root.assignment, "pilot report assignment");
  const arms = obj(root.arms, "pilot report arms");
  const sessions = arr(root.sessions, "pilot report sessions").map((raw, i) => {
    const s = obj(raw, "pilot sessions[" + i + "]");
    const what = "pilot sessions[" + i + "]";
    return {
      index: num(s.index, what + ".index"),
      clip: str(s.clip, what + ".clip"),
      assignedArm: str(s.assignedArm, what + ".assignedArm"),
      effectivePolicy: str(s.effectivePolicy, what + ".effectivePolicy"),
      startupDelayMs: numOrNull(s.startupDelayMs, what + ".startupDelayMs"),
      playedSeconds: num(s.playedSeconds, what + ".playedSeconds"),
      stallMs: num(s.stallMs, what + ".stallMs"),
      finalQuality: strOrNull(s.finalQuality, what + ".finalQuality"),
      completed: s.completed === true,
    };
  });
  if (sessions.length === 0) {
    fail("pilot report has no sessions");
  }
  return {
    id: str(root.id, "pilot report id"),
    executedAtIso: str(root.executedAtIso, "pilot report executedAtIso"),
    executedOnLocalDate:
      root.executedOnLocalDate === undefined
        ? null
        : str(root.executedOnLocalDate, "pilot report executedOnLocalDate"),
    modelVersion: str(root.modelVersion, "pilot report modelVersion"),
    disclaimer: str(root.disclaimer, "pilot report disclaimer"),
    network: str(environment.network, "pilot report environment.network"),
    playback: str(environment.playback, "pilot report environment.playback"),
    assignmentMethod: str(assignment.method, "pilot report assignment.method"),
    pageAssignmentNote: str(
      assignment.pageAssignmentNote,
      "pilot report assignment.pageAssignmentNote",
    ),
    sessions,
    arms: {
      a: parsePilotArm(arms.a, "pilot report arms.a"),
      c: parsePilotArm(arms.c, "pilot report arms.c"),
    },
    observations: arr(root.observations ?? [], "pilot report observations").map(
      (o, i) => str(o, "pilot report observations[" + i + "]"),
    ),
  };
}
