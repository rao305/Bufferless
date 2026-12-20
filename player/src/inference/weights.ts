/**
 * Parsing and validation for exported MLP weights (ml/models/mlp-v1/weights.json).
 *
 * The weights schema version, the model version, and the feature schema version
 * are checked together. Anything missing, malformed, or unexpected is rejected
 * with a reason code instead of being used for inference.
 */

import { FEATURE_NAMES, FEATURE_SCHEMA_VERSION, HISTORY_WINDOW } from "./features.js";

export const WEIGHTS_SCHEMA_VERSION = 1;
export const OUTPUT_HEAD_TYPE = "log_ms_monotonic_softplus";

export type WeightsRejectionReason =
  "invalid_weights" | "schema_mismatch" | "stale_model";

export interface DenseLayer {
  inFeatures: number;
  outFeatures: number;
  activation: "relu" | "none";
  /** Row-major [outFeatures][inFeatures]. */
  weight: number[][];
  bias: number[];
}

/**
 * Optional volatility-scaled split-conformal calibration (mlp-v5 and later).
 * Absent on mlp-v1..v4 weights, which keep the constant log offset only.
 */
export interface VolatilityCalibration {
  quantile: number;
  spreadFloor: number;
  spreadWeight: number;
  volatilityWeight: number;
  dropWeight: number;
  minSigma: number;
  maxSigma: number;
}

export interface OutputHead {
  logClampMin: number;
  logClampMax: number;
  calibrationLogOffsetP50: number;
  calibrationLogOffsetP90: number;
  /** Null when the weights carry no volatility-scaled calibration. */
  volatilityCalibration: VolatilityCalibration | null;
}

export interface ModelWeights {
  schemaVersion: number;
  modelVersion: string;
  featureSchemaVersion: number;
  featureNames: string[];
  mean: number[];
  std: number[];
  clipMin: number[] | null;
  clipMax: number[] | null;
  zClamp: number | null;
  layers: DenseLayer[];
  outputHead: OutputHead;
  /** training_metadata.created_at in ms since the epoch, or null if absent. */
  createdAtMs: number | null;
}

export interface WeightsValidationOptions {
  /** Reject weights whose model_version differs from this value. */
  expectedModelVersion?: string;
  /** Reject weights whose feature_schema_version differs from this value. */
  expectedFeatureSchemaVersion?: number;
  /** Reject weights trained longer ago than this. */
  maxModelAgeMs?: number;
  /** Clock used for the age check. Defaults to Date.now. */
  nowMs?: number;
}

export type WeightsValidationResult =
  | { ok: true; weights: ModelWeights }
  | { ok: false; reason: WeightsRejectionReason; message: string };

class Invalid extends Error {
  constructor(
    readonly reason: WeightsRejectionReason,
    message: string,
  ) {
    super(message);
  }
}

function fail(reason: WeightsRejectionReason, message: string): never {
  throw new Invalid(reason, message);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function record(value: unknown, where: string): Record<string, unknown> {
  if (!isRecord(value)) {
    fail("invalid_weights", where + " must be an object");
  }
  return value;
}

function finite(value: unknown, where: string): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    fail("invalid_weights", where + " must be a finite number");
  }
  return value;
}

function positiveInt(value: unknown, where: string): number {
  const n = finite(value, where);
  if (!Number.isInteger(n) || n <= 0) {
    fail("invalid_weights", where + " must be a positive integer");
  }
  return n;
}

function finiteList(value: unknown, length: number, where: string): number[] {
  if (!Array.isArray(value) || value.length !== length) {
    fail("invalid_weights", where + " must be an array of length " + length);
  }
  return (value as unknown[]).map((v, i) => finite(v, where + "[" + i + "]"));
}

