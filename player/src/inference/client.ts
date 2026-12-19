/**
 * Non-blocking client for the inference worker.
 *
 * Loading the model and running predictions never block playback or a segment
 * request. Callers can await predict() with a deadline, or call predictNow()
 * from synchronous code such as a dash.js rule: it returns the latest cached
 * prediction for the same inputs, or a fallback, and schedules the worker
 * request so the result is cached for a later call.
 */

import { extractFeatures } from "./features.js";
import {
  FALLBACK_REASONS,
  type FallbackReason,
  type WorkerRequest,
  type WorkerResponse,
} from "./protocol.js";
import type { WeightsValidationOptions } from "./weights.js";

/** Provisional decision-path budget. */
export const DEFAULT_DEADLINE_MS = 20;

export const DEFAULT_WEIGHTS_URL = "/models/mlp-v3/weights.json";

export interface WorkerLike {
  postMessage(message: WorkerRequest): void;
  terminate(): void;
  onmessage: ((event: MessageEvent<WorkerResponse>) => void) | null;
  onerror: ((event: ErrorEvent) => void) | null;
  onmessageerror?: ((event: MessageEvent) => void) | null;
}

export type InferenceStatus = "idle" | "loading" | "ready" | "rejected" | "failed";

export interface PredictionSuccess {
  ok: true;
  p50Ms: number;
  p90Ms: number;
  modelVersion: string;
  /** Time from the call to the result, in ms. */
  latencyMs: number;
  /** True when the result came from the cache in predictNow(). */
  cached: boolean;
}

export interface PredictionFallback {
  ok: false;
  reason: FallbackReason;
  message: string;
  latencyMs: number;
}

export type PredictionOutcome = PredictionSuccess | PredictionFallback;

export interface InferenceStats {
  status: InferenceStatus;
  modelVersion: string | null;
  predictions: number;
  cacheHits: number;
  fallbacks: Record<FallbackReason, number>;
  workerRestarts: number;
  latency: {
    count: number;
    p50Ms: number | null;
    p95Ms: number | null;
    maxMs: number | null;
  };
}

export interface InferenceClientOptions {
  weightsUrl?: string;
  validation?: WeightsValidationOptions;
  deadlineMs?: number;
  /** Creates the worker. Defaults to a module worker from ./worker.ts. */
  createWorker?: () => WorkerLike;
  fetchFn?: typeof fetch;
  /** Maximum worker restarts after crashes. */
  maxWorkerRestarts?: number;
  /** Number of distinct inputs kept in the prediction cache. */
  cacheSize?: number;
  now?: () => number;
}

interface Pending {
  key: string;
  resolve: (outcome: WorkerOutcome) => void;
}

type WorkerOutcome =
  | { ok: true; p50Ms: number; p90Ms: number }
  | { ok: false; reason: FallbackReason; message: string };

function defaultCreateWorker(): WorkerLike {
  return new Worker(new URL("./worker.ts", import.meta.url), {
    type: "module",
  }) as unknown as WorkerLike;
}

function percentile(sorted: number[], p: number): number | null {
  if (sorted.length === 0) {
    return null;
  }
  const index = Math.min(
    sorted.length - 1,
    Math.max(0, Math.ceil((p / 100) * sorted.length) - 1),
  );
  return sorted[index]!;
}

function cacheKey(input: unknown): string | null {
  const features = extractFeatures(input);
  if (!features.ok) {
    return null;
  }
  return JSON.stringify(input);
}

export class InferenceClient {
  private readonly weightsUrl: string;
  private readonly validation: WeightsValidationOptions;
  private readonly deadlineMs: number;
  private readonly createWorker: () => WorkerLike;
  private readonly fetchFn: typeof fetch;
  private readonly maxWorkerRestarts: number;
  private readonly cacheSize: number;
  private readonly now: () => number;

