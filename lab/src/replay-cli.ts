import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";

import {
  buildArmTrace,
  readClipTimeline,
  type RawRunFile,
  type ReplayTrace,
} from "./replay/export.js";

/**
 * Exports replay traces for the Compare page from recorded benchmark runs.
 *
 * Usage:
 *   pnpm --filter @bufferless/lab replays -- \
 *     --raw-dir /workspace/bufferless-data/benchmark-v2/raw/raw \
 *     --runs ../reports/benchmark-v2/holdout-runs.json \
 *     --media-dir /workspace/bufferless-media-out \
 *     --out-dir ../player/public/replays
 */

interface RunsFile {
  benchmarkId: string;
  split: string;
  gitCommit: string;
  modelVersion: string;
  runs: { runKey: string }[];
}

interface ScenarioSpec {
  id: string;
  clip: string;
  clipTitle: string;
  script: string;
  scriptLabel: string;
  seed: number;
}

const CLIP_TITLES: Record<string, string> = {
  "big-buck-bunny": "Big Buck Bunny",
  sintel: "Sintel",
};

const SCRIPT_LABELS: Record<string, string> = {
  "steady-fast": "Steady fast",
  "steady-constrained": "Steady constrained",
  "gradual-slowdown": "Gradual slowdown",
  "repeated-dips": "Repeated dips",
  outage: "Brief outage",
  recovery: "Recovery after outage",
  "sharp-cliff": "Sharp cliff",
  "volatile-cellular": "Volatile cellular",
  "deep-congestion": "Deep congestion",
  "bursty-mobile": "Bursty mobile",
};

function scenario(
  clip: string,
  script: string,
  seed: number,
  scriptLabel = SCRIPT_LABELS[script] ?? script,
): ScenarioSpec {
  return {
    id: clip + "__" + script + "__seed-" + seed,
    clip,
    clipTitle: CLIP_TITLES[clip] ?? clip,
    script,
    scriptLabel,
    seed,
  };
}

/** Recorded benchmark-v2 holdout scenarios published on the Compare page. */
export const RECORDED_SCENARIOS: ScenarioSpec[] = [
  scenario("big-buck-bunny", "sharp-cliff", 203),
  scenario("big-buck-bunny", "bursty-mobile", 203),
  scenario("big-buck-bunny", "volatile-cellular", 203),
  scenario("big-buck-bunny", "deep-congestion", 203),
  scenario("big-buck-bunny", "recovery", 203),
  scenario("big-buck-bunny", "outage", 203),
  scenario("big-buck-bunny", "steady-constrained", 203),
  scenario("big-buck-bunny", "steady-fast", 203),
  scenario("sintel", "sharp-cliff", 203),
  scenario("sintel", "bursty-mobile", 203),
];

/**
 * Scenarios listed in the picker that have no recorded benchmark runs, so the
 * page can show its "not run yet" state. Oscillating bandwidth is named in the
 * product spec but is not one of the versioned benchmark-v2 network scripts.
 */
export const UNRUN_SCENARIOS: ScenarioSpec[] = [
  scenario("big-buck-bunny", "oscillating-bandwidth", 203, "Oscillating bandwidth"),
];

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

/**
 * Formats generated files with the repository Prettier configuration when
 * Prettier is installed, so exported traces match `pnpm format:check`.
 */
async function formatWithPrettier(filePath: string, contents: string): Promise<string> {
  try {
    const prettier = (await import("prettier")) as typeof import("prettier");
    const config = (await prettier.resolveConfig(filePath)) ?? {};
    return await prettier.format(contents, { ...config, filepath: filePath });
  } catch {
    return contents;
  }
}

async function writeJson(file: string, value: unknown): Promise<void> {
  await writeFile(
    file,
    await formatWithPrettier(file, JSON.stringify(value, null, 1) + "\n"),
    "utf8",
  );
}

async function readJson<T>(file: string): Promise<T> {
  return JSON.parse(await readFile(file, "utf8")) as T;
}

