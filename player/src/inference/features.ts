/**
 * Decision-time feature extraction for feature schema v1.
 *
 * This is a TypeScript port of ml/src/bufferless_ml/features.py. Feature order,
 * newest-first lag alignment (K = 5), and the log1p transforms match Python.
 * Unlike the Python training code, invalid inputs are rejected with an error
 * so the caller can fall back instead of feeding the model a silent 0.
 */

export const FEATURE_SCHEMA_VERSION = 1;
export const HISTORY_WINDOW = 5;

export const FEATURE_NAMES: readonly string[] = [
  "log_requested_bytes",
  "recent_bytes_lag_1_log",
  "recent_bytes_lag_2_log",
  "recent_bytes_lag_3_log",
  "recent_bytes_lag_4_log",
  "recent_bytes_lag_5_log",
  "recent_duration_ms_lag_1_log",
  "recent_duration_ms_lag_2_log",
  "recent_duration_ms_lag_3_log",
  "recent_duration_ms_lag_4_log",
  "recent_duration_ms_lag_5_log",
  "recent_throughput_kbps_log",
  "last_throughput_kbps_log",
  "recent_throughput_std_kbps_log",
  "has_throughput_std",
  "history_count_log",
  "has_history",
  "recent_window_fill",
  "last_completed_age_ms_log",
  "has_last_completed_age",
  "recent_failure_count",
  "naive_duration_ms_log",
  "has_naive_duration",
];

/** Decision-time inputs, using the field names of the training dataset rows. */
export interface DecisionTimeInputs {
  requested_bytes: number;
  /** Completed video download sizes in bytes, oldest first. */
  recent_bytes: readonly number[];
  /** Completed video download durations in ms, oldest first. */
  recent_durations_ms: readonly number[];
  recent_throughput_kbps: number | null;
  last_throughput_kbps: number | null;
  recent_throughput_std_kbps: number | null;
  history_count: number;
  last_completed_age_ms: number | null;
  recent_failure_count: number;
}

export type FeatureResult =
  { ok: true; features: number[] } | { ok: false; message: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Matches Python _log1p_nonneg for values that passed validation. */
function log1pNonNegative(value: number | null): number {
  if (value === null || value <= 0) {
    return 0;
  }
  return Math.log1p(value);
}

function optionalNonNegative(
  value: unknown,
  name: string,
  errors: string[],
): number | null {
  if (value === null) {
    return null;
  }
  if (typeof value !== "number" || !Number.isFinite(value)) {
    errors.push(name + " must be a finite number or null");
    return null;
  }
  if (value < 0) {
    errors.push(name + " must not be negative");
    return null;
  }
  return value;
}

function nonNegativeList(
  value: unknown,
  name: string,
  errors: string[],
): number[] | null {
  if (!Array.isArray(value)) {
    errors.push(name + " must be an array");
    return null;
  }
  const out: number[] = [];
  for (const item of value as unknown[]) {
    if (typeof item !== "number" || !Number.isFinite(item) || item < 0) {
      errors.push(name + " must contain only finite, non-negative numbers");
      return null;
    }
    out.push(item);
  }
  return out;
}

function nonNegativeCount(value: unknown, name: string, errors: string[]): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
    errors.push(name + " must be a non-negative integer");
    return 0;
  }
  return value;
}

/**
 * Validates decision-time inputs and builds the ordered schema-v1 feature
 * vector. Returns an error message instead of a vector for invalid inputs.
 */