  private status: InferenceStatus = "idle";
  private rejection: { reason: FallbackReason; message: string } | null = null;
  private modelVersion: string | null = null;
  private weights: unknown = null;
  private worker: WorkerLike | null = null;
  private restarts = 0;
  private workerUnavailable = false;
  private nextId = 1;
  private readonly pending = new Map<number, Pending>();
  /** Worker requests in flight, keyed by cache key, so repeats share one. */
  private readonly inFlight = new Map<string, Promise<WorkerOutcome>>();
  private readonly cache = new Map<string, { p50Ms: number; p90Ms: number }>();
  private startPromise: Promise<void> | null = null;

  private predictions = 0;
  private cacheHits = 0;
  private workerRestarts = 0;
  private readonly fallbackCounts: Record<FallbackReason, number> = {
    not_ready: 0,
    stale_model: 0,
    schema_mismatch: 0,
    invalid_input: 0,
    worker_error: 0,
    deadline_exceeded: 0,
  };
  private latencies: number[] = [];

  constructor(options: InferenceClientOptions = {}) {
    this.weightsUrl = options.weightsUrl ?? DEFAULT_WEIGHTS_URL;
    this.validation = options.validation ?? {};
    this.deadlineMs = options.deadlineMs ?? DEFAULT_DEADLINE_MS;
    this.createWorker = options.createWorker ?? defaultCreateWorker;
    this.fetchFn = options.fetchFn ?? ((input, init) => fetch(input, init));
    this.maxWorkerRestarts = options.maxWorkerRestarts ?? 3;
    this.cacheSize = options.cacheSize ?? 512;
    this.now = options.now ?? (() => performance.now());
  }

  getStatus(): InferenceStatus {
    return this.status;
  }

  getModelVersion(): string | null {
    return this.modelVersion;
  }

  /**
   * Starts loading the weights and the worker in the background. Returns
   * immediately; failures are recorded as status and never thrown.
   */
  start(): void {
    if (this.startPromise) {
      return;
    }
    this.status = "loading";
    this.startPromise = this.load().catch(() => {
      this.status = "failed";
    });
  }

  /** Resolves when loading has finished, successfully or not. */
  async whenLoaded(): Promise<InferenceStatus> {
    this.start();
    await this.startPromise;
    while (this.status === "loading") {
      await new Promise<void>((resolve) => this.initWaiters.push(resolve));
    }
    return this.status;
  }

  private readonly initWaiters: Array<() => void> = [];

  private settleInit(): void {
    const waiters = this.initWaiters.splice(0);
    for (const resolve of waiters) {
      resolve();
    }
  }

  private async load(): Promise<void> {
    let data: unknown;
    try {
      const response = await this.fetchFn(this.weightsUrl);
      if (!response.ok) {
        this.status = "failed";
        return;
      }
      data = await response.json();
    } catch {
      this.status = "failed";
      return;
    }
    this.weights = data;
    this.spawnWorker();
  }

  private spawnWorker(): void {
    let worker: WorkerLike;
    try {
      worker = this.createWorker();
    } catch {
      this.status = "failed";
      this.workerUnavailable = true;
      return;
    }
    this.worker = worker;
    this.status = "loading";
    worker.onmessage = (event) => {
      if (this.worker === worker) {
        this.onWorkerMessage(event.data);
      }
    };
    worker.onerror = () => {
      if (this.worker === worker) {
        this.onWorkerCrash();
      }
    };
    if ("onmessageerror" in worker) {
      worker.onmessageerror = () => {
        if (this.worker === worker) {
          this.onWorkerCrash();
        }
      };
    }
    const init: WorkerRequest = {
      type: "init",
      weights: this.weights,
      // Age is checked against the current clock when the worker starts.
      options: { ...this.validation },
    };
    try {
      worker.postMessage(init);
    } catch {
      this.onWorkerCrash();
    }
  }

