import type { InferenceStatus, PredictionOutcome } from "../inference/client.js";
import {
  buildDecisionTimeInputs,
  type DecisionTimeInputs,
} from "../inference/features.js";
import {
  RecentThroughputEstimator,
  type DownloadSample,
  type DownloadTimeEstimate,
  type DownloadTimeEstimateInput,
  type DownloadTimeEstimator,
} from "./estimator.js";

export const LEARNED_ESTIMATOR_SOURCE = "mlp-v3-p90";
export const DEFAULT_MODEL_VERSION = "mlp-v3";
export const DEFAULT_AGE_QUANTIZATION_MS = 500;
export const DEFAULT_MAX_AGE_MS = 60_000;
export const DEFAULT_PREWARM_AGE_OFFSETS_MS = [
  0, 500, 1000, 1500, 2000, 2500, 3000, 3500, 4000,
] as const;

/** Minimal InferenceClient surface needed by the learned estimator. */
export interface InferenceClientLike {
  getStatus(): InferenceStatus;
  getModelVersion(): string | null;
  predictNow(input: unknown): PredictionOutcome;
  prewarm(inputs: readonly unknown[]): void;
}

export interface PrewarmTierInput {
  representationId: string;
  candidateBytes: number;
}

export interface PrewarmParams {
  tiers: readonly PrewarmTierInput[];
  recentDownloads: readonly DownloadSample[];
  recentAttempts?: readonly { completed: boolean }[];
  nowMs: number;
}

export interface LearnedDownloadTimeEstimatorOptions {
  client?: InferenceClientLike | null;
  /** Fallback estimator used whenever the model is not ready, failed, or misses cache. */
  fallbackEstimator?: DownloadTimeEstimator;
  /** Quantization step for last_completed_age_ms so prewarmed cache entries hit synchronously. */
  ageQuantizationMs?: number;
  /** Upper bound applied to quantized last_completed_age_ms. */
  maxAgeMs?: number;
  /** Age offsets (ms) prewarmed ahead of the current quantized age. */
  prewarmAgeOffsetsMs?: readonly number[];
  /** Model version string expected from the worker. */
  expectedModelVersion?: string;
}

/**
 * Quantizes last_completed_age_ms into fixed buckets so prewarmed predictions
 * hit the InferenceClient cache synchronously instead of missing on 1 ms drift.
 */
export function quantizeAgeMs(
  ageMs: number | null,
  stepMs = DEFAULT_AGE_QUANTIZATION_MS,
  maxAgeMs = DEFAULT_MAX_AGE_MS,
): number | null {
  if (ageMs === null || !Number.isFinite(ageMs)) {
    return null;
  }
  const clamped = Math.min(maxAgeMs, Math.max(0, ageMs));
  if (!(stepMs > 0)) {
    return clamped;
  }
  return Math.floor(clamped / stepMs) * stepMs;
}

/**
 * Policy C estimator backed by the background Web Worker MLP.
 *
 * Uses the conservative 90th-percentile (p90Ms) download-time prediction for
 * tier selection while preserving both p50Ms and p90Ms for logging and the
 * inspector. Never blocks a segment request: if the worker is not ready,
 * crashed, rejected, or misses cache, it falls back immediately to the
 * throughput estimator and records the fallback reason.
 */
export class LearnedDownloadTimeEstimator implements DownloadTimeEstimator {
  readonly source = LEARNED_ESTIMATOR_SOURCE;
  private client: InferenceClientLike | null;
  private readonly fallbackEstimator: DownloadTimeEstimator;
  private readonly ageQuantizationMs: number;
  private readonly maxAgeMs: number;
  private readonly prewarmAgeOffsetsMs: readonly number[];
  private readonly expectedModelVersion: string;

  constructor(options: LearnedDownloadTimeEstimatorOptions = {}) {
    this.client = options.client ?? null;
    this.fallbackEstimator =
      options.fallbackEstimator ?? new RecentThroughputEstimator();
    this.ageQuantizationMs = options.ageQuantizationMs ?? DEFAULT_AGE_QUANTIZATION_MS;
    this.maxAgeMs = options.maxAgeMs ?? DEFAULT_MAX_AGE_MS;
    this.prewarmAgeOffsetsMs =
      options.prewarmAgeOffsetsMs ?? DEFAULT_PREWARM_AGE_OFFSETS_MS;
    this.expectedModelVersion = options.expectedModelVersion ?? DEFAULT_MODEL_VERSION;
  }

  /** Attaches or detaches the lazily loaded InferenceClient. */
  setClient(client: InferenceClientLike | null): void {
    this.client = client;
  }

