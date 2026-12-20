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

describe("Python to TypeScript parity on mlp-v2", () => {
  const v2Dir = path.resolve(here, "..", "..", "ml", "models", "mlp-v2");
  const v2WeightsText = readFileSync(path.join(v2Dir, "weights.json"), "utf8");
  const v2Parity = JSON.parse(
    readFileSync(path.join(v2Dir, "parity_vectors.json"), "utf8"),
  ) as {
    model_version: string;
    feature_schema_version: number;
    count: number;
    vectors: ParityVector[];
  };
  const v2Result = parseWeightsJson(v2WeightsText, {
    expectedModelVersion: "mlp-v2",
  });
  if (!v2Result.ok) {
    throw new Error(v2Result.reason + ": " + v2Result.message);
  }
  const v2Weights = v2Result.weights;

  it("loads mlp-v2 weights with OOD clamping bounds", () => {
    expect(v2Weights.modelVersion).toBe("mlp-v2");
    expect(v2Weights.clipMin).toHaveLength(FEATURE_NAMES.length);
    expect(v2Weights.clipMax).toHaveLength(FEATURE_NAMES.length);
    expect(v2Weights.zClamp).toBe(5);
    expect(v2Weights.outputHead.logClampMax).toBe(10);
    expect(v2Parity.vectors).toHaveLength(32);
  });

  it("matches raw features, clamped normalized features, and predictions", () => {
    for (const vector of v2Parity.vectors) {
      const features = extractFeatures(vector.raw_inputs);
      expect(features.ok, vector.row_id).toBe(true);
      if (!features.ok) {
        continue;
      }
      const normalized = normalizeFeatures(v2Weights, features.features);
      normalized.forEach((value, i) => {
        expect(Math.abs(value - vector.normalized_features[i]!)).toBeLessThanOrEqual(
          FEATURE_ABS_TOL,
        );
      });
      const prediction = forwardFromFeatures(v2Weights, features.features);
      for (const [actual, expected] of [
        [prediction.p50Ms, vector.expected_p50_ms],
        [prediction.p90Ms, vector.expected_p90_ms],
      ] as const) {
        const absDiff = Math.abs(actual - expected);
        const relDiff = absDiff / Math.abs(expected);
        expect(absDiff <= ABS_TOL_MS || relDiff <= REL_TOL, vector.row_id).toBe(true);
        expect(relDiff, vector.row_id).toBeLessThanOrEqual(REL_TOL);
      }
      expect(prediction.p90Ms).toBeGreaterThanOrEqual(prediction.p50Ms);
    }
  });

  it("prevents OOD extrapolation spikes on steady-state inter-segment ages", () => {
    const oodInput = {
      requested_bytes: 680_000,
      recent_bytes: [680_000, 680_000, 680_000, 680_000, 680_000],
      recent_durations_ms: [280, 280, 280, 280, 280],
      recent_throughput_kbps: 19_400,
      last_throughput_kbps: 19_400,
      recent_throughput_std_kbps: 200,
      history_count: 15,
      last_completed_age_ms: 2_000,
      recent_failure_count: 0,
    };
    const extracted = extractFeatures(oodInput);
    expect(extracted.ok).toBe(true);
    if (!extracted.ok) return;
    const pred = forwardFromFeatures(v2Weights, extracted.features);
    expect(pred.p50Ms).toBeLessThan(1_000);
    expect(pred.p90Ms).toBeLessThan(1_000);
    expect(pred.p90Ms).toBeGreaterThanOrEqual(pred.p50Ms);
  });
});

