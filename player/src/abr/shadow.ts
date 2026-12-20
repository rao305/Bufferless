/**
 * Opt-in shadow-mode forecast evaluation harness.
 *
 * Shadow mode keeps stock dash.js 100% in charge of quality selection. It runs
 * the mlp-v4 download-time forecast in the background Web Worker and pairs each
 * prediction ONLY with the actual download time of the exact video chunk that
 * stock dash.js actually requested.
 *
 * Honesty rule: shadow mode measures forecast accuracy and runtime overhead
 * only; it cannot prove stall reduction.
 */

import type { InferenceClient, PredictionOutcome } from "../inference/client.js";
import { buildDecisionTimeInputs } from "../inference/features.js";
import type { DownloadRecord } from "../instrumentation/types.js";
import type { DownloadSample } from "../policy/estimator.js";

export const SHADOW_DISCLAIMER =
  "Shadow mode measures forecast accuracy and runtime overhead only; it cannot prove stall reduction.";

export interface ShadowPredictionRecord {
  segmentNumber: number | null;
  representationId: string | null;
  url: string;
  bytes: number;
  predictedP50Ms: number;
  predictedP90Ms: number;
  actualDownloadMs: number;
  absErrorP50Ms: number;
  withinP90: boolean;
  inferenceMs: number;
  modelVersion: string;
  tMs: number;
}

export interface ShadowSummary {
  enabled: boolean;
  disclaimer: string;
  matchedChunks: number;
  skippedChunks: number;
  modelVersion: string | null;
  p50MaeMs: number | null;
  p50MedAeMs: number | null;
  p90Coverage: number | null;
  inferenceMs: {
    p50: number | null;
    p95: number | null;
    max: number | null;
  };
}

export interface ShadowInferenceClient {
  predict(input: unknown): Promise<PredictionOutcome>;
  getModelVersion(): string | null;
}

export interface ShadowEvaluatorOptions {
  client?: ShadowInferenceClient | null;
  now?: () => number;
  onUpdate?: (summary: ShadowSummary) => void;
  maxHistory?: number;
}

/**
 * Returns true only when the viewer explicitly opted into shadow mode via
 * ?shadow=1 or ?shadow=true, and the global kill switch is off.
 */
export function isShadowModeRequested(search: string, killSwitch = false): boolean {
  if (killSwitch) {
    return false;
  }
  const raw = new URLSearchParams(search).get("shadow");
  if (raw === null) {
    return false;
  }
  const normalized = raw.trim().toLowerCase();
  return normalized === "1" || normalized === "true";
}

function percentile(values: readonly number[], p: number): number | null {
  if (values.length === 0) {
    return null;
  }
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(
    sorted.length - 1,
    Math.max(0, Math.ceil((p / 100) * sorted.length) - 1),
  );
  return sorted[index]!;
}

function median(values: readonly number[]): number | null {
  if (values.length === 0) {
    return null;
  }
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) {
    return sorted[mid]!;
  }
  return (sorted[mid - 1]! + sorted[mid]!) / 2;
}

/**
 * Observes completed video segment downloads chosen by stock dash.js and scores
 * them in shadow without ever mutating quality selection.
 */
export class ShadowEvaluator {
  private client: ShadowInferenceClient | null;
  private readonly now: () => number;
  private readonly onUpdate: ((summary: ShadowSummary) => void) | undefined;
  private readonly maxHistory: number;
  private readonly history: DownloadSample[] = [];
  private readonly attempts: Array<{ completed: boolean }> = [];
  private readonly records: ShadowPredictionRecord[] = [];
  private skippedChunks = 0;
  private pending: Promise<void> = Promise.resolve();
  private enabled = true;

  constructor(options: ShadowEvaluatorOptions = {}) {
    this.client = options.client ?? null;
    this.now = options.now ?? (() => performance.now());
    this.onUpdate = options.onUpdate;
    this.maxHistory = options.maxHistory ?? 16;
  }

