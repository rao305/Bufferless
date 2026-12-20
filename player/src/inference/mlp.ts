/**
 * Hand-written forward pass for the download-time quantile MLP.
 *
 * Mirrors forward_from_weights() in ml/src/bufferless_ml/model.py: z-score
 * normalization, dense layers with ReLU, and the monotonic log-ms output head
 * with calibration offsets. No ML runtime or WASM is involved.
 */

import { extractFeatures } from "./features.js";
import type { ModelWeights, VolatilityCalibration } from "./weights.js";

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

// Indices into the schema-v1 feature vector.
const RECENT_THROUGHPUT_LOG_IDX = 11;
const LAST_THROUGHPUT_LOG_IDX = 12;
const THROUGHPUT_STD_LOG_IDX = 13;
const HAS_THROUGHPUT_STD_IDX = 14;

function expm1Positive(logValue: number): number {
  return logValue > 0 ? Math.expm1(logValue) : 0;
}

/**
 * Local scale for volatility-scaled split-conformal calibration. Mirrors
 * volatility_sigma() in ml/src/bufferless_ml/model.py.
 */
export function volatilitySigma(
  calibration: VolatilityCalibration,
  rawFeatures: readonly number[],
  logP50: number,
  logP90: number,
): number {
  const recent = expm1Positive(rawFeatures[RECENT_THROUGHPUT_LOG_IDX]!);
  const last = expm1Positive(rawFeatures[LAST_THROUGHPUT_LOG_IDX]!);
  const std = expm1Positive(rawFeatures[THROUGHPUT_STD_LOG_IDX]!);
  const hasStd = rawFeatures[HAS_THROUGHPUT_STD_IDX]! > 0.5;

  const cv = hasStd && recent > 0 ? std / recent : 0;
  const drop = recent > 0 && last > 0 ? Math.max(0, 1 - last / recent) : 0;
  const spread = Math.max(0, logP90 - logP50);

  const sigma =
    calibration.spreadFloor +
    calibration.spreadWeight * spread +
    calibration.volatilityWeight * cv +
    calibration.dropWeight * drop;
  return clamp(sigma, calibration.minSigma, calibration.maxSigma);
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
  let logP90Offset = logP90 + head.calibrationLogOffsetP90;
  if (head.volatilityCalibration !== null) {
    const sigma = volatilitySigma(
      head.volatilityCalibration,
      rawFeatures,
      logP50,
      logP90,
    );
    logP90Offset += head.volatilityCalibration.quantile * sigma;
  }
  const logP90Cal = clamp(Math.max(logP50Cal, logP90Offset), lo, hi);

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
