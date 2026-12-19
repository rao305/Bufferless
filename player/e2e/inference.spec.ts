import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

import { expect, test, type Page } from "@playwright/test";

import type { InferenceStats, PredictionOutcome } from "../src/inference/client.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const distDir = path.resolve(here, "..", "dist");
const modelDir = path.resolve(here, "..", "..", "ml", "models", "mlp-v2");
const mediaDir = process.env.BUFFERLESS_MEDIA_DIR ?? "/workspace/bufferless-media-out";
const clipDir = path.join(mediaDir, "big-buck-bunny");

const REL_TOL = 1e-5;
const ABS_TOL_MS = 1e-3;
const DEADLINE_BUDGET_MS = 20;
const BENCHMARK_ITERATIONS = 200;
// Gzipped size of the ONNX Runtime Web WASM build, for comparison.
const ORT_WEB_WASM_GZIP_BYTES = 3.8 * 1024 * 1024;

interface ParityVector {
  row_id: string;
  raw_inputs: Record<string, unknown>;
  expected_p50_ms: number;
  expected_p90_ms: number;
}

const parity = JSON.parse(
  readFileSync(path.join(modelDir, "parity_vectors.json"), "utf8"),
) as { vectors: ParityVector[] };

interface BrowserInference {
  getStatus(): string;
  whenLoaded(): Promise<string>;
  predict(
    input: unknown,
    options?: { deadlineMs?: number },
  ): Promise<PredictionOutcome>;
  predictNow(input: unknown): PredictionOutcome;
  getStats(): InferenceStats;
}

async function currentTime(page: Page): Promise<number> {
  return page.$eval("#video", (video: HTMLVideoElement) => video.currentTime);
}

async function waitForInference(page: Page): Promise<void> {
  await page.waitForFunction(
    () =>
      (window as unknown as { __bufferlessInference?: unknown })
        .__bufferlessInference !== undefined,
  );
  await page.evaluate(() =>
    (
      window as unknown as { __bufferlessInference: BrowserInference }
    ).__bufferlessInference.whenLoaded(),
  );
}

function percentile(values: number[], p: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(
    sorted.length - 1,
    Math.max(0, Math.ceil((p / 100) * sorted.length) - 1),
  );
  return sorted[index]!;
}

function size(file: string): { raw: number; gzip: number } {
  const bytes = readFileSync(file);
  return { raw: bytes.length, gzip: gzipSync(bytes, { level: 9 }).length };
}

test.describe("model loading and playback", () => {
  test.skip(
    !existsSync(path.join(clipDir, "manifest.mpd")),
    "Packaged Big Buck Bunny media is not available in " + clipDir,
  );

  test("first playback starts while the model request is still pending", async ({
    page,
  }) => {
    let releaseModel: () => void = () => undefined;
    const modelGate = new Promise<void>((resolve) => {
      releaseModel = resolve;
    });
    let modelRequested = false;
    let modelServed = false;
    await page.route("**/models/mlp-v2/weights.json", async (route) => {
      modelRequested = true;
      await modelGate;
      modelServed = true;
      await route.continue();
    });

    await page.goto("/?policy=c&ml=1");
    const started = Date.now();
    await page.getByTestId("play-toggle").click();
    await expect
      .poll(() => currentTime(page), { timeout: 20_000 })
      .toBeGreaterThan(0.5);
    const playbackMs = Date.now() - started;

    expect(modelServed).toBe(false);
    const syncWhilePending = await page.evaluate(() => {
      const client = (window as unknown as { __bufferlessInference?: BrowserInference })
        .__bufferlessInference;
      return client ? client.predictNow({}).ok : "no client yet";
    });
    expect(syncWhilePending).not.toBe(true);

    releaseModel();
    await waitForInference(page);
    expect(modelRequested).toBe(true);
    const status = await page.evaluate(() =>
      (
        window as unknown as { __bufferlessInference: BrowserInference }
      ).__bufferlessInference.getStatus(),
    );
    expect(status).toBe("ready");
    await expect.poll(() => currentTime(page), { timeout: 20_000 }).toBeGreaterThan(1);
    console.log(
      "playback started after " + playbackMs + " ms while weights were held back",
    );
  });

  test("first playback starts when the model request returns 404", async ({ page }) => {
    await page.route("**/models/mlp-v2/weights.json", (route) =>
      route.fulfill({ status: 404, body: "not found" }),
    );
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));

    await page.goto("/?policy=c&ml=1");
    await page.getByTestId("play-toggle").click();
    await expect
      .poll(() => currentTime(page), { timeout: 20_000 })
      .toBeGreaterThan(0.5);
    await waitForInference(page);
    const result = await page.evaluate(async (input) => {
      const client = (window as unknown as { __bufferlessInference: BrowserInference })
        .__bufferlessInference;
      return {
        status: client.getStatus(),
        outcome: await client.predict(input),
        sync: client.predictNow(input),
      };
    }, parity.vectors[8]!.raw_inputs);
    expect(result.status).toBe("failed");
    expect(result.outcome).toMatchObject({ ok: false, reason: "not_ready" });
    expect(result.sync).toMatchObject({ ok: false, reason: "not_ready" });
    expect(errors).toEqual([]);
    await expect.poll(() => currentTime(page), { timeout: 20_000 }).toBeGreaterThan(1);
  });
});