describe("Python to TypeScript parity on mlp-v3", () => {
  const v3Dir = path.resolve(here, "..", "..", "ml", "models", "mlp-v3");
  const v3WeightsText = readFileSync(path.join(v3Dir, "weights.json"), "utf8");
  const v3Parity = JSON.parse(
    readFileSync(path.join(v3Dir, "parity_vectors.json"), "utf8"),
  ) as {
    model_version: string;
    feature_schema_version: number;
    count: number;
    vectors: ParityVector[];
  };
  const v3Result = parseWeightsJson(v3WeightsText, {
    expectedModelVersion: "mlp-v3",
  });
  if (!v3Result.ok) {
    throw new Error(v3Result.reason + ": " + v3Result.message);
  }
  const v3Weights = v3Result.weights;

  it("loads mlp-v3 weights with OOD clamping bounds", () => {
    expect(v3Weights.modelVersion).toBe("mlp-v3");
    expect(v3Weights.clipMin).toHaveLength(FEATURE_NAMES.length);
    expect(v3Weights.clipMax).toHaveLength(FEATURE_NAMES.length);
    expect(v3Weights.zClamp).toBe(5);
    expect(v3Weights.outputHead.logClampMax).toBe(10);
    expect(v3Parity.vectors).toHaveLength(32);
  });

  it("matches raw features, clamped normalized features, and predictions", () => {
    for (const vector of v3Parity.vectors) {
      const features = extractFeatures(vector.raw_inputs);
      expect(features.ok, vector.row_id).toBe(true);
      if (!features.ok) {
        continue;
      }
      const normalized = normalizeFeatures(v3Weights, features.features);
      normalized.forEach((value, i) => {
        expect(Math.abs(value - vector.normalized_features[i]!)).toBeLessThanOrEqual(
          FEATURE_ABS_TOL,
        );
      });
      const prediction = forwardFromFeatures(v3Weights, features.features);
      for (const [actual, expected] of [
        [prediction.p50Ms, vector.expected_p50_ms],
        [prediction.p90Ms, vector.expected_p90_ms],
      ] as const) {
        const absDiff = Math.abs(actual - expected);
        const relDiff = absDiff / Math.abs(expected);
        expect(absDiff <= ABS_TOL_MS || relDiff <= REL_TOL, vector.row_id).toBe(true);
        expect(relDiff, vector.row_id).toBeLessThanOrEqual(REL_TOL);
      }
      expect(prediction.p90Ms).toBeGreaterThanOrEqual(prediction.p50Ms);
    }
  });

  it("prevents OOD extrapolation spikes on steady-state inter-segment ages", () => {
    const oodInput = {
      requested_bytes: 680_000,
      recent_bytes: [680_000, 680_000, 680_000, 680_000, 680_000],
      recent_durations_ms: [280, 280, 280, 280, 280],
      recent_throughput_kbps: 19_400,
      last_throughput_kbps: 19_400,
      recent_throughput_std_kbps: 200,
      history_count: 15,
      last_completed_age_ms: 2_000,
      recent_failure_count: 0,
    };
    const extracted = extractFeatures(oodInput);
    expect(extracted.ok).toBe(true);
    if (!extracted.ok) return;
    const pred = forwardFromFeatures(v3Weights, extracted.features);
    expect(pred.p50Ms).toBeLessThan(1_000);
    expect(pred.p90Ms).toBeLessThan(1_000);
    expect(pred.p90Ms).toBeGreaterThanOrEqual(pred.p50Ms);
  });
});

describe("Python to TypeScript parity on mlp-v4", () => {
  const v4Dir = path.resolve(here, "..", "..", "ml", "models", "mlp-v4");
  const v4WeightsText = readFileSync(path.join(v4Dir, "weights.json"), "utf8");
  const v4Parity = JSON.parse(
    readFileSync(path.join(v4Dir, "parity_vectors.json"), "utf8"),
  ) as {
    model_version: string;
    feature_schema_version: number;
    count: number;
    vectors: ParityVector[];
  };
  const v4Result = parseWeightsJson(v4WeightsText, {
    expectedModelVersion: "mlp-v4",
  });
  if (!v4Result.ok) {
    throw new Error(v4Result.reason + ": " + v4Result.message);
  }
  const v4Weights = v4Result.weights;

  it("loads mlp-v4 weights with OOD clamping bounds", () => {
    expect(v4Weights.modelVersion).toBe("mlp-v4");
    expect(v4Weights.clipMin).toHaveLength(FEATURE_NAMES.length);
    expect(v4Weights.clipMax).toHaveLength(FEATURE_NAMES.length);
    expect(v4Weights.zClamp).toBe(5);
    expect(v4Weights.outputHead.logClampMax).toBe(10);
    expect(v4Parity.vectors).toHaveLength(32);
  });

  it("matches raw features, clamped normalized features, and predictions", () => {
    for (const vector of v4Parity.vectors) {
      const features = extractFeatures(vector.raw_inputs);
      expect(features.ok, vector.row_id).toBe(true);
      if (!features.ok) {
        continue;
      }
      const normalized = normalizeFeatures(v4Weights, features.features);
      normalized.forEach((value, i) => {
        expect(Math.abs(value - vector.normalized_features[i]!)).toBeLessThanOrEqual(
          FEATURE_ABS_TOL,
        );
      });
      const prediction = forwardFromFeatures(v4Weights, features.features);
      for (const [actual, expected] of [
        [prediction.p50Ms, vector.expected_p50_ms],
        [prediction.p90Ms, vector.expected_p90_ms],
      ] as const) {
        const absDiff = Math.abs(actual - expected);
        const relDiff = absDiff / Math.abs(expected);
        expect(absDiff <= ABS_TOL_MS || relDiff <= REL_TOL, vector.row_id).toBe(true);
        expect(relDiff, vector.row_id).toBeLessThanOrEqual(REL_TOL);
      }
      expect(prediction.p90Ms).toBeGreaterThanOrEqual(prediction.p50Ms);
    }
  });

  it("prevents OOD extrapolation spikes on steady-state inter-segment ages", () => {
    const oodInput = {
      requested_bytes: 680_000,
      recent_bytes: [680_000, 680_000, 680_000, 680_000, 680_000],
      recent_durations_ms: [280, 280, 280, 280, 280],
      recent_throughput_kbps: 19_400,
      last_throughput_kbps: 19_400,
      recent_throughput_std_kbps: 200,
      history_count: 15,
      last_completed_age_ms: 2_000,
      recent_failure_count: 0,
    };
    const extracted = extractFeatures(oodInput);
    expect(extracted.ok).toBe(true);
    if (!extracted.ok) return;
    const pred = forwardFromFeatures(v4Weights, extracted.features);
    expect(pred.p50Ms).toBeLessThan(1_000);
    expect(pred.p90Ms).toBeLessThan(1_000);
    expect(pred.p90Ms).toBeGreaterThanOrEqual(pred.p50Ms);
  });
});

