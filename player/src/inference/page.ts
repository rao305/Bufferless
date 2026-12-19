/**
 * Background model loading for the watch page.
 *
 * The client module, the worker, and the weights are loaded after the page's
 * load event and never awaited by playback. Nothing here changes quality
 * selection; policy C will read predictions from the client later.
 */

import type { InferenceClient } from "./client.js";

export const DEFAULT_WEIGHTS_URL = "/models/mlp-v3/weights.json";

export interface PageInferenceOptions {
  weightsUrl?: string;
}

/** Starts loading the model in the background and returns the client. */
export async function startPageInference(
  options: PageInferenceOptions = {},
): Promise<InferenceClient> {
  const { InferenceClient } = await import("./client.js");
  const client = new InferenceClient({
    weightsUrl: options.weightsUrl ?? DEFAULT_WEIGHTS_URL,
    validation: { expectedModelVersion: "mlp-v3" },
  });
  client.start();
  return client;
}

function afterPageLoad(callback: () => void): void {
  if (document.readyState === "complete") {
    setTimeout(callback, 0);
  } else {
    window.addEventListener("load", () => setTimeout(callback, 0), {
      once: true,
    });
  }
}

/**
 * Schedules background model loading once the page has loaded. The weights
 * URL can be overridden with ?modelUrl= for testing load failures.
 */
export function schedulePageInference(
  onClient: (client: InferenceClient) => void,
  search: string = window.location.search,
): void {
  const override = new URLSearchParams(search).get("modelUrl");
  afterPageLoad(() => {
    startPageInference(override ? { weightsUrl: override } : {})
      .then(onClient)
      .catch(() => {
        // Model loading is optional and must not affect playback.
      });
  });
}
