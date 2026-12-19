import type { WorkerLike } from "../../src/inference/client.js";
import { predictFromInputs } from "../../src/inference/mlp.js";
import type { WorkerRequest, WorkerResponse } from "../../src/inference/protocol.js";
import { parseWeights } from "../../src/inference/weights.js";

export interface FakeWorkerOptions {
  /** Delay before each prediction response, in ms. */
  responseDelayMs?: number;
  /** Crash instead of answering prediction requests. */
  crashOnPredict?: boolean;
  /** Throw when the worker is constructed. */
  throwOnCreate?: boolean;
}

/** In-process stand-in for the inference worker, with the same message flow. */
export class FakeWorker implements WorkerLike {
  onmessage: ((event: MessageEvent<WorkerResponse>) => void) | null = null;
  onerror: ((event: ErrorEvent) => void) | null = null;
  terminated = false;
  predictCount = 0;

  constructor(private readonly options: FakeWorkerOptions = {}) {
    if (options.throwOnCreate) {
      throw new Error("worker creation failed");
    }
  }

  private model: ReturnType<typeof parseWeights> | null = null;

  postMessage(message: WorkerRequest): void {
    if (this.terminated) {
      throw new Error("worker terminated");
    }
    setTimeout(() => this.handle(message), 0);
  }

  private reply(message: WorkerResponse): void {
    if (!this.terminated) {
      this.onmessage?.({ data: message } as MessageEvent<WorkerResponse>);
    }
  }

  private handle(message: WorkerRequest): void {
    if (this.terminated) {
      return;
    }
    if (message.type === "init") {
      const parsed = parseWeights(message.weights, message.options);
      if (!parsed.ok) {
        this.reply({
          type: "rejected",
          reason: parsed.reason,
          message: parsed.message,
        });
        return;
      }
      this.model = parsed;
      this.reply({
        type: "ready",
        modelVersion: parsed.weights.modelVersion,
        featureSchemaVersion: parsed.weights.featureSchemaVersion,
      });
      return;
    }
    this.predictCount += 1;
    if (this.options.crashOnPredict) {
      this.crash();
      return;
    }
    const respond = () => {
      if (!this.model || !this.model.ok) {
        return;
      }
      const result = predictFromInputs(this.model.weights, message.input);
      if (result.ok) {
        this.reply({
          type: "result",
          id: message.id,
          ok: true,
          p50Ms: result.p50Ms,
          p90Ms: result.p90Ms,
        });
      } else {
        this.reply({
          type: "result",
          id: message.id,
          ok: false,
          reason: result.reason,
          message: result.message,
        });
      }
    };
    setTimeout(respond, this.options.responseDelayMs ?? 0);
  }

  crash(): void {
    this.onerror?.({ message: "crash" } as ErrorEvent);
  }

  terminate(): void {
    this.terminated = true;
  }
}

export function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
