import { readFile } from "node:fs/promises";
import path from "node:path";

import { runBenchmarkManifest } from "./benchmark/runner.js";
import type { BenchmarkManifest } from "./benchmark/types.js";

function parseArgs(argv: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (arg.startsWith("--")) {
      const key = arg.slice(2);
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith("--")) {
        out[key] = next;
        i += 1;
      } else {
        out[key] = "true";
      }
    }
  }
  return out;
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const manifestPath = args["manifest"];
  const mediaDir = args["media-dir"];
  const appDir = args["app-dir"];
  const rawDir = args["raw-dir"];
  const outDir = args["out-dir"];

  if (!manifestPath || !mediaDir || !appDir || !rawDir || !outDir) {
    console.error(
      "Usage: bufferless-benchmark --manifest <file> --media-dir <dir> --app-dir <dir> --raw-dir <dir> --out-dir <dir> [--concurrency <n>]",
    );
    process.exit(1);
  }

  const manifest = JSON.parse(
    await readFile(path.resolve(manifestPath), "utf8"),
  ) as BenchmarkManifest;
  const concurrency = args["concurrency"] ? Number(args["concurrency"]) : undefined;

  console.log(
    `Starting benchmark split="${manifest.split}" (${manifest.clips.length} clips x ${manifest.scripts.length} scripts x ${manifest.seeds.length} seeds x ${manifest.arms.length} arms, concurrency=${concurrency ?? manifest.concurrency})`,
  );

  const runsFile = await runBenchmarkManifest({
    manifest,
    mediaDir: path.resolve(mediaDir),
    appDir: path.resolve(appDir),
    rawDir: path.resolve(rawDir),
    outDir: path.resolve(outDir),
    ...(concurrency ? { concurrency } : {}),
    onProgress: (done, total, summary) => {
      console.log(
        `[${done}/${total}] ${summary.runKey} status=${summary.status} stall=${(summary.rebufferDurationMs / 1000).toFixed(2)}s bitrate=${summary.timeWeightedBitrateKbps ?? "N/A"}kbps startup=${summary.startupDelayMs ?? "N/A"}ms`,
      );
    },
  });

  console.log(
    `Completed ${runsFile.runs.length} runs for split="${runsFile.split}". Wrote ${path.join(path.resolve(outDir), runsFile.split + "-runs.json")}`,
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
