import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { generateScorecard, renderScorecardMarkdown } from "./benchmark/metrics.js";
import type { BenchmarkGatesFile, BenchmarkRunsFile } from "./benchmark/types.js";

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

async function readJsonIfExists<T>(filePath: string): Promise<T | null> {
  if (!existsSync(filePath)) {
    return null;
  }
  return JSON.parse(await readFile(filePath, "utf8")) as T;
}

/**
 * Derives the scorecard timestamp from its saved inputs so regenerating from
 * the same files produces byte-identical output: the latest run execution
 * time, falling back to the gates freeze time, then to the epoch when no
 * inputs exist.
 */
export function deriveGeneratedAtIso(
  devRuns: BenchmarkRunsFile | null,
  holdoutRuns: BenchmarkRunsFile | null,
  gatesFile: BenchmarkGatesFile | null,
): string {
  const candidates = [devRuns?.executedAtIso, holdoutRuns?.executedAtIso].filter(
    (value): value is string => typeof value === "string" && value.length > 0,
  );
  if (candidates.length > 0) {
    return candidates.reduce((latest, value) =>
      Date.parse(value) > Date.parse(latest) ? value : latest,
    );
  }
  if (gatesFile?.frozenAtIso) {
    return gatesFile.frozenAtIso;
  }
  return new Date(0).toISOString();
}

/**
 * Formats generated files with the repository Prettier configuration when
 * Prettier is installed, so regeneration leaves no formatting-only diffs.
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

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const dir = path.resolve(args["dir"] ?? "reports/benchmark-v1");
  await mkdir(dir, { recursive: true });

  const devRuns = await readJsonIfExists<BenchmarkRunsFile>(
    path.join(dir, "dev-runs.json"),
  );
  const holdoutRuns = await readJsonIfExists<BenchmarkRunsFile>(
    path.join(dir, "holdout-runs.json"),
  );
  const gatesFile = await readJsonIfExists<BenchmarkGatesFile>(
    path.join(dir, "gates.json"),
  );

  const report = generateScorecard({
    devRuns,
    holdoutRuns,
    gatesFile,
    generatedAtIso: deriveGeneratedAtIso(devRuns, holdoutRuns, gatesFile),
  });
  // pnpm runs this script from the lab package directory, so name the report
  // directory by its parent and basename (for example reports/benchmark-v2).
  const reportDir = path.join(path.basename(path.dirname(dir)), path.basename(dir));
  const markdown = renderScorecardMarkdown(report, reportDir.split(path.sep).join("/"));

  const jsonPath = path.join(dir, "scorecard.json");
  const mdPath = path.join(dir, "scorecard.md");
  await writeFile(
    jsonPath,
    await formatWithPrettier(jsonPath, JSON.stringify(report, null, 2) + "\n"),
    "utf8",
  );
  await writeFile(mdPath, await formatWithPrettier(mdPath, markdown), "utf8");

  console.log(`Generated scorecard (hasRuns=${report.hasRuns}):`);
  console.log(`  JSON: ${jsonPath}`);
  console.log(`  MD:   ${mdPath}`);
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