export function extractFeatures(input: unknown): FeatureResult {
  if (!isRecord(input)) {
    return { ok: false, message: "inputs must be an object" };
  }
  const errors: string[] = [];

  const requested = input.requested_bytes;
  let requestedBytes = 0;
  if (typeof requested !== "number" || !Number.isFinite(requested) || requested <= 0) {
    errors.push("requested_bytes must be a positive finite number");
  } else {
    requestedBytes = requested;
  }

  const recentBytes = nonNegativeList(input.recent_bytes, "recent_bytes", errors);
  const recentDurations = nonNegativeList(
    input.recent_durations_ms,
    "recent_durations_ms",
    errors,
  );
  if (recentBytes && recentDurations && recentBytes.length !== recentDurations.length) {
    errors.push("recent_bytes and recent_durations_ms must have the same length");
  }

  const recentTp = optionalNonNegative(
    input.recent_throughput_kbps,
    "recent_throughput_kbps",
    errors,
  );
  const lastTp = optionalNonNegative(
    input.last_throughput_kbps,
    "last_throughput_kbps",
    errors,
  );
  const tpStd = optionalNonNegative(
    input.recent_throughput_std_kbps,
    "recent_throughput_std_kbps",
    errors,
  );
  const lastAge = optionalNonNegative(
    input.last_completed_age_ms,
    "last_completed_age_ms",
    errors,
  );
  const historyCount = nonNegativeCount(input.history_count, "history_count", errors);
  const failureCount = nonNegativeCount(
    input.recent_failure_count,
    "recent_failure_count",
    errors,
  );

  if (errors.length > 0 || !recentBytes || !recentDurations) {
    return { ok: false, message: errors.join("; ") };
  }

  // Keep the last K samples and align newest-first, so lag_1 is always the
  // most recent completed download.
  const bytesWindow = recentBytes.slice(-HISTORY_WINDOW);
  const durationWindow = recentDurations.slice(-HISTORY_WINDOW);
  const bytesLags = new Array<number>(HISTORY_WINDOW).fill(0);
  const durationLags = new Array<number>(HISTORY_WINDOW).fill(0);
  for (let lag = 0; lag < bytesWindow.length; lag += 1) {
    bytesLags[lag] = log1pNonNegative(bytesWindow[bytesWindow.length - 1 - lag]!);
    durationLags[lag] = log1pNonNegative(
      durationWindow[durationWindow.length - 1 - lag]!,
    );
  }

  const hasNaive = recentTp !== null && recentTp > 0;
  const naiveDurationLog = hasNaive ? Math.log1p((requestedBytes * 8.0) / recentTp) : 0;

  const features = [
    Math.log1p(requestedBytes),
    ...bytesLags,
    ...durationLags,
    log1pNonNegative(recentTp),
    log1pNonNegative(lastTp),
    log1pNonNegative(tpStd),
    input.recent_throughput_std_kbps !== null ? 1 : 0,
    log1pNonNegative(historyCount),
    historyCount > 0 ? 1 : 0,
    bytesWindow.length / HISTORY_WINDOW,
    log1pNonNegative(lastAge),
    input.last_completed_age_ms !== null ? 1 : 0,
    failureCount,
    naiveDurationLog,
    hasNaive ? 1 : 0,
  ];
  return { ok: true, features };
}

export interface CompletedDownload {
  bytes: number;
  /** Request-to-completion time in ms. */
  durationMs: number;
  /** Page clock time when the download finished. */
  completedAtMs: number;
}

/**
 * Builds decision-time inputs from download history, following
 * expected_features() in ml/src/bufferless_ml/dataset.py.
 *
 * completedVideo holds completed video downloads, oldest first.
 * attempts holds every download attempt of any type that ended before nowMs,
 * oldest first; failures among the last K of them are counted.
 */
export function buildDecisionTimeInputs(
  requestedBytes: number,
  completedVideo: readonly CompletedDownload[],
  attempts: readonly { completed: boolean }[],
  nowMs: number,
): DecisionTimeInputs {
  const recent = completedVideo.slice(-HISTORY_WINDOW);
  const throughputs = recent
    .filter((d) => d.durationMs > 0)
    .map((d) => (d.bytes * 8.0) / d.durationMs);
  let recentThroughput: number | null = null;
  if (throughputs.length > 0) {
    recentThroughput =
      throughputs.length / throughputs.reduce((sum, v) => sum + 1 / v, 0);
  }
  let std: number | null = null;
  if (throughputs.length >= 2) {
    const mean = throughputs.reduce((sum, v) => sum + v, 0) / throughputs.length;
    std = Math.sqrt(
      throughputs.reduce((sum, v) => sum + (v - mean) ** 2, 0) / throughputs.length,
    );
  }
  const last = completedVideo[completedVideo.length - 1];
  const lastThroughput =
    last && last.durationMs > 0 ? (last.bytes * 8.0) / last.durationMs : null;
  return {
    requested_bytes: requestedBytes,
    recent_bytes: recent.map((d) => d.bytes),
    recent_durations_ms: recent.map((d) => d.durationMs),
    recent_throughput_kbps: recentThroughput,
    last_throughput_kbps: lastThroughput,
    recent_throughput_std_kbps: std,
    history_count: completedVideo.length,
    last_completed_age_ms: last ? nowMs - last.completedAtMs : null,
    recent_failure_count: attempts.slice(-HISTORY_WINDOW).filter((a) => !a.completed)
      .length,
  };
}
