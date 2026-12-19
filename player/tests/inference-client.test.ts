import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { InferenceClient, type WorkerLike } from "../src/inference/client.js";
import { delay, FakeWorker, type FakeWorkerOptions } from "./helpers/fake-worker.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const modelDir = path.resolve(here, "..", "..", "ml", "models", "mlp-v1");

const weights = JSON.parse(
  readFileSync(path.join(modelDir, "weights.json"), "utf8"),
) as Record<string, unknown>;
const parity = JSON.parse(
  readFileSync(path.join(modelDir, "parity_vectors.json"), "utf8"),
) as {
  vectors: Array<{
    raw_inputs: unknown;
    expected_p50_ms: number;
    expected_p90_ms: number;
  }>;
};

const input = parity.vectors[8]!.raw_inputs;
const otherInput = parity.vectors[9]!.raw_inputs;

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

interface Harness {
  client: InferenceClient;
  workers: FakeWorker[];
}

function harness(
  options: {
    fetchFn?: typeof fetch;
    worker?: FakeWorkerOptions;
    validation?: ConstructorParameters<typeof InferenceClient>[0] extends infer O
      ? O extends { validation?: infer V }
        ? V
        : never
      : never;
    deadlineMs?: number;
    maxWorkerRestarts?: number;
  } = {},
): Harness {
  const workers: FakeWorker[] = [];
  const client = new InferenceClient({
    fetchFn: options.fetchFn ?? (async () => jsonResponse(weights)),
    createWorker: () => {
      const worker = new FakeWorker(options.worker ?? {});
      workers.push(worker);
      return worker as WorkerLike;
    },
    ...(options.validation ? { validation: options.validation } : {}),
    ...(options.deadlineMs !== undefined ? { deadlineMs: options.deadlineMs } : {}),
    ...(options.maxWorkerRestarts !== undefined
      ? { maxWorkerRestarts: options.maxWorkerRestarts }
      : {}),
  });
  return { client, workers };
}

