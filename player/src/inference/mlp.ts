/**
 * Hand-written forward pass for the download-time quantile MLP.
 *
 * Mirrors forward_from_weights() in ml/src/bufferless_ml/model.py: z-score
 * normalization, dense layers with ReLU, and the monotonic log-ms output head
 * with calibration offsets. No ML runtime or WASM is involved.
 */

import { extractFeatures } from "./features.js";
import type { ModelWeights } from "./weights.js";

export interface QuantilePrediction {
  p50Ms: number;
  p90Ms: number;
}

function clamp(value: number, lo: number, hi: number): number {
  if (value < lo) {
    return lo;
  }
  if (value > hi) {
    return hi;
  }
  return value;
}

/** Numerically stable softplus, matching torch.nn.functional.softplus. */
function softplus(value: number): number {
  if (value > 20) {
    return value;
  }
  return Math.log1p(Math.exp(value));
}

/**
 * Clamps raw features to training bounds when present, z-score normalizes with
 * the shipped stats, and clamps standardized z-scores when configured.
 */
export function normalizeFeatures(
  weights: ModelWeights,
  rawFeatures: readonly number[],
): number[] {
  if (rawFeatures.length !== weights.mean.length) {
    throw new Error(
      "expected " + weights.mean.length + " features, got " + rawFeatures.length,
    );
  }
  return rawFeatures.map((x, i) => {
    let val = x;
    if (weights.clipMin !== null && val < weights.clipMin[i]!) {
      val = weights.clipMin[i]!;
    }
    if (weights.clipMax !== null && val > weights.clipMax[i]!) {
      val = weights.clipMax[i]!;
    }
    let z = (val - weights.mean[i]!) / weights.std[i]!;
    if (weights.zClamp !== null) {
      z = clamp(z, -weights.zClamp, weights.zClamp);
    }
    return z;
  });
}

/**
 * Runs the network on an unnormalized feature vector and returns calibrated
 * p50 and p90 download times in ms, with p90Ms >= p50Ms > 0.
 */
export function forwardFromFeatures(
  weights: ModelWeights,
  rawFeatures: readonly number[],
): QuantilePrediction {
  let h = normalizeFeatures(weights, rawFeatures);

  for (const layer of weights.layers) {
    const next = new Array<number>(layer.outFeatures);
    for (let o = 0; o < layer.outFeatures; o += 1) {
      const row = layer.weight[o]!;
      let acc = layer.bias[o]!;
      for (let i = 0; i < row.length; i += 1) {
        acc += row[i]! * h[i]!;
      }
      next[o] = layer.activation === "relu" && acc < 0 ? 0 : acc;
    }
    h = next;
  }

  const head = weights.outputHead;
  const lo = head.logClampMin;
  const hi = head.logClampMax;
  const logP50 = clamp(h[0]!, lo, hi);
  const spread = softplus(clamp(h[1]!, lo, hi));
  const logP90 = clamp(logP50 + spread, lo, hi);

  const logP50Cal = clamp(logP50 + head.calibrationLogOffsetP50, lo, hi);
  const logP90Cal = clamp(
    Math.max(logP50Cal, logP90 + head.calibrationLogOffsetP90),
    lo,
    hi,
  );

  return { p50Ms: Math.exp(logP50Cal), p90Ms: Math.exp(logP90Cal) };
}

export type PredictResult =
  | ({ ok: true; features: number[] } & QuantilePrediction)
  | { ok: false; reason: "invalid_input"; message: string };

/** Extracts features from decision-time inputs and runs the model. */
export function predictFromInputs(
  weights: ModelWeights,
  input: unknown,
): PredictResult {
  const features = extractFeatures(input);
  if (!features.ok) {
    return { ok: false, reason: "invalid_input", message: features.message };
  }
  const prediction = forwardFromFeatures(weights, features.features);
  if (
    !Number.isFinite(prediction.p50Ms) ||
    !Number.isFinite(prediction.p90Ms) ||
    prediction.p50Ms <= 0 ||
    prediction.p90Ms < prediction.p50Ms
  ) {
    return {
      ok: false,
      reason: "invalid_input",
      message: "model produced a non-finite or invalid prediction",
    };
  }
  return { ok: true, features: features.features, ...prediction };
}