  setClient(client: ShadowInferenceClient | InferenceClient | null): void {
    this.client = client;
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    this.onUpdate?.(this.getSummary());
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  /**
   * Records a download event from stock dash.js. Only completed video media
   * segments with positive bytes and duration are paired against a shadow
   * prediction; audio and init segments are ignored.
   */
  observeDownload(record: DownloadRecord): void {
    if (!this.enabled || record.mediaType !== "video") {
      return;
    }

    const completed = record.status === "completed";
    if (!completed) {
      this.attempts.push({ completed: false });
      if (this.attempts.length > this.maxHistory) {
        this.attempts.shift();
      }
      return;
    }

    const bytes = record.transferredBytes ?? record.requestedBytes;
    const durationMs = record.durationMs;
    if (
      bytes === null ||
      !(bytes > 0) ||
      !Number.isFinite(bytes) ||
      durationMs === null ||
      !(durationMs > 0) ||
      !Number.isFinite(durationMs)
    ) {
      this.skippedChunks += 1;
      this.onUpdate?.(this.getSummary());
      return;
    }

    // Snapshot history BEFORE adding the current chunk so the shadow prediction
    // uses strictly causal information available before stock downloaded it.
    const priorHistory = this.history.slice();
    const priorAttempts = this.attempts.slice();

    this.history.push({
      bytes,
      durationMs,
      completedAtMs: record.completionMs,
      representationId: record.representationId,
      segmentNumber: record.segmentNumber,
    });
    if (this.history.length > this.maxHistory) {
      this.history.shift();
    }
    this.attempts.push({ completed: true });
    if (this.attempts.length > this.maxHistory) {
      this.attempts.shift();
    }

    if (!this.client) {
      this.skippedChunks += 1;
      this.onUpdate?.(this.getSummary());
      return;
    }

    const client = this.client;
    const rawInputs = buildDecisionTimeInputs(
      bytes,
      priorHistory,
      priorAttempts,
      record.requestStartMs,
    );
    const modelInputs = {
      ...rawInputs,
      last_completed_age_ms: rawInputs.last_completed_age_ms === null ? null : 0,
    };

    this.pending = this.pending.then(async () => {
      const startMs = this.now();
      let outcome: PredictionOutcome;
      try {
        outcome = await client.predict(modelInputs);
      } catch {
        this.skippedChunks += 1;
        this.onUpdate?.(this.getSummary());
        return;
      }
      const inferenceMs = Math.max(0, this.now() - startMs);

      if (!outcome.ok) {
        this.skippedChunks += 1;
        this.onUpdate?.(this.getSummary());
        return;
      }

      const absErrorP50Ms = Math.abs(durationMs - outcome.p50Ms);
      const withinP90 = durationMs <= outcome.p90Ms;
      this.records.push({
        segmentNumber: record.segmentNumber,
        representationId: record.representationId,
        url: record.url,
        bytes,
        predictedP50Ms: outcome.p50Ms,
        predictedP90Ms: outcome.p90Ms,
        actualDownloadMs: durationMs,
        absErrorP50Ms,
        withinP90,
        inferenceMs,
        modelVersion: outcome.modelVersion,
        tMs: record.completionMs,
      });
      this.onUpdate?.(this.getSummary());
    });
  }

  /** Waits for all queued shadow predictions to settle. */
  async flush(): Promise<ShadowSummary> {
    await this.pending;
    return this.getSummary();
  }

  getRecords(): readonly ShadowPredictionRecord[] {
    return this.records.slice();
  }

  getSummary(): ShadowSummary {
    const count = this.records.length;
    if (count === 0) {
      return {
        enabled: this.enabled,
        disclaimer: SHADOW_DISCLAIMER,
        matchedChunks: 0,
        skippedChunks: this.skippedChunks,
        modelVersion: this.client?.getModelVersion() ?? null,
        p50MaeMs: null,
        p50MedAeMs: null,
        p90Coverage: null,
        inferenceMs: { p50: null, p95: null, max: null },
      };
    }

    const errors = this.records.map((r) => r.absErrorP50Ms);
    const latencies = this.records.map((r) => r.inferenceMs);
    const p50MaeMs = errors.reduce((sum, v) => sum + v, 0) / count;
    const withinCount = this.records.filter((r) => r.withinP90).length;

    return {
      enabled: this.enabled,
      disclaimer: SHADOW_DISCLAIMER,
      matchedChunks: count,
      skippedChunks: this.skippedChunks,
      modelVersion: this.records[count - 1]!.modelVersion,
      p50MaeMs,
      p50MedAeMs: median(errors),
      p90Coverage: withinCount / count,
      inferenceMs: {
        p50: percentile(latencies, 50),
        p95: percentile(latencies, 95),
        max: Math.max(...latencies),
      },
    };
  }
}
