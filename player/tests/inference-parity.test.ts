import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { extractFeatures, FEATURE_NAMES } from "../src/inference/features.js";
import { forwardFromFeatures, normalizeFeatures } from "../src/inference/mlp.js";
import { parseWeightsJson } from "../src/inference/weights.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const modelDir = path.resolve(here, "..", "..", "ml", "models", "mlp-v1");

interface ParityVector {
  row_id: string;
  raw_inputs: unknown;
  raw_features: number[];
  normalized_features: number[];
  expected_p50_ms: number;
  expected_p90_ms: number;
}

const weightsText = readFileSync(path.join(modelDir, "weights.json"), "utf8");
const parity = JSON.parse(
  readFileSync(path.join(modelDir, "parity_vectors.json"), "utf8"),
) as {
  model_version: string;
  feature_schema_version: number;
  count: number;
  vectors: ParityVector[];
};

// Tolerance for Python-to-TypeScript parity.
const REL_TOL = 1e-5;
const ABS_TOL_MS = 1e-3;
const FEATURE_ABS_TOL = 1e-9;

function parsedWeights() {
  const result = parseWeightsJson(weightsText, {
    expectedModelVersion: "mlp-v1",
  });
  if (!result.ok) {
    throw new Error(result.reason + ": " + result.message);
  }
  return result.weights;
}

describe("Python to TypeScript parity on mlp-v1", () => {
  const weights = parsedWeights();

  it("loads mlp-v1 weights with the schema v1 feature list", () => {
    expect(weights.modelVersion).toBe(parity.model_version);
    expect(weights.featureSchemaVersion).toBe(parity.feature_schema_version);
    expect(weights.featureNames).toEqual([...FEATURE_NAMES]);
    expect(parity.vectors).toHaveLength(32);
    expect(parity.count).toBe(32);
  });

  it("matches raw features, normalized features, and predictions", () => {
    let maxFeatureDiff = 0;
    let maxNormalizedDiff = 0;
    let maxRelDiff = 0;
    let maxAbsDiff = 0;

    for (const vector of parity.vectors) {
      const features = extractFeatures(vector.raw_inputs);
      expect(features.ok, vector.row_id).toBe(true);
      if (!features.ok) {
        continue;
      }
      expect(features.features).toHaveLength(vector.raw_features.length);
      features.features.forEach((value, i) => {
        maxFeatureDiff = Math.max(
          maxFeatureDiff,
          Math.abs(value - vector.raw_features[i]!),
        );
      });

      const normalized = normalizeFeatures(weights, features.features);
      normalized.forEach((value, i) => {
        maxNormalizedDiff = Math.max(
          maxNormalizedDiff,
          Math.abs(value - vector.normalized_features[i]!),
        );
      });

      const prediction = forwardFromFeatures(weights, features.features);
      for (const [actual, expected] of [
        [prediction.p50Ms, vector.expected_p50_ms],
        [prediction.p90Ms, vector.expected_p90_ms],
      ] as const) {
        const absDiff = Math.abs(actual - expected);
        const relDiff = absDiff / Math.abs(expected);
        maxAbsDiff = Math.max(maxAbsDiff, absDiff);
        maxRelDiff = Math.max(maxRelDiff, relDiff);
        expect(absDiff <= ABS_TOL_MS || relDiff <= REL_TOL, vector.row_id).toBe(true);
        expect(relDiff, vector.row_id).toBeLessThanOrEqual(REL_TOL);
      }
      expect(prediction.p90Ms).toBeGreaterThanOrEqual(prediction.p50Ms);
      expect(prediction.p50Ms).toBeGreaterThan(0);
    }

    console.log(
      "parity over " +
        parity.vectors.length +
        " vectors: max feature diff " +
        maxFeatureDiff.toExponential(3) +
        ", max normalized diff " +
        maxNormalizedDiff.toExponential(3) +
        ", max rel diff " +
        maxRelDiff.toExponential(3) +
        ", max abs diff " +
        maxAbsDiff.toExponential(3) +
        " ms",
    );
    expect(maxFeatureDiff).toBeLessThanOrEqual(FEATURE_ABS_TOL);
    expect(maxNormalizedDiff).toBeLessThanOrEqual(FEATURE_ABS_TOL);
  });
});