test("runs inference in a real worker and matches Python on all parity vectors", async ({
  page,
}) => {
  const workers: string[] = [];
  page.on("worker", (worker) => workers.push(worker.url()));
  await page.goto("/?policy=c&ml=1&modelUrl=/models/mlp-v2/weights.json");
  await waitForInference(page);

  const results = await page.evaluate(async (vectors) => {
    const client = (window as unknown as { __bufferlessInference: BrowserInference })
      .__bufferlessInference;
    const out: PredictionOutcome[] = [];
    for (const vector of vectors) {
      out.push(await client.predict(vector.raw_inputs, { deadlineMs: 1000 }));
    }
    const invalid = await client.predict({
      ...(vectors[0]!.raw_inputs as object),
      requested_bytes: -1,
    });
    const staleCheck = client.getStats();
    return { status: client.getStatus(), out, invalid, stats: staleCheck };
  }, parity.vectors);

  expect(results.status).toBe("ready");
  expect(workers.some((url) => /\/assets\/worker-.*\.js$/.test(url))).toBe(true);
  expect(results.out).toHaveLength(32);

  let maxRel = 0;
  let maxAbs = 0;
  results.out.forEach((outcome, i) => {
    const vector = parity.vectors[i]!;
    expect(outcome.ok, vector.row_id).toBe(true);
    if (!outcome.ok) {
      return;
    }
    for (const [actual, expected] of [
      [outcome.p50Ms, vector.expected_p50_ms],
      [outcome.p90Ms, vector.expected_p90_ms],
    ] as const) {
      const abs = Math.abs(actual - expected);
      const rel = abs / Math.abs(expected);
      maxAbs = Math.max(maxAbs, abs);
      maxRel = Math.max(maxRel, rel);
      expect(abs <= ABS_TOL_MS || rel <= REL_TOL, vector.row_id).toBe(true);
    }
    expect(outcome.p90Ms).toBeGreaterThanOrEqual(outcome.p50Ms);
  });
  expect(results.invalid).toMatchObject({ ok: false, reason: "invalid_input" });
  console.log(
    "Chromium worker parity: max rel diff " +
      maxRel.toExponential(3) +
      ", max abs diff " +
      maxAbs.toExponential(3) +
      " ms",
  );
});

test("rejects a missing model URL override cleanly", async ({ page }) => {
  await page.goto("/?policy=c&ml=1&modelUrl=/models/mlp-v2/does-not-exist.json");
  await waitForInference(page);
  const status = await page.evaluate(() =>
    (
      window as unknown as { __bufferlessInference: BrowserInference }
    ).__bufferlessInference.getStatus(),
  );
  expect(status).toBe("failed");
});

