/**
 * Recorded replay traces for the Compare page.
 *
 * Traces are static JSON files under /replays exported from recorded
 * benchmark-v4 holdout runs by the lab replays command. This module parses
 * and validates them and maps the shared replay clock to each recorded run's
 * state. It has no DOM dependencies so it can be unit tested directly.
 */

export type ReplayArmKey = "stock" | "bufferless";

export interface ReplayStall {
  startMs: number;
  endMs: number;
}

export type BufferPoint = [number, number];
export type QualityPoint = [number, number, number];

export interface ReplayDownload {
  startMs: number;
  endMs: number | null;
  segment: number;
  tier: string | null;
  status: string;
  observedMs: number | null;
  p50Ms: number | null;
  p90Ms: number | null;
  predictedMs: number | null;
}

export interface ReplayArmSummary {
  startupDelayMs: number | null;
  rebufferCount: number;
  rebufferDurationMs: number;
  totalStallMs: number;
  timeWeightedBitrateKbps: number | null;
  qualitySwitchCount: number;
  playedDurationMs: number;
}

export interface ReplayArmTrace {
  arm: "a" | "c";
  runKey: string;
  policyVersion: string;
  modelVersion: string | null;
  status: string;
  errorMessage: string | null;
  startupStartMs: number | null;
  firstFrameMs: number | null;
  startupDelayMs: number | null;
  firstFrameMediaTimeS: number;
  endMs: number;
  failureMs: number | null;
  fallbackToProgressiveMs: number | null;
  stalls: ReplayStall[];
  summary: ReplayArmSummary;
  buffer: BufferPoint[];
  quality: QualityPoint[];
  downloads: ReplayDownload[];
}

export interface ReplayTrace {
  schemaVersion: 1;
  scenarioId: string;
  evidenceType: "controlled_network_replay";
  benchmarkId: string;
  split: string;
  clip: string;
  script: string;
  scriptVersion: string;
  seed: number;
  gitCommit: string;
  modelVersion: string;
  durationMs: number;
  arms: Record<ReplayArmKey, ReplayArmTrace>;
}

export interface ReplayScenarioEntry {
  id: string;
  label: string;
  clip: string;
  clipTitle: string;
  script: string;
  scriptLabel: string;
  seed: number;
  recorded: boolean;
  file: string | null;
  hasFailure: boolean;
}

export interface ReplayIndex {
  schemaVersion: 1;
  evidenceType: "controlled_network_replay";
  benchmarkId: string;
  split: string;
  scenarios: ReplayScenarioEntry[];
}

export class ReplayFormatError extends Error {}

type Json = Record<string, unknown>;

function obj(value: unknown, what: string): Json {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new ReplayFormatError(what + " must be an object");
  }
  return value as Json;
}

function num(value: unknown, what: string): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new ReplayFormatError(what + " must be a finite number");
  }
  return value;
}

function numOrNull(value: unknown, what: string): number | null {
  return value === null || value === undefined ? null : num(value, what);
}

function str(value: unknown, what: string): string {
  if (typeof value !== "string") {
    throw new ReplayFormatError(what + " must be a string");
  }
  return value;
}

function strOrNull(value: unknown, what: string): string | null {
  return value === null || value === undefined ? null : str(value, what);
}

function arr(value: unknown, what: string): unknown[] {
  if (!Array.isArray(value)) {
    throw new ReplayFormatError(what + " must be an array");
  }
  return value;
}

function tuple(value: unknown, size: number, what: string): number[] {
  const list = arr(value, what);
  if (list.length !== size) {
    throw new ReplayFormatError(what + " must have " + size + " values");
  }
  return list.map((v, i) => num(v, what + "[" + i + "]"));
}

