/** Messages exchanged between the inference client and the inference worker. */

import type { WeightsRejectionReason, WeightsValidationOptions } from "./weights.js";

export type FallbackReason =
  | "not_ready"
  | "stale_model"
  | "schema_mismatch"
  | "invalid_input"
  | "worker_error"
  | "deadline_exceeded";

export const FALLBACK_REASONS: readonly FallbackReason[] = [
  "not_ready",
  "stale_model",
  "schema_mismatch",
  "invalid_input",
  "worker_error",
  "deadline_exceeded",
];

export type WorkerRequest =
  | {
      type: "init";
      weights: unknown;
      options: WeightsValidationOptions;
    }
  | {
      type: "predict";
      id: number;
      input: unknown;
    };

export type WorkerResponse =
  | {
      type: "ready";
      modelVersion: string;
      featureSchemaVersion: number;
    }
  | {
      type: "rejected";
      reason: WeightsRejectionReason;
      message: string;
    }
  | {
      type: "result";
      id: number;
      ok: true;
      p50Ms: number;
      p90Ms: number;
    }
  | {
      type: "result";
      id: number;
      ok: false;
      reason: "invalid_input";
      message: string;
    };