test("measures decision latency in desktop Chromium", async ({ page }) => {
  await page.goto("/?policy=c&ml=1");
  await waitForInference(page);

  const inputs = parity.vectors.map((v) => v.raw_inputs);
  const measured = await page.evaluate(
    async ({ inputs, iterations }) => {
      const client = (window as unknown as { __bufferlessInference: BrowserInference })
        .__bufferlessInference;
      // Warm up the worker and JIT.
      for (let i = 0; i < 20; i += 1) {
        await client.predict(inputs[i % inputs.length], { deadlineMs: 1000 });
      }
      const roundTrip: number[] = [];
      for (let i = 0; i < iterations; i += 1) {
        const started = performance.now();
        const outcome = await client.predict(inputs[i % inputs.length], {
          deadlineMs: 1000,
        });
        roundTrip.push(performance.now() - started);
        if (!outcome.ok) {
          throw new Error("unexpected fallback " + outcome.reason);
        }
      }
      // Synchronous cache lookups, as a dash.js rule would call them.
      await Promise.all(
        inputs.map((input) => client.predict(input, { deadlineMs: 1000 })),
      );
      const cached: number[] = [];
      for (let i = 0; i < iterations; i += 1) {
        const started = performance.now();
        const outcome = client.predictNow(inputs[i % inputs.length]);
        cached.push(performance.now() - started);
        if (!outcome.ok) {
          throw new Error("unexpected cache miss " + outcome.reason);
        }
      }
      return { roundTrip, cached, stats: client.getStats() };
    },
    { inputs, iterations: BENCHMARK_ITERATIONS },
  );

  const summary = (values: number[]) => ({
    p50: percentile(values, 50),
    p95: percentile(values, 95),
    max: Math.max(...values),
  });
  const roundTrip = summary(measured.roundTrip);
  const cached = summary(measured.cached);
  console.log(
    "decision latency, async worker round trip (" +
      measured.roundTrip.length +
      " calls): p50 " +
      roundTrip.p50.toFixed(3) +
      " ms, p95 " +
      roundTrip.p95.toFixed(3) +
      " ms, max " +
      roundTrip.max.toFixed(3) +
      " ms",
  );
  console.log(
    "decision latency, synchronous cached predictNow (" +
      measured.cached.length +
      " calls): p50 " +
      cached.p50.toFixed(3) +
      " ms, p95 " +
      cached.p95.toFixed(3) +
      " ms, max " +
      cached.max.toFixed(3) +
      " ms",
  );
  console.log("client stats: " + JSON.stringify(measured.stats.latency));
  expect(roundTrip.p95).toBeLessThan(DEADLINE_BUDGET_MS);
  expect(cached.p95).toBeLessThan(DEADLINE_BUDGET_MS);
});

test("reports production bundle sizes for the inference path", async () => {
  const assets = readdirSync(path.join(distDir, "assets"));
  const find = (prefix: string) => {
    const name = assets.find((f) => f.startsWith(prefix) && f.endsWith(".js"));
    if (!name) {
      throw new Error("missing " + prefix + " chunk in dist/assets");
    }
    return path.join(distDir, "assets", name);
  };
  const main = size(find("index-"));
  const client = size(find("client-"));
  const worker = size(find("worker-"));
  const weightsFile = path.join(distDir, "models", "mlp-v2", "weights.json");
  expect(statSync(weightsFile).isFile()).toBe(true);
  const weights = size(weightsFile);

  const inferenceGzip = client.gzip + worker.gzip;
  console.log(
    [
      "bundle sizes (raw / gzip -9 bytes):",
      "  main entry: " + main.raw + " / " + main.gzip,
      "  inference client chunk: " + client.raw + " / " + client.gzip,
      "  inference worker chunk: " + worker.raw + " / " + worker.gzip,
      "  client + worker: gzip " + inferenceGzip,
      "  weights.json: " + weights.raw + " / " + weights.gzip,
      "  inference code + weights: gzip " + (inferenceGzip + weights.gzip),
      "  ONNX Runtime Web WASM for comparison: gzip " + ORT_WEB_WASM_GZIP_BYTES,
    ].join("\n"),
  );

  // The worker must be a separate chunk, loaded off the main thread.
  const clientSource = readFileSync(find("client-"), "utf8");
  expect(clientSource).toMatch(/new Worker\(/);
  expect(inferenceGzip + weights.gzip).toBeLessThan(ORT_WEB_WASM_GZIP_BYTES / 20);
});