  private onWorkerMessage(message: WorkerResponse): void {
    if (message.type === "ready") {
      this.status = "ready";
      this.modelVersion = message.modelVersion;
      this.rejection = null;
      this.settleInit();
      return;
    }
    if (message.type === "rejected") {
      this.status = "rejected";
      this.rejection = {
        // Corrupted weights cannot be trusted, same as a schema mismatch.
        reason: message.reason === "stale_model" ? "stale_model" : "schema_mismatch",
        message: message.message,
      };
      this.worker?.terminate();
      this.worker = null;
      this.settleInit();
      return;
    }
    const pending = this.pending.get(message.id);
    if (!pending) {
      return;
    }
    this.pending.delete(message.id);
    if (message.ok) {
      this.store(pending.key, { p50Ms: message.p50Ms, p90Ms: message.p90Ms });
      pending.resolve({ ok: true, p50Ms: message.p50Ms, p90Ms: message.p90Ms });
    } else {
      pending.resolve({
        ok: false,
        reason: message.reason,
        message: message.message,
      });
    }
  }

  private onWorkerCrash(): void {
    const crashed = this.worker;
    this.worker = null;
    try {
      crashed?.terminate();
    } catch {
      // The worker is already gone.
    }
    for (const pending of this.pending.values()) {
      pending.resolve({
        ok: false,
        reason: "worker_error",
        message: "inference worker crashed",
      });
    }
    this.pending.clear();
    this.inFlight.clear();

    if (this.restarts < this.maxWorkerRestarts && this.weights !== null) {
      this.restarts += 1;
      this.workerRestarts += 1;
      this.spawnWorker();
    } else {
      this.status = "failed";
      this.settleInit();
    }
  }

  private store(key: string, value: { p50Ms: number; p90Ms: number }): void {
    this.cache.delete(key);
    this.cache.set(key, value);
    if (this.cache.size > this.cacheSize) {
      const oldest = this.cache.keys().next().value;
      if (oldest !== undefined) {
        this.cache.delete(oldest);
      }
    }
  }

  private unavailable(): { reason: FallbackReason; message: string } | null {
    switch (this.status) {
      case "ready":
        return this.worker ? null : { reason: "worker_error", message: "no worker" };
      case "rejected":
        return this.rejection;
      case "failed":
        return {
          reason:
            this.workerUnavailable ||
            (this.restarts >= this.maxWorkerRestarts && this.workerRestarts > 0)
              ? "worker_error"
              : "not_ready",
          message: "model could not be loaded",
        };
      default:
        return { reason: "not_ready", message: "model is not loaded yet" };
    }
  }

  private dispatch(key: string, input: unknown): Promise<WorkerOutcome> {
    const existing = this.inFlight.get(key);
    if (existing) {
      return existing;
    }
    const worker = this.worker!;
    const id = this.nextId;
    this.nextId += 1;
    const promise = new Promise<WorkerOutcome>((resolve) => {
      this.pending.set(id, { key, resolve });
      try {
        worker.postMessage({ type: "predict", id, input });
      } catch {
        this.pending.delete(id);
        resolve({
          ok: false,
          reason: "worker_error",
          message: "could not post to inference worker",
        });
      }
    }).finally(() => {
      if (this.inFlight.get(key) === promise) {
        this.inFlight.delete(key);
      }
    });
    this.inFlight.set(key, promise);
    return promise;
  }

  private recordLatency(latencyMs: number): void {
    this.latencies.push(latencyMs);
    if (this.latencies.length > 10_000) {
      this.latencies = this.latencies.slice(-5_000);
    }
  }

  private fallback(
    reason: FallbackReason,
    message: string,
    startedAt: number,
  ): PredictionFallback {
    this.fallbackCounts[reason] += 1;
    const latencyMs = this.now() - startedAt;
    this.recordLatency(latencyMs);
    return { ok: false, reason, message, latencyMs };
  }