function parseLayer(value: unknown, index: number, expectedIn: number): DenseLayer {
  const where = "layers[" + index + "]";
  const layer = record(value, where);
  const inFeatures = positiveInt(layer.in_features, where + ".in_features");
  const outFeatures = positiveInt(layer.out_features, where + ".out_features");
  if (inFeatures !== expectedIn) {
    fail(
      "invalid_weights",
      where + ".in_features is " + inFeatures + ", expected " + expectedIn,
    );
  }
  const activation = layer.activation;
  if (activation !== "relu" && activation !== "none") {
    fail("invalid_weights", where + ".activation must be relu or none");
  }
  if (!Array.isArray(layer.weight) || layer.weight.length !== outFeatures) {
    fail("invalid_weights", where + ".weight must have " + outFeatures + " rows");
  }
  const weight = (layer.weight as unknown[]).map((row, i) =>
    finiteList(row, inFeatures, where + ".weight[" + i + "]"),
  );
  const bias = finiteList(layer.bias, outFeatures, where + ".bias");
  return { inFeatures, outFeatures, activation, weight, bias };
}

export const VOLATILITY_CALIBRATION_TYPE = "volatility_scaled_split_conformal";

function parseVolatilityCalibration(value: unknown): VolatilityCalibration | null {
  if (value === undefined || value === null) {
    return null;
  }
  const block = record(value, "output_head.volatility_calibration");
  if (block.type !== VOLATILITY_CALIBRATION_TYPE) {
    fail(
      "schema_mismatch",
      "unsupported volatility_calibration.type " + String(block.type),
    );
  }
  const parsed: VolatilityCalibration = {
    quantile: finite(block.quantile, "volatility_calibration.quantile"),
    spreadFloor: finite(block.spread_floor, "volatility_calibration.spread_floor"),
    spreadWeight: finite(block.spread_weight, "volatility_calibration.spread_weight"),
    volatilityWeight: finite(
      block.volatility_weight,
      "volatility_calibration.volatility_weight",
    ),
    dropWeight: finite(block.drop_weight, "volatility_calibration.drop_weight"),
    minSigma: finite(block.min_sigma, "volatility_calibration.min_sigma"),
    maxSigma: finite(block.max_sigma, "volatility_calibration.max_sigma"),
  };
  if (parsed.minSigma > parsed.maxSigma) {
    fail("invalid_weights", "volatility_calibration.min_sigma exceeds max_sigma");
  }
  return parsed;
}

function parseCreatedAt(metadata: unknown): number | null {
  if (!isRecord(metadata) || typeof metadata.created_at !== "string") {
    return null;
  }
  const parsed = Date.parse(metadata.created_at);
  return Number.isFinite(parsed) ? parsed : null;
}

/** Validates a parsed weights JSON value and returns typed weights. */
export function parseWeights(
  data: unknown,
  options: WeightsValidationOptions = {},
): WeightsValidationResult {
  try {
    return { ok: true, weights: parse(data, options) };
  } catch (error) {
    if (error instanceof Invalid) {
      return { ok: false, reason: error.reason, message: error.message };
    }
    throw error;
  }
}

/** Parses weights from JSON text. */
export function parseWeightsJson(
  text: string,
  options: WeightsValidationOptions = {},
): WeightsValidationResult {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return {
      ok: false,
      reason: "invalid_weights",
      message: "weights are not valid JSON",
    };
  }
  return parseWeights(data, options);
}