describe("inference client", () => {
  it("predicts through the worker and matches Python", async () => {
    const { client } = harness();
    client.start();
    expect(await client.whenLoaded()).toBe("ready");
    for (const vector of parity.vectors) {
      const outcome = await client.predict(vector.raw_inputs);
      expect(outcome.ok).toBe(true);
      if (outcome.ok) {
        expect(
          Math.abs(outcome.p50Ms - vector.expected_p50_ms) / vector.expected_p50_ms,
        ).toBeLessThanOrEqual(1e-5);
        expect(
          Math.abs(outcome.p90Ms - vector.expected_p90_ms) / vector.expected_p90_ms,
        ).toBeLessThanOrEqual(1e-5);
        expect(outcome.modelVersion).toBe("mlp-v1");
      }
    }
    const stats = client.getStats();
    expect(stats.predictions).toBe(32);
    expect(stats.latency.count).toBe(32);
    expect(stats.latency.p50Ms).not.toBeNull();
  });

  it("does not block while the model is still loading", async () => {
    let release: (response: Response) => void = () => undefined;
    const { client } = harness({
      fetchFn: () =>
        new Promise<Response>((resolve) => {
          release = resolve;
        }),
    });
    client.start();
    expect(client.getStatus()).toBe("loading");

    const started = performance.now();
    const sync = client.predictNow(input);
    const asyncOutcome = await client.predict(input);
    expect(performance.now() - started).toBeLessThan(20);
    expect(sync).toMatchObject({ ok: false, reason: "not_ready" });
    expect(asyncOutcome).toMatchObject({ ok: false, reason: "not_ready" });

    release(jsonResponse(weights));
    expect(await client.whenLoaded()).toBe("ready");
    expect((await client.predict(input)).ok).toBe(true);
  });

  it("falls back with not_ready before start and when the weights request fails", async () => {
    const idle = harness().client;
    expect(idle.predictNow(input)).toMatchObject({
      ok: false,
      reason: "not_ready",
    });

    const missing = harness({ fetchFn: async () => jsonResponse({}, 404) });
    expect(await missing.client.whenLoaded()).toBe("failed");
    expect(await missing.client.predict(input)).toMatchObject({
      ok: false,
      reason: "not_ready",
    });
    expect(missing.workers).toHaveLength(0);

    const network = harness({
      fetchFn: async () => {
        throw new Error("offline");
      },
    });
    expect(await network.client.whenLoaded()).toBe("failed");
    expect(network.client.predictNow(input)).toMatchObject({
      ok: false,
      reason: "not_ready",
    });
  });

  it("rejects a model version mismatch with schema_mismatch", async () => {
    const { client } = harness({
      validation: { expectedModelVersion: "mlp-v2" },
    });
    expect(await client.whenLoaded()).toBe("rejected");
    expect(await client.predict(input)).toMatchObject({
      ok: false,
      reason: "schema_mismatch",
    });
    expect(client.predictNow(input)).toMatchObject({
      ok: false,
      reason: "schema_mismatch",
    });
  });

  it("rejects a feature schema mismatch and corrupted weights", async () => {
    const wrongSchema = harness({
      fetchFn: async () => jsonResponse({ ...weights, feature_schema_version: 7 }),
    });
    expect(await wrongSchema.client.whenLoaded()).toBe("rejected");
    expect(await wrongSchema.client.predict(input)).toMatchObject({
      ok: false,
      reason: "schema_mismatch",
    });

    const corrupt = harness({
      fetchFn: async () => jsonResponse({ ...weights, layers: [] }),
    });
    expect(await corrupt.client.whenLoaded()).toBe("rejected");
    expect(await corrupt.client.predict(input)).toMatchObject({
      ok: false,
      reason: "schema_mismatch",
    });
  });

  it("rejects a stale model", async () => {
    const { client } = harness({ validation: { maxModelAgeMs: 1000 } });
    expect(await client.whenLoaded()).toBe("rejected");
    expect(await client.predict(input)).toMatchObject({
      ok: false,
      reason: "stale_model",
    });
  });

  it("falls back on invalid inputs without calling the worker", async () => {
    const { client, workers } = harness();
    await client.whenLoaded();
    const bad = { ...(input as object), requested_bytes: Number.NaN };
    expect(await client.predict(bad)).toMatchObject({
      ok: false,
      reason: "invalid_input",
    });
    expect(client.predictNow(null)).toMatchObject({
      ok: false,
      reason: "invalid_input",
    });
    expect(
      client.predictNow({ ...(input as object), recent_bytes: [-1] }),
    ).toMatchObject({ ok: false, reason: "invalid_input" });
    expect(workers[0]!.predictCount).toBe(0);
    expect(client.getStats().fallbacks.invalid_input).toBe(3);
  });

  it("falls back when the deadline is missed and caches the late result", async () => {
    const { client } = harness({ worker: { responseDelayMs: 60 } });
    await client.whenLoaded();
    const outcome = await client.predict(input, { deadlineMs: 10 });
    expect(outcome).toMatchObject({ ok: false, reason: "deadline_exceeded" });
    expect(outcome.latencyMs).toBeLessThan(55);

    await delay(100);
    const cached = client.predictNow(input);
    expect(cached).toMatchObject({ ok: true, cached: true });
    expect(client.getStats().fallbacks.deadline_exceeded).toBe(1);
  });

  it("serves predictNow from the cache without waiting", async () => {
    const { client, workers } = harness({ worker: { responseDelayMs: 30 } });
    await client.whenLoaded();

    const miss = client.predictNow(input);
    expect(miss).toMatchObject({ ok: false, reason: "not_ready" });
    expect(miss.latencyMs).toBeLessThan(10);

    // Repeated calls while the request is in flight share one worker request.
    client.predictNow(input);
    await delay(80);
    expect(workers[0]!.predictCount).toBe(1);

    const hit = client.predictNow(input);
    expect(hit).toMatchObject({ ok: true, cached: true });
    if (hit.ok) {
      const expected = parity.vectors[8]!.expected_p50_ms;
      expect(Math.abs(hit.p50Ms - expected) / expected).toBeLessThanOrEqual(1e-5);
    }
    expect(client.predictNow(otherInput)).toMatchObject({
      ok: false,
      reason: "not_ready",
    });

    client.prewarm([otherInput]);
    await delay(80);
    expect(client.predictNow(otherInput)).toMatchObject({ ok: true });
  });

  it("falls back on a worker crash and recovers with a new worker", async () => {
    const { client, workers } = harness({ maxWorkerRestarts: 2 });
    await client.whenLoaded();
    expect((await client.predict(input)).ok).toBe(true);

    workers[0]!.crash();
    expect(workers).toHaveLength(2);
    expect(client.predictNow(otherInput)).toMatchObject({
      ok: false,
      reason: "not_ready",
    });
    expect(await client.whenLoaded()).toBe("ready");
    await delay(5);
    expect(client.getStatus()).toBe("ready");
    const recovered = await client.predict(otherInput);
    expect(recovered.ok).toBe(true);
    expect(client.getStats().workerRestarts).toBe(1);
  });

  it("resolves an in-flight request with worker_error when the worker crashes", async () => {
    const { client, workers } = harness({
      worker: { responseDelayMs: 50 },
      maxWorkerRestarts: 1,
    });
    await client.whenLoaded();
    const pending = client.predict(input, { deadlineMs: 500 });
    await delay(5);
    workers[0]!.crash();
    expect(await pending).toMatchObject({ ok: false, reason: "worker_error" });
  });

  it("stops restarting after repeated crashes and reports worker_error", async () => {
    const { client, workers } = harness({
      worker: { crashOnPredict: true },
      maxWorkerRestarts: 2,
    });
    await client.whenLoaded();
    for (let i = 0; i < 3; i += 1) {
      const outcome = await client.predict(input);
      expect(outcome.ok).toBe(false);
      await delay(5);
    }
    expect(workers.length).toBe(3);
    expect(client.getStatus()).toBe("failed");
    expect(await client.predict(input)).toMatchObject({
      ok: false,
      reason: "worker_error",
    });
    expect(client.predictNow(input)).toMatchObject({
      ok: false,
      reason: "worker_error",
    });
  });

  it("reports worker_error when the worker cannot be created", async () => {
    const client = new InferenceClient({
      fetchFn: async () => jsonResponse(weights),
      createWorker: () => {
        throw new Error("no workers");
      },
    });
    expect(await client.whenLoaded()).toBe("failed");
    expect(await client.predict(input)).toMatchObject({ ok: false });
  });
});