function parseArm(value: unknown, what: string): ReplayArmTrace {
  const a = obj(value, what);
  const summary = obj(a["summary"], what + ".summary");
  const arm = str(a["arm"], what + ".arm");
  if (arm !== "a" && arm !== "c") {
    throw new ReplayFormatError(what + ".arm must be 'a' or 'c'");
  }
  return {
    arm,
    runKey: str(a["runKey"], what + ".runKey"),
    policyVersion: str(a["policyVersion"], what + ".policyVersion"),
    modelVersion: strOrNull(a["modelVersion"], what + ".modelVersion"),
    status: str(a["status"], what + ".status"),
    errorMessage: strOrNull(a["errorMessage"], what + ".errorMessage"),
    startupStartMs: numOrNull(a["startupStartMs"], what + ".startupStartMs"),
    firstFrameMs: numOrNull(a["firstFrameMs"], what + ".firstFrameMs"),
    startupDelayMs: numOrNull(a["startupDelayMs"], what + ".startupDelayMs"),
    firstFrameMediaTimeS: num(
      a["firstFrameMediaTimeS"],
      what + ".firstFrameMediaTimeS",
    ),
    endMs: num(a["endMs"], what + ".endMs"),
    failureMs: numOrNull(a["failureMs"], what + ".failureMs"),
    fallbackToProgressiveMs: numOrNull(
      a["fallbackToProgressiveMs"],
      what + ".fallbackToProgressiveMs",
    ),
    stalls: arr(a["stalls"], what + ".stalls").map((s, i) => {
      const stall = obj(s, what + ".stalls[" + i + "]");
      return {
        startMs: num(stall["startMs"], what + ".stalls.startMs"),
        endMs: num(stall["endMs"], what + ".stalls.endMs"),
      };
    }),
    summary: {
      startupDelayMs: numOrNull(
        summary["startupDelayMs"],
        what + ".summary.startupDelayMs",
      ),
      rebufferCount: num(summary["rebufferCount"], what + ".summary.rebufferCount"),
      rebufferDurationMs: num(
        summary["rebufferDurationMs"],
        what + ".summary.rebufferDurationMs",
      ),
      totalStallMs: num(summary["totalStallMs"], what + ".summary.totalStallMs"),
      timeWeightedBitrateKbps: numOrNull(
        summary["timeWeightedBitrateKbps"],
        what + ".summary.timeWeightedBitrateKbps",
      ),
      qualitySwitchCount: num(
        summary["qualitySwitchCount"],
        what + ".summary.qualitySwitchCount",
      ),
      playedDurationMs: num(
        summary["playedDurationMs"],
        what + ".summary.playedDurationMs",
      ),
    },
    buffer: arr(a["buffer"], what + ".buffer").map(
      (p, i) => tuple(p, 2, what + ".buffer[" + i + "]") as BufferPoint,
    ),
    quality: arr(a["quality"], what + ".quality").map(
      (p, i) => tuple(p, 3, what + ".quality[" + i + "]") as QualityPoint,
    ),
    downloads: arr(a["downloads"], what + ".downloads").map((d, i) => {
      const w = what + ".downloads[" + i + "]";
      const dl = obj(d, w);
      return {
        startMs: num(dl["startMs"], w + ".startMs"),
        endMs: numOrNull(dl["endMs"], w + ".endMs"),
        segment: num(dl["segment"], w + ".segment"),
        tier: strOrNull(dl["tier"], w + ".tier"),
        status: str(dl["status"], w + ".status"),
        observedMs: numOrNull(dl["observedMs"], w + ".observedMs"),
        p50Ms: numOrNull(dl["p50Ms"], w + ".p50Ms"),
        p90Ms: numOrNull(dl["p90Ms"], w + ".p90Ms"),
        predictedMs: numOrNull(dl["predictedMs"], w + ".predictedMs"),
      };
    }),
  };
}

export function parseReplayTrace(value: unknown): ReplayTrace {
  const t = obj(value, "trace");
  if (t["schemaVersion"] !== 1) {
    throw new ReplayFormatError("unsupported trace schemaVersion");
  }
  if (t["evidenceType"] !== "controlled_network_replay") {
    throw new ReplayFormatError("trace evidenceType must be controlled_network_replay");
  }
  const arms = obj(t["arms"], "trace.arms");
  return {
    schemaVersion: 1,
    scenarioId: str(t["scenarioId"], "trace.scenarioId"),
    evidenceType: "controlled_network_replay",
    benchmarkId: str(t["benchmarkId"], "trace.benchmarkId"),
    split: str(t["split"], "trace.split"),
    clip: str(t["clip"], "trace.clip"),
    script: str(t["script"], "trace.script"),
    scriptVersion: str(t["scriptVersion"], "trace.scriptVersion"),
    seed: num(t["seed"], "trace.seed"),
    gitCommit: str(t["gitCommit"], "trace.gitCommit"),
    modelVersion: str(t["modelVersion"], "trace.modelVersion"),
    durationMs: num(t["durationMs"], "trace.durationMs"),
    arms: {
      stock: parseArm(arms["stock"], "trace.arms.stock"),
      bufferless: parseArm(arms["bufferless"], "trace.arms.bufferless"),
    },
  };
}

export function parseReplayIndex(value: unknown): ReplayIndex {
  const idx = obj(value, "index");
  if (idx["schemaVersion"] !== 1) {
    throw new ReplayFormatError("unsupported index schemaVersion");
  }
  return {
    schemaVersion: 1,
    evidenceType: "controlled_network_replay",
    benchmarkId: str(idx["benchmarkId"], "index.benchmarkId"),
    split: str(idx["split"], "index.split"),
    scenarios: arr(idx["scenarios"], "index.scenarios").map((s, i) => {
      const w = "index.scenarios[" + i + "]";
      const e = obj(s, w);
      const file = strOrNull(e["file"], w + ".file");
      const recorded = e["recorded"] === true && file !== null;
      return {
        id: str(e["id"], w + ".id"),
        label: str(e["label"], w + ".label"),
        clip: str(e["clip"], w + ".clip"),
        clipTitle: str(e["clipTitle"], w + ".clipTitle"),
        script: str(e["script"], w + ".script"),
        scriptLabel: str(e["scriptLabel"], w + ".scriptLabel"),
        seed: num(e["seed"], w + ".seed"),
        recorded,
        file: recorded ? file : null,
        hasFailure: e["hasFailure"] === true,
      };
    }),
  };
}

