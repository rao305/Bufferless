import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { extractFeatures } from "../src/inference/features.js";
import { parseWeights, parseWeightsJson } from "../src/inference/weights.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const modelDir = path.resolve(here, "..", "..", "ml", "models", "mlp-v1");

type Json = Record<string, unknown>;

function loadWeights(): Json {
  return JSON.parse(readFileSync(path.join(modelDir, "weights.json"), "utf8")) as Json;
}

describe("weights validation", () => {
  it("accepts the exported mlp-v1 weights", () => {
    const result = parseWeights(loadWeights(), {
      expectedModelVersion: "mlp-v1",
      expectedFeatureSchemaVersion: 1,
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.weights.layers.map((l) => l.outFeatures)).toEqual([64, 32, 2]);
      expect(result.weights.createdAtMs).not.toBeNull();
    }
  });

  it("rejects invalid JSON", () => {
    const result = parseWeightsJson("{not json");
    expect(result).toMatchObject({ ok: false, reason: "invalid_weights" });
  });

  it("rejects a model version mismatch", () => {
    const result = parseWeights(loadWeights(), {
      expectedModelVersion: "mlp-v3",
    });
    expect(result).toMatchObject({ ok: false, reason: "schema_mismatch" });
  });

  it("rejects a feature schema version mismatch", () => {
    const weights = loadWeights();
    weights.feature_schema_version = 2;
    expect(parseWeights(weights)).toMatchObject({
      ok: false,
      reason: "schema_mismatch",
    });
    expect(
      parseWeights(loadWeights(), { expectedFeatureSchemaVersion: 3 }),
    ).toMatchObject({ ok: false, reason: "schema_mismatch" });
  });

  it("rejects an unsupported weights schema version", () => {
    const weights = loadWeights();
    weights.schema_version = 99;
    expect(parseWeights(weights)).toMatchObject({
      ok: false,
      reason: "schema_mismatch",
    });
  });

  it("rejects reordered or missing feature names", () => {
    const weights = loadWeights();
    const names = [...(weights.feature_names as string[])];
    [names[0], names[1]] = [names[1]!, names[0]!];
    weights.feature_names = names;
    expect(parseWeights(weights)).toMatchObject({
      ok: false,
      reason: "schema_mismatch",
    });

    const shorter = loadWeights();
    shorter.feature_names = (shorter.feature_names as string[]).slice(1);
    expect(parseWeights(shorter)).toMatchObject({
      ok: false,
      reason: "schema_mismatch",
    });
  });

  it("rejects a stale model by age", () => {
    const weights = loadWeights();
    const createdAt = Date.parse(
      (weights.training_metadata as { created_at: string }).created_at,
    );
    const day = 24 * 60 * 60 * 1000;
    expect(
      parseWeights(weights, { maxModelAgeMs: 30 * day, nowMs: createdAt + day }),
    ).toMatchObject({ ok: true });
    expect(
      parseWeights(weights, {
        maxModelAgeMs: 30 * day,
        nowMs: createdAt + 31 * day,
      }),
    ).toMatchObject({ ok: false, reason: "stale_model" });

    const undated = loadWeights();
    delete (undated.training_metadata as Json).created_at;
    expect(parseWeights(undated, { maxModelAgeMs: day })).toMatchObject({
      ok: false,
      reason: "stale_model",
    });
  });

  it("rejects corrupted normalization stats and layers", () => {
    const zeroStd = loadWeights();
    (zeroStd.normalization as { std: number[] }).std[3] = 0;
    expect(parseWeights(zeroStd)).toMatchObject({
      ok: false,
      reason: "invalid_weights",
    });

    const nanMean = loadWeights();
    (nanMean.normalization as { mean: unknown[] }).mean[0] = "x";
    expect(parseWeights(nanMean)).toMatchObject({
      ok: false,
      reason: "invalid_weights",
    });

    const badShape = loadWeights();
    const layers = badShape.layers as Array<{ weight: number[][] }>;
    layers[1]!.weight[0] = layers[1]!.weight[0]!.slice(1);
    expect(parseWeights(badShape)).toMatchObject({
      ok: false,
      reason: "invalid_weights",
    });

    const missingLayers = loadWeights();
    delete missingLayers.layers;
    expect(parseWeights(missingLayers)).toMatchObject({
      ok: false,
      reason: "invalid_weights",
    });

    const badHead = loadWeights();
    (badHead.output_head as Json).type = "linear";
    expect(parseWeights(badHead)).toMatchObject({
      ok: false,
      reason: "schema_mismatch",
    });

    expect(parseWeights(null)).toMatchObject({
      ok: false,
      reason: "invalid_weights",
    });
  });
});

describe("feature input validation", () => {
  const valid = {
    requested_bytes: 200000,
    recent_bytes: [100000, 120000],
    recent_durations_ms: [300, 310.5],
    recent_throughput_kbps: 3000,
    last_throughput_kbps: 2900,
    recent_throughput_std_kbps: 50,
    history_count: 2,
    last_completed_age_ms: 10,
    recent_failure_count: 0,
  };

  it("accepts valid inputs, including cold start with nulls", () => {
    expect(extractFeatures(valid).ok).toBe(true);
    expect(
      extractFeatures({
        ...valid,
        recent_bytes: [],
        recent_durations_ms: [],
        recent_throughput_kbps: null,
        last_throughput_kbps: null,
        recent_throughput_std_kbps: null,
        history_count: 0,
        last_completed_age_ms: null,
      }).ok,
    ).toBe(true);
  });

  it.each([
    ["NaN requested_bytes", { requested_bytes: Number.NaN }],
    ["zero requested_bytes", { requested_bytes: 0 }],
    ["negative requested_bytes", { requested_bytes: -5 }],
    ["infinite requested_bytes", { requested_bytes: Number.POSITIVE_INFINITY }],
    ["missing requested_bytes", { requested_bytes: undefined }],
    ["negative recent bytes", { recent_bytes: [-1, 120000] }],
    ["NaN recent duration", { recent_durations_ms: [300, Number.NaN] }],
    ["mismatched history lengths", { recent_durations_ms: [300] }],
    ["negative throughput", { recent_throughput_kbps: -1 }],
    ["infinite std", { recent_throughput_std_kbps: Number.POSITIVE_INFINITY }],
    ["negative age", { last_completed_age_ms: -1 }],
    ["negative history count", { history_count: -1 }],
    ["fractional failure count", { recent_failure_count: 1.5 }],
    ["missing history", { recent_bytes: undefined }],
  ])("rejects %s", (_name, change) => {
    const result = extractFeatures({ ...valid, ...change });
    expect(result.ok).toBe(false);
  });

  it("rejects non-object inputs", () => {
    expect(extractFeatures(null).ok).toBe(false);
    expect(extractFeatures([]).ok).toBe(false);
    expect(extractFeatures("x").ok).toBe(false);
  });

  it("uses only the last five samples, newest first", () => {
    const result = extractFeatures({
      ...valid,
      recent_bytes: [1, 2, 3, 4, 5, 6, 7],
      recent_durations_ms: [1, 2, 3, 4, 5, 6, 7],
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.features[1]).toBeCloseTo(Math.log1p(7), 12);
      expect(result.features[5]).toBeCloseTo(Math.log1p(3), 12);
      expect(result.features[17]).toBe(1);
    }
  });
});