  /**
   * Asks the worker for a prediction and waits at most deadlineMs for it.
   * Resolves with a fallback instead of rejecting.
   */
  async predict(
    input: unknown,
    options: { deadlineMs?: number } = {},
  ): Promise<PredictionOutcome> {
    const startedAt = this.now();
    const key = cacheKey(input);
    if (key === null) {
      const features = extractFeatures(input);
      return this.fallback(
        "invalid_input",
        features.ok ? "invalid inputs" : features.message,
        startedAt,
      );
    }
    const unavailable = this.unavailable();
    if (unavailable) {
      return this.fallback(unavailable.reason, unavailable.message, startedAt);
    }

    const deadlineMs = options.deadlineMs ?? this.deadlineMs;
    const request = this.dispatch(key, input);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<"timeout">((resolve) => {
      timer = setTimeout(() => resolve("timeout"), Math.max(0, deadlineMs));
    });
    const outcome = await Promise.race([request, timeout]);
    clearTimeout(timer);

    if (outcome === "timeout") {
      // The worker keeps going and caches the result for later calls.
      return this.fallback(
        "deadline_exceeded",
        "prediction missed the " + deadlineMs + " ms deadline",
        startedAt,
      );
    }
    if (!outcome.ok) {
      return this.fallback(outcome.reason, outcome.message, startedAt);
    }
    const latencyMs = this.now() - startedAt;
    this.recordLatency(latencyMs);
    this.predictions += 1;
    return {
      ok: true,
      p50Ms: outcome.p50Ms,
      p90Ms: outcome.p90Ms,
      modelVersion: this.modelVersion ?? "",
      latencyMs,
      cached: false,
    };
  }

  /**
   * Returns immediately with the cached prediction for these inputs. On a
   * miss it schedules a worker request and returns a fallback, so synchronous
   * callers never wait on inference.
   */
  predictNow(input: unknown): PredictionOutcome {
    const startedAt = this.now();
    const key = cacheKey(input);
    if (key === null) {
      const features = extractFeatures(input);
      return this.fallback(
        "invalid_input",
        features.ok ? "invalid inputs" : features.message,
        startedAt,
      );
    }
    const hit = this.cache.get(key);
    if (hit && this.status === "ready") {
      this.cacheHits += 1;
      this.predictions += 1;
      const latencyMs = this.now() - startedAt;
      this.recordLatency(latencyMs);
      return {
        ok: true,
        p50Ms: hit.p50Ms,
        p90Ms: hit.p90Ms,
        modelVersion: this.modelVersion ?? "",
        latencyMs,
        cached: true,
      };
    }
    const unavailable = this.unavailable();
    if (unavailable) {
      return this.fallback(unavailable.reason, unavailable.message, startedAt);
    }
    void this.dispatch(key, input);
    return this.fallback(
      "not_ready",
      "no cached prediction for these inputs yet",
      startedAt,
    );
  }

  /** Schedules predictions for inputs that are likely to be needed soon. */
  prewarm(inputs: readonly unknown[]): void {
    for (const input of inputs) {
      const key = cacheKey(input);
      if (key !== null && !this.cache.has(key) && !this.unavailable()) {
        void this.dispatch(key, input);
      }
    }
  }

  getStats(): InferenceStats {
    const sorted = [...this.latencies].sort((a, b) => a - b);
    const fallbacks = { ...this.fallbackCounts };
    for (const reason of FALLBACK_REASONS) {
      fallbacks[reason] = this.fallbackCounts[reason];
    }
    return {
      status: this.status,
      modelVersion: this.modelVersion,
      predictions: this.predictions,
      cacheHits: this.cacheHits,
      fallbacks,
      workerRestarts: this.workerRestarts,
      latency: {
        count: sorted.length,
        p50Ms: percentile(sorted, 50),
        p95Ms: percentile(sorted, 95),
        maxMs: sorted.length > 0 ? sorted[sorted.length - 1]! : null,
      },
    };
  }

  dispose(): void {
    const worker = this.worker;
    this.worker = null;
    this.status = "failed";
    worker?.terminate();
    for (const pending of this.pending.values()) {
      pending.resolve({
        ok: false,
        reason: "worker_error",
        message: "inference client disposed",
      });
    }
    this.pending.clear();
  }
}
