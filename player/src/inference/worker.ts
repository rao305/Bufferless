/**
 * Dedicated worker that owns the model and runs inference off the main thread.
 *
 * The client fetches and forwards the weights, so the worker only parses them
 * once and then answers prediction requests.
 */

import { predictFromInputs } from "./mlp.js";
import type { WorkerRequest, WorkerResponse } from "./protocol.js";
import { parseWeights, type ModelWeights } from "./weights.js";

interface WorkerScope {
  onmessage: ((event: MessageEvent<WorkerRequest>) => void) | null;
  postMessage(message: WorkerResponse): void;
}

const scope = globalThis as unknown as WorkerScope;

let model: ModelWeights | null = null;

scope.onmessage = (event) => {
  const message = event.data;
  if (message.type === "init") {
    const parsed = parseWeights(message.weights, message.options);
    if (!parsed.ok) {
      model = null;
      scope.postMessage({
        type: "rejected",
        reason: parsed.reason,
        message: parsed.message,
      });
      return;
    }
    model = parsed.weights;
    scope.postMessage({
      type: "ready",
      modelVersion: model.modelVersion,
      featureSchemaVersion: model.featureSchemaVersion,
    });
    return;
  }

  if (message.type === "predict") {
    if (!model) {
      scope.postMessage({
        type: "result",
        id: message.id,
        ok: false,
        reason: "invalid_input",
        message: "model is not loaded",
      });
      return;
    }
    const result = predictFromInputs(model, message.input);
    if (result.ok) {
      scope.postMessage({
        type: "result",
        id: message.id,
        ok: true,
        p50Ms: result.p50Ms,
        p90Ms: result.p90Ms,
      });
    } else {
      scope.postMessage({
        type: "result",
        id: message.id,
        ok: false,
        reason: result.reason,
        message: result.message,
      });
    }
  }
};