describe("Python to TypeScript parity on mlp-v5", () => {
  const v5Dir = path.resolve(here, "..", "..", "ml", "models", "mlp-v5");
  const v5WeightsText = readFileSync(path.join(v5Dir, "weights.json"), "utf8");
  const v5Parity = JSON.parse(
    readFileSync(path.join(v5Dir, "parity_vectors.json"), "utf8"),
  ) as {
    model_version: string;
    feature_schema_version: number;
    count: number;
    vectors: ParityVector[];
  };
  const v5Result = parseWeightsJson(v5WeightsText, {
    expectedModelVersion: "mlp-v5",
  });
  if (!v5Result.ok) {
    throw new Error(v5Result.reason + ": " + v5Result.message);
  }
  const v5Weights = v5Result.weights;

  it("loads mlp-v5 weights with OOD clamping bounds", () => {
    expect(v5Weights.modelVersion).toBe("mlp-v5");
    expect(v5Weights.clipMin).toHaveLength(FEATURE_NAMES.length);
    expect(v5Weights.clipMax).toHaveLength(FEATURE_NAMES.length);
    expect(v5Weights.zClamp).toBe(5);
    expect(v5Weights.outputHead.logClampMax).toBe(10);
    expect(v5Parity.vectors).toHaveLength(32);
  });

  it("matches raw features, clamped normalized features, and predictions", () => {
    for (const vector of v5Parity.vectors) {
      const features = extractFeatures(vector.raw_inputs);
      expect(features.ok, vector.row_id).toBe(true);
      if (!features.ok) {
        continue;
      }
      const normalized = normalizeFeatures(v5Weights, features.features);
      normalized.forEach((value, i) => {
        expect(Math.abs(value - vector.normalized_features[i]!)).toBeLessThanOrEqual(
          FEATURE_ABS_TOL,
        );
      });
      const prediction = forwardFromFeatures(v5Weights, features.features);
      for (const [actual, expected] of [
        [prediction.p50Ms, vector.expected_p50_ms],
        [prediction.p90Ms, vector.expected_p90_ms],
      ] as const) {
        const absDiff = Math.abs(actual - expected);
        const relDiff = absDiff / Math.abs(expected);
        expect(absDiff <= ABS_TOL_MS || relDiff <= REL_TOL, vector.row_id).toBe(true);
        expect(relDiff, vector.row_id).toBeLessThanOrEqual(REL_TOL);
      }
      expect(prediction.p90Ms).toBeGreaterThanOrEqual(prediction.p50Ms);
    }
  });

  it("prevents OOD extrapolation spikes on steady-state inter-segment ages", () => {
    const oodInput = {
      requested_bytes: 680_000,
      recent_bytes: [680_000, 680_000, 680_000, 680_000, 680_000],
      recent_durations_ms: [280, 280, 280, 280, 280],
      recent_throughput_kbps: 19_400,
      last_throughput_kbps: 19_400,
      recent_throughput_std_kbps: 200,
      history_count: 15,
      last_completed_age_ms: 2_000,
      recent_failure_count: 0,
    };
    const extracted = extractFeatures(oodInput);
    expect(extracted.ok).toBe(true);
    if (!extracted.ok) return;
    const pred = forwardFromFeatures(v5Weights, extracted.features);
    expect(pred.p50Ms).toBeLessThan(1_000);
    expect(pred.p90Ms).toBeLessThan(1_000);
    expect(pred.p90Ms).toBeGreaterThanOrEqual(pred.p50Ms);
  });
});
