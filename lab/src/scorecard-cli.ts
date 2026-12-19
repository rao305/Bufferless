import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

import {
  generateScorecard,
  renderScorecardMarkdown,
} from "./benchmark/metrics.js";
import type {
  BenchmarkGatesFile,
  BenchmarkRunsFile,
} from "./benchmark/types.js";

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

  const report = generateScorecard({ devRuns, holdoutRuns, gatesFile });
  const markdown = renderScorecardMarkdown(report);

  const jsonPath = path.join(dir, "scorecard.json");
  const mdPath = path.join(dir, "scorecard.md");
  await writeFile(jsonPath, JSON.stringify(report, null, 2) + "\n", "utf8");
  await writeFile(mdPath, markdown, "utf8");

  console.log(`Generated scorecard (hasRuns=${report.hasRuns}):`);
  console.log(`  JSON: ${jsonPath}`);
  console.log(`  MD:   ${mdPath}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
