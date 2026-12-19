#!/usr/bin/env node
import path from "node:path";
import { parseArgs } from "node:util";

import {
  DEFAULT_CLIPS,
  DEFAULT_SCRIPTS,
  collectDataset,
  parseTiers,
} from "./dataset.js";
import { VIDEO_TIERS } from "./media-index.js";

const USAGE = `Usage: collect --media-dir <dir> --out-dir <dir> [options]

Collects lab download traces by sweeping each video tier through the pacing proxy.

Options:
  --media-dir <dir>         Packaged media directory (or BUFFERLESS_MEDIA_DIR)
  --out-dir <dir>           Dataset output directory
  --dataset-version <name>  Dataset version written to the manifest (default: lab-v1)
  --clips <a,b>             Clip ids (default: ${DEFAULT_CLIPS.join(",")})
  --scripts <a,b>           Script names (default: all six scripts)
  --tiers <a,b>             Video tiers (default: ${VIDEO_TIERS.join(",")})
  --seeds <a,b>             Seeds (default: 1,2,3,4,5,6)
  --session-ms <n>          Trace time per session before stopping (default: 35000)
  --concurrency <n>         Sessions run at the same time (default: 3)
  --timeout-ms <n>          Per-request timeout (default: 30000)
  --retry-delay-ms <n>      Pause before retrying a failed request (default: 500)
  --scripts-dir <dir>       Script directory (default: lab/scripts)
  --help                    Show this message
`;

function list(value: string): string[] {
  return value
    .split(",")
    .map((item) => item.trim())
    .filter((item) => item !== "");
}

function positiveInt(
  name: string,
  value: string | undefined,
  fallback: number,
): number {
  if (value === undefined) {
    return fallback;
  }
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new Error(`--${name} must be a positive integer, got "${value}"`);
  }
  return parsed;
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      "media-dir": { type: "string" },
      "out-dir": { type: "string" },
      "dataset-version": { type: "string" },
      clips: { type: "string" },
      scripts: { type: "string" },
      tiers: { type: "string" },
      seeds: { type: "string" },
      "session-ms": { type: "string" },
      concurrency: { type: "string" },
      "timeout-ms": { type: "string" },
      "retry-delay-ms": { type: "string" },
      "scripts-dir": { type: "string" },
      help: { type: "boolean" },
    },
  });
  if (values.help) {
    process.stdout.write(USAGE);
    return;
  }
  const mediaDir = values["media-dir"] ?? process.env.BUFFERLESS_MEDIA_DIR;
  if (!mediaDir || !values["out-dir"]) {
    throw new Error(`--media-dir and --out-dir are required\n\n${USAGE}`);
  }
  const seeds = list(values.seeds ?? "1,2,3,4,5,6").map((seed) => {
    const parsed = Number(seed);
    if (!Number.isInteger(parsed) || parsed < 0 || parsed > 0xffffffff) {
      throw new Error(`Invalid seed "${seed}"`);
    }
    return parsed;
  });
  if (seeds.length === 0) {
    throw new Error("At least one seed is required");
  }
  const summary = await collectDataset(
    {
      mediaDir: path.resolve(mediaDir),
      outDir: path.resolve(values["out-dir"]),
      datasetVersion: values["dataset-version"] ?? "lab-v1",
      clips: values.clips ? list(values.clips) : DEFAULT_CLIPS,
      scripts: values.scripts ? list(values.scripts) : DEFAULT_SCRIPTS,
      tiers: parseTiers(values.tiers ?? VIDEO_TIERS.join(",")),
      seeds,
      sessionDurationMs: positiveInt("session-ms", values["session-ms"], 35000),
      concurrency: positiveInt("concurrency", values.concurrency, 3),
      requestTimeoutMs: positiveInt("timeout-ms", values["timeout-ms"], 30000),
      retryDelayMs: positiveInt("retry-delay-ms", values["retry-delay-ms"], 500),
      ...(values["scripts-dir"]
        ? { scriptsDir: path.resolve(values["scripts-dir"]) }
        : {}),
    },
    (line) => process.stderr.write(line + "\n"),
  );
  process.stdout.write(JSON.stringify(summary, null, 2) + "\n");
}

main().catch((error: unknown) => {
  process.stderr.write(`${(error as Error).message}\n`);
  process.exitCode = 1;
});
