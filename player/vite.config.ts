import { createReadStream, existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { defineConfig, type Connect, type Plugin } from "vite";

import { mediaServerPlugin } from "./media-server.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const MODELS_ROUTE = "/models/";
const WEIGHTS_FILE = "mlp-v5/weights.json";
const modelsDir = path.resolve(here, "..", "ml", "models");

function resolveModel(url: string): string | null {
  const relative = decodeURIComponent(url.slice(MODELS_ROUTE.length)).split("?")[0]!;
  const file = path.resolve(modelsDir, relative);
  if (!file.startsWith(modelsDir + path.sep) || !file.endsWith(".json")) {
    return null;
  }
  return existsSync(file) && statSync(file).isFile() ? file : null;
}

const serveModels: Connect.NextHandleFunction = (req, res, next) => {
  if (!req.url?.startsWith(MODELS_ROUTE)) {
    next();
    return;
  }
  const file = resolveModel(req.url);
  if (!file) {
    res.statusCode = 404;
    res.end();
    return;
  }
  res.setHeader("Content-Type", "application/json");
  createReadStream(file).pipe(res);
};

/**
 * Serves exported model files from ml/models under /models and copies
 * mlp-v1/weights.json into the production build, so the browser loads the same
 * weights that the parity tests check without a second copy in the repository.
 */
export function modelAssetsPlugin(): Plugin {
  return {
    name: "bufferless-model-assets",
    configureServer(server) {
      server.middlewares.use(serveModels);
    },
    configurePreviewServer(server) {
      server.middlewares.use(serveModels);
    },
    generateBundle() {
      const weights = path.join(modelsDir, WEIGHTS_FILE);
      if (!existsSync(weights)) {
        this.warn("ml/models/" + WEIGHTS_FILE + " not found; model not bundled");
        return;
      }
      this.emitFile({
        type: "asset",
        fileName: "models/" + WEIGHTS_FILE,
        source: readFileSync(weights),
      });
    },
  };
}

const RESULTS_ROUTE = "/results-data/";
const RESULTS_FILES = [
  "experiments.json",
  "scorecard.json",
  "holdout-runs.json",
  "dev-runs.json",
  "gates.json",
];
const benchmarkDir = path.resolve(here, "..", "reports", "benchmark-v5");
const SHADOW_FILES: Record<string, string> = {
  "shadow-summary.json": path.resolve(
    here,
    "..",
    "reports",
    "shadow-v1",
    "shadow-summary.json",
  ),
  "pilot-summary.json": path.resolve(
    here,
    "..",
    "reports",
    "pilot-v1",
    "pilot-summary.json",
  ),
};

function resolveResultsFile(url: string): string | null {
  const name = decodeURIComponent(url.slice(RESULTS_ROUTE.length)).split("?")[0]!;
  let file: string | undefined;
  if (RESULTS_FILES.includes(name)) {
    file = path.join(benchmarkDir, name);
  } else if (name in SHADOW_FILES) {
    file = SHADOW_FILES[name];
  }
  if (!file) {
    return null;
  }
  return existsSync(file) && statSync(file).isFile() ? file : null;
}

const serveResults: Connect.NextHandleFunction = (req, res, next) => {
  if (!req.url?.startsWith(RESULTS_ROUTE)) {
    next();
    return;
  }
  const file = resolveResultsFile(req.url);
  if (!file) {
    res.statusCode = 404;
    res.end();
    return;
  }
  res.setHeader("Content-Type", "application/json");
  createReadStream(file).pipe(res);
};

/**
 * Serves the committed benchmark-v5 artifacts from reports/benchmark-v5 under
 * /results-data and copies them into the production build, so the Results page
 * reads the same files that are in version control without a second copy.
 */
export function resultsDataPlugin(): Plugin {
  return {
    name: "bufferless-results-data",
    configureServer(server) {
      server.middlewares.use(serveResults);
    },
    configurePreviewServer(server) {
      server.middlewares.use(serveResults);
    },
    generateBundle() {
      for (const name of RESULTS_FILES) {
        const file = path.join(benchmarkDir, name);
        if (!existsSync(file)) {
          this.warn("reports/benchmark-v5/" + name + " not found; not bundled");
          continue;
        }
        this.emitFile({
          type: "asset",
          fileName: "results-data/" + name,
          source: readFileSync(file),
        });
      }
      for (const [name, file] of Object.entries(SHADOW_FILES)) {
        if (!existsSync(file)) {
          this.warn(file + " not found; not bundled");
          continue;
        }
        this.emitFile({
          type: "asset",
          fileName: "results-data/" + name,
          source: readFileSync(file),
        });
      }
    },
  };
}

export default defineConfig({
  plugins: [mediaServerPlugin(), modelAssetsPlugin(), resultsDataPlugin()],
  build: {
    target: "es2022",
    rollupOptions: {
      input: {
        index: path.resolve(here, "index.html"),
        compare: path.resolve(here, "compare.html"),
        results: path.resolve(here, "results.html"),
      },
    },
    sourcemap: false,
  },
});