function parse(data: unknown, options: WeightsValidationOptions): ModelWeights {
  const root = record(data, "weights");

  const schemaVersion = finite(root.schema_version, "schema_version");
  if (schemaVersion !== WEIGHTS_SCHEMA_VERSION) {
    fail(
      "schema_mismatch",
      "unsupported weights schema_version " + String(schemaVersion),
    );
  }

  if (typeof root.model_version !== "string" || root.model_version === "") {
    fail("invalid_weights", "model_version must be a non-empty string");
  }
  const modelVersion = root.model_version;
  const featureSchemaVersion = finite(
    root.feature_schema_version,
    "feature_schema_version",
  );
  const expectedFeatureSchema =
    options.expectedFeatureSchemaVersion ?? FEATURE_SCHEMA_VERSION;
  if (featureSchemaVersion !== expectedFeatureSchema) {
    fail(
      "schema_mismatch",
      "feature_schema_version " +
        String(featureSchemaVersion) +
        " does not match expected " +
        expectedFeatureSchema,
    );
  }
  if (
    options.expectedModelVersion !== undefined &&
    modelVersion !== options.expectedModelVersion
  ) {
    fail(
      "schema_mismatch",
      "model_version " +
        modelVersion +
        " does not match expected " +
        options.expectedModelVersion,
    );
  }

  if (root.history_window !== undefined && root.history_window !== HISTORY_WINDOW) {
    fail(
      "schema_mismatch",
      "history_window " + String(root.history_window) + " is not supported",
    );
  }

  const names = root.feature_names;
  if (
    !Array.isArray(names) ||
    names.length !== FEATURE_NAMES.length ||
    !FEATURE_NAMES.every((name, i) => names[i] === name)
  ) {
    fail(
      "schema_mismatch",
      "feature_names do not match feature schema " + FEATURE_SCHEMA_VERSION,
    );
  }

  const normalization = record(root.normalization, "normalization");
  const count = FEATURE_NAMES.length;
  const mean = finiteList(normalization.mean, count, "normalization.mean");
  const std = finiteList(normalization.std, count, "normalization.std");
  std.forEach((s, i) => {
    if (s <= 0) {
      fail("invalid_weights", "normalization.std[" + i + "] must be > 0");
    }
  });
  let clipMin: number[] | null = null;
  let clipMax: number[] | null = null;
  if (normalization.clip_min !== undefined || normalization.clip_max !== undefined) {
    clipMin = finiteList(normalization.clip_min, count, "normalization.clip_min");
    clipMax = finiteList(normalization.clip_max, count, "normalization.clip_max");
    for (let i = 0; i < count; i += 1) {
      if (clipMin[i]! > clipMax[i]!) {
        fail(
          "invalid_weights",
          "normalization.clip_min[" + i + "] must be <= clip_max[" + i + "]",
        );
      }
    }
  }
  let zClamp: number | null = null;
  if (normalization.z_clamp !== undefined) {
    zClamp = finite(normalization.z_clamp, "normalization.z_clamp");
    if (zClamp <= 0) {
      fail("invalid_weights", "normalization.z_clamp must be > 0");
    }
  }

  if (!Array.isArray(root.layers) || root.layers.length === 0) {
    fail("invalid_weights", "layers must be a non-empty array");
  }
  const layers: DenseLayer[] = [];
  let expectedIn = count;
  (root.layers as unknown[]).forEach((layer, i) => {
    const parsed = parseLayer(layer, i, expectedIn);
    layers.push(parsed);
    expectedIn = parsed.outFeatures;
  });
  const last = layers[layers.length - 1]!;
  if (last.outFeatures !== 2) {
    fail("invalid_weights", "final layer must have 2 outputs");
  }
  if (last.activation !== "none") {
    fail("invalid_weights", "final layer must have activation none");
  }

  const head = record(root.output_head, "output_head");
  if (head.type !== OUTPUT_HEAD_TYPE) {
    fail("schema_mismatch", "unsupported output_head.type " + String(head.type));
  }
  const logClampMin = finite(head.log_clamp_min, "output_head.log_clamp_min");
  const logClampMax = finite(head.log_clamp_max, "output_head.log_clamp_max");
  if (logClampMin >= logClampMax) {
    fail("invalid_weights", "log_clamp_min must be below log_clamp_max");
  }
  const offsets =
    head.calibration_log_offset === undefined
      ? [0, 0]
      : finiteList(
          head.calibration_log_offset,
          2,
          "output_head.calibration_log_offset",
        );

  const volatilityCalibration = parseVolatilityCalibration(head.volatility_calibration);

  const createdAtMs = parseCreatedAt(root.training_metadata);
  if (options.maxModelAgeMs !== undefined) {
    if (createdAtMs === null) {
      fail("stale_model", "model age cannot be checked: created_at is missing");
    }
    const age = (options.nowMs ?? Date.now()) - createdAtMs;
    if (age > options.maxModelAgeMs) {
      fail(
        "stale_model",
        "model is " + Math.round(age) + " ms old, limit is " + options.maxModelAgeMs,
      );
    }
  }

  return {
    schemaVersion,
    modelVersion,
    featureSchemaVersion,
    featureNames: [...FEATURE_NAMES],
    mean,
    std,
    clipMin,
    clipMax,
    zClamp,
    layers,
    outputHead: {
      logClampMin,
      logClampMax,
      calibrationLogOffsetP50: offsets[0]!,
      calibrationLogOffsetP90: offsets[1]!,
      volatilityCalibration,
    },
    createdAtMs,
  };
}