export async function exportReplays(options: {
  rawDir: string;
  runsFile: string;
  mediaDir: string;
  outDir: string;
}): Promise<string[]> {
  const runsFile = await readJson<RunsFile>(options.runsFile);
  const known = new Set(runsFile.runs.map((r) => r.runKey));
  await mkdir(options.outDir, { recursive: true });
  const written: string[] = [];
  const index: Record<string, unknown>[] = [];
  const timelines = new Map<string, ReturnType<typeof readClipTimeline>>();

  const loadRun = async (runKey: string): Promise<RawRunFile> => {
    const file = path.join(options.rawDir, runsFile.split, runKey + ".json");
    if (!known.has(runKey) || !existsSync(file)) {
      throw new Error("Missing recorded run " + runKey + " (" + file + ")");
    }
    return readJson<RawRunFile>(file);
  };

  for (const spec of RECORDED_SCENARIOS) {
    if (!timelines.has(spec.clip)) {
      timelines.set(
        spec.clip,
        readClipTimeline(
          await readJson(path.join(options.mediaDir, spec.clip, "segments.json")),
        ),
      );
    }
    const timeline = timelines.get(spec.clip)!;
    const stockRun = await loadRun(spec.id + "__a");
    const bufferlessRun = await loadRun(spec.id + "__c");
    const arms: ReplayTrace["arms"] = {
      stock: buildArmTrace(stockRun, timeline, "a"),
      bufferless: buildArmTrace(bufferlessRun, timeline, "c"),
    };
    const trace: ReplayTrace = {
      schemaVersion: 1,
      scenarioId: spec.id,
      evidenceType: "controlled_network_replay",
      benchmarkId: runsFile.benchmarkId,
      split: runsFile.split,
      clip: spec.clip,
      script: spec.script,
      scriptVersion: stockRun.summary.scriptVersion,
      seed: spec.seed,
      gitCommit: runsFile.gitCommit,
      modelVersion: runsFile.modelVersion,
      durationMs: Math.max(arms.stock.endMs, arms.bufferless.endMs),
      bufferSource:
        "Reconstructed from recorded segment download completions and the packaged segment timeline.",
      arms,
    };
    const fileName = spec.id + ".json";
    await writeJson(path.join(options.outDir, fileName), trace);
    written.push(fileName);
    index.push({
      id: spec.id,
      label: spec.clipTitle + " - " + spec.scriptLabel + " (seed " + spec.seed + ")",
      clip: spec.clip,
      clipTitle: spec.clipTitle,
      script: spec.script,
      scriptLabel: spec.scriptLabel,
      seed: spec.seed,
      recorded: true,
      file: fileName,
      hasFailure:
        arms.stock.status !== "completed" || arms.bufferless.status !== "completed",
    });
  }

  for (const spec of UNRUN_SCENARIOS) {
    index.push({
      id: spec.id,
      label: spec.clipTitle + " - " + spec.scriptLabel,
      clip: spec.clip,
      clipTitle: spec.clipTitle,
      script: spec.script,
      scriptLabel: spec.scriptLabel,
      seed: spec.seed,
      recorded: false,
      file: null,
      hasFailure: false,
    });
  }

  const indexFile = {
    schemaVersion: 1,
    evidenceType: "controlled_network_replay",
    benchmarkId: runsFile.benchmarkId,
    split: runsFile.split,
    gitCommit: runsFile.gitCommit,
    modelVersion: runsFile.modelVersion,
    scenarios: index,
  };
  await writeJson(path.join(options.outDir, "index.json"), indexFile);
  written.push("index.json");
  return written;
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const written = await exportReplays({
    rawDir: path.resolve(
      args["raw-dir"] ?? "/workspace/bufferless-data/benchmark-v2/raw/raw",
    ),
    runsFile: path.resolve(args["runs"] ?? "../reports/benchmark-v2/holdout-runs.json"),
    mediaDir: path.resolve(args["media-dir"] ?? "/workspace/bufferless-media-out"),
    outDir: path.resolve(args["out-dir"] ?? "../player/public/replays"),
  });
  console.log("Wrote replay files:");
  for (const f of written) {
    console.log("  " + f);
  }
}

const entry = process.argv[1];
if (
  entry !== undefined &&
  import.meta.url === pathToFileURL(path.resolve(entry)).href
) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
