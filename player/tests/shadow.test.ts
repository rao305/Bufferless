import { describe, expect, it } from "vitest";

import {
  isShadowModeRequested,
  SHADOW_DISCLAIMER,
  ShadowEvaluator,
  type ShadowInferenceClient,
} from "../src/abr/shadow.js";
import type { DownloadRecord } from "../src/instrumentation/types.js";

function makeDownload(overrides: Partial<DownloadRecord> = {}): DownloadRecord {
  return {
    kind: "download",
    runId: "run-1",
    seq: 1,
    segmentId: "chunk-480p-00001.m4s",
    policyVersion: "stock-dashjs-5.3.0",
    modelVersion: null,
    url: "http://127.0.0.1/media/big-buck-bunny/chunk-480p-00001.m4s",
    mediaType: "video",
    representationId: "video_480p",
    segmentNumber: 1,
    requestedBytes: 250_000,
    requestedBytesSource: "index",
    transferredBytes: 250_000,
    requestStartMs: 1000,
    completionMs: 1200,
    durationMs: 200,
    elapsedMs: null,
    status: "completed",
    httpStatus: 200,
    predictedMs: null,
    ...overrides,
  };
}

describe("isShadowModeRequested", () => {
  it("is opt-in and off by default", () => {
    expect(isShadowModeRequested("")).toBe(false);
    expect(isShadowModeRequested("?shadow=0")).toBe(false);
    expect(isShadowModeRequested("?shadow=1")).toBe(true);
    expect(isShadowModeRequested("?shadow=true")).toBe(true);
  });

  it("stays disabled when killSwitch is true", () => {
    expect(isShadowModeRequested("?shadow=1", true)).toBe(false);
  });
});

describe("ShadowEvaluator", () => {
  it("pairs predictions strictly with completed video chunks stock requested and measures accuracy and overhead", async () => {
    const seenInputs: unknown[] = [];
    let clock = 100;
    const client: ShadowInferenceClient = {
      getModelVersion: () => "mlp-v3",
      async predict(input: unknown) {
        seenInputs.push(input);
        clock += 2.5;
        return {
          ok: true,
          p50Ms: 180,
          p90Ms: 260,
          modelVersion: "mlp-v3",
          latencyMs: 2.5,
          cached: false,
        };
      },
    };

    const evaluator = new ShadowEvaluator({
      client,
      now: () => clock,
    });

    // Audio and aborted downloads must not be paired as matched video chunks.
    evaluator.observeDownload(makeDownload({ mediaType: "audio", segmentNumber: 1 }));
    evaluator.observeDownload(
      makeDownload({ status: "aborted", durationMs: 50, segmentNumber: 2 }),
    );

    // Stock-requested video chunks.
    evaluator.observeDownload(
      makeDownload({
        segmentNumber: 1,
        transferredBytes: 250_000,
        requestStartMs: 1000,
        completionMs: 1200,
        durationMs: 200,
      }),
    );
    evaluator.observeDownload(
      makeDownload({
        segmentNumber: 2,
        transferredBytes: 300_000,
        requestStartMs: 1400,
        completionMs: 1700,
        durationMs: 300,
      }),
    );

    const summary = await evaluator.flush();
    expect(summary.disclaimer).toBe(SHADOW_DISCLAIMER);
    expect(summary.matchedChunks).toBe(2);
    expect(summary.modelVersion).toBe("mlp-v3");
    // |200 - 180| = 20, |300 - 180| = 120 => MAE = 70, MedAE = 70
    expect(summary.p50MaeMs).toBeCloseTo(70, 5);
    expect(summary.p50MedAeMs).toBeCloseTo(70, 5);
    // 200 <= 260 (true), 300 <= 260 (false) => 0.5 coverage
    expect(summary.p90Coverage).toBeCloseTo(0.5, 5);
    expect(summary.inferenceMs.p50).toBeCloseTo(2.5, 5);
    expect(summary.inferenceMs.max).toBeCloseTo(2.5, 5);

    // Verify causal history: first prediction saw 0 completed downloads, second saw 1.
    const firstInput = seenInputs[0] as {
      history_count: number;
      requested_bytes: number;
    };
    const secondInput = seenInputs[1] as {
      history_count: number;
      requested_bytes: number;
    };
    expect(firstInput.history_count).toBe(0);
    expect(firstInput.requested_bytes).toBe(250_000);
    expect(secondInput.history_count).toBe(1);
    expect(secondInput.requested_bytes).toBe(300_000);
  });
});