  getClient(): InferenceClientLike | null {
    return this.client;
  }

  get modelVersion(): string | null {
    if (!this.client || this.client.getStatus() !== "ready") {
      return null;
    }
    return this.client.getModelVersion() ?? this.expectedModelVersion;
  }

  buildModelInputs(
    candidateBytes: number,
    recentDownloads: readonly DownloadSample[],
    recentAttempts: readonly { completed: boolean }[] | undefined,
    nowMs: number,
    ageOverrideMs?: number | null,
  ): DecisionTimeInputs {
    const attempts = recentAttempts ?? recentDownloads.map(() => ({ completed: true }));
    const raw = buildDecisionTimeInputs(
      candidateBytes,
      recentDownloads,
      attempts,
      nowMs,
    );
    const quantizedAge =
      ageOverrideMs !== undefined
        ? quantizeAgeMs(ageOverrideMs, this.ageQuantizationMs, this.maxAgeMs)
        : quantizeAgeMs(
            raw.last_completed_age_ms,
            this.ageQuantizationMs,
            this.maxAgeMs,
          );
    return {
      ...raw,
      // lab-v2 was collected by downloading segments back to back, so almost
      // every training row has an age near zero. During playback the player
      // stops requesting while its buffer is full, and the idle gap makes the
      // age 1-2 s. The model reads that gap as an outage and inflates p90
      // several times over, which keeps Policy C at the lowest tier on a
      // healthy link. Score the request as if it followed the last download
      // immediately, which matches how the training data was collected.
      last_completed_age_ms: quantizedAge === null ? null : 0,
    };
  }

  /**
   * Prewarms the worker cache for all candidate tiers across upcoming quantized
   * age buckets so synchronous dash.js getSwitchRequest() calls get cache hits.
   */
  prewarm(params: PrewarmParams): void {
    if (!this.client || this.client.getStatus() !== "ready") {
      return;
    }
    if (params.tiers.length === 0) {
      return;
    }
    const inputs: DecisionTimeInputs[] = [];
    for (const tier of params.tiers) {
      if (!(tier.candidateBytes > 0) || !Number.isFinite(tier.candidateBytes)) {
        continue;
      }
      const base = this.buildModelInputs(
        tier.candidateBytes,
        params.recentDownloads,
        params.recentAttempts,
        params.nowMs,
      );
      if (base.last_completed_age_ms === null) {
        inputs.push(base);
        continue;
      }
      const seenAges = new Set<number>();
      for (const offset of this.prewarmAgeOffsetsMs) {
        const age = quantizeAgeMs(
          base.last_completed_age_ms + offset,
          this.ageQuantizationMs,
          this.maxAgeMs,
        );
        if (age !== null && !seenAges.has(age)) {
          seenAges.add(age);
          inputs.push({ ...base, last_completed_age_ms: age });
        }
      }
    }
    if (inputs.length > 0) {
      this.client.prewarm(inputs);
    }
  }

  estimate(input: DownloadTimeEstimateInput): DownloadTimeEstimate {
    if (!this.client) {
      return this.fallback("not_ready", input);
    }
    const modelInputs = this.buildModelInputs(
      input.candidateBytes,
      input.recentDownloads,
      input.recentAttempts,
      input.nowMs,
    );
    const outcome = this.client.predictNow(modelInputs);
    if (!outcome.ok) {
      return this.fallback(outcome.reason, input);
    }
    if (
      !Number.isFinite(outcome.p90Ms) ||
      outcome.p90Ms <= 0 ||
      !Number.isFinite(outcome.p50Ms) ||
      outcome.p50Ms <= 0
    ) {
      return this.fallback("invalid_input", input);
    }
    const modelVersion = outcome.modelVersion || this.expectedModelVersion;
    return {
      predictedMs: outcome.p90Ms,
      p50Ms: outcome.p50Ms,
      p90Ms: outcome.p90Ms,
      source: this.source,
      sampleCount: input.recentDownloads.length,
      modelVersion,
      fallbackReason: null,
    };
  }

  private fallback(
    reason: string,
    input: DownloadTimeEstimateInput,
  ): DownloadTimeEstimate {
    const fb = this.fallbackEstimator.estimate(input);
    return {
      predictedMs: fb.predictedMs,
      p50Ms: null,
      p90Ms: null,
      source: fb.source,
      throughputBps: fb.throughputBps ?? null,
      sampleCount: fb.sampleCount ?? input.recentDownloads.length,
      modelVersion: null,
      fallbackReason: reason,
    };
  }
}