export type ScenarioSelection =
  | { kind: "recorded"; entry: ReplayScenarioEntry }
  | {
      kind: "unrun";
      entry: ReplayScenarioEntry | null;
      requestedId: string | null;
    };

/**
 * Picks the scenario named by the URL, or the first recorded one. A scenario
 * that is listed without recorded runs, or that is not listed at all, is
 * reported as unrun rather than replaced with another scenario.
 */
export function selectScenario(
  index: ReplayIndex,
  requestedId: string | null,
): ScenarioSelection {
  if (requestedId === null || requestedId === "") {
    const first = index.scenarios.find((s) => s.recorded);
    return first
      ? { kind: "recorded", entry: first }
      : { kind: "unrun", entry: null, requestedId: null };
  }
  const entry = index.scenarios.find((s) => s.id === requestedId) ?? null;
  if (entry && entry.recorded) {
    return { kind: "recorded", entry };
  }
  return { kind: "unrun", entry, requestedId };
}

export type ArmPhase =
  "loading" | "startup" | "playing" | "stalled" | "failed" | "ended";

export interface ArmReplayState {
  phase: ArmPhase;
  mediaTimeS: number;
  quality: { height: number; kbps: number } | null;
  bufferS: number | null;
}

export function clampClock(tMs: number, durationMs: number): number {
  if (!Number.isFinite(tMs)) {
    return 0;
  }
  return Math.min(Math.max(tMs, 0), durationMs);
}

/** Media time of the recorded playhead at replay time tMs. */
export function mediaTimeAt(arm: ReplayArmTrace, tMs: number): number {
  if (arm.firstFrameMs === null || tMs < arm.firstFrameMs) {
    return 0;
  }
  const limit = arm.failureMs ?? arm.endMs;
  const t = Math.min(tMs, limit);
  let stalled = 0;
  for (const s of arm.stalls) {
    stalled += Math.max(0, Math.min(t, s.endMs) - s.startMs);
  }
  return Math.max(
    0,
    arm.firstFrameMediaTimeS + (t - arm.firstFrameMs - stalled) / 1000,
  );
}

function lastAtOrBefore<T extends [number, ...number[]]>(
  points: T[],
  tMs: number,
): T | null {
  let found: T | null = null;
  for (const p of points) {
    if (p[0] <= tMs) {
      found = p;
    } else {
      break;
    }
  }
  return found;
}

/** Linear interpolation of the buffer series at tMs; null outside the recording. */
export function bufferAt(arm: ReplayArmTrace, tMs: number): number | null {
  const pts = arm.buffer;
  const first = pts[0];
  if (!first || tMs < first[0] || tMs > arm.endMs) {
    return null;
  }
  for (let i = 1; i < pts.length; i += 1) {
    const a = pts[i - 1]!;
    const b = pts[i]!;
    if (tMs <= b[0]) {
      if (b[0] === a[0]) {
        return b[1];
      }
      const f = (tMs - a[0]) / (b[0] - a[0]);
      return a[1] + f * (b[1] - a[1]);
    }
  }
  return pts[pts.length - 1]![1];
}

export function armStateAt(arm: ReplayArmTrace, tMs: number): ArmReplayState {
  const mediaTimeS = mediaTimeAt(arm, tMs);
  const q = lastAtOrBefore(arm.quality, Math.min(tMs, arm.failureMs ?? arm.endMs));
  const quality =
    q && arm.firstFrameMs !== null && tMs >= arm.firstFrameMs
      ? { height: q[1], kbps: q[2] }
      : null;
  const bufferS = bufferAt(arm, tMs);

  let phase: ArmPhase;
  if (arm.failureMs !== null && tMs >= arm.failureMs) {
    phase = "failed";
  } else if (tMs >= arm.endMs) {
    phase = "ended";
  } else if (arm.startupStartMs === null || tMs < arm.startupStartMs) {
    phase = "loading";
  } else if (arm.firstFrameMs === null || tMs < arm.firstFrameMs) {
    phase = "startup";
  } else if (arm.stalls.some((s) => tMs >= s.startMs && tMs < s.endMs)) {
    phase = "stalled";
  } else {
    phase = "playing";
  }
  return { phase, mediaTimeS, quality, bufferS };
}

/** Intervals where the pane shows no moving picture: startup and stalls. */
export function frozenIntervals(arm: ReplayArmTrace): ReplayStall[] {
  const out: ReplayStall[] = [];
  if (arm.firstFrameMs !== null && arm.firstFrameMs > 0) {
    out.push({ startMs: 0, endMs: arm.firstFrameMs });
  }
  out.push(...arm.stalls);
  return out;
}
