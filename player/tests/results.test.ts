import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import {
  compareLinkForRun,
  filterRuns,
  findExperiment,
  isFailedRun,
  parseExperimentsManifest,
  parseRecordedScenarioIds,
  parseRunFile,
  parseScorecard,
  scenarioIdForRun,
  type RunFilter,
} from "../src/results/data.js";
import { renderExperimentState, renderUnrunState } from "../src/results/view.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const reportsDir = path.resolve(here, "..", "..", "reports", "benchmark-v1");

function readJson(file: string): unknown {
  return JSON.parse(readFileSync(path.join(reportsDir, file), "utf8"));
}

const manifest = parseExperimentsManifest(readJson("experiments.json"));
const scorecard = parseScorecard(readJson("scorecard.json"));
const holdout = parseRunFile(readJson("holdout-runs.json"));
const dev = parseRunFile(readJson("dev-runs.json"));
const recorded = parseRecordedScenarioIds(
  JSON.parse(
    readFileSync(path.resolve(here, "..", "public", "replays", "index.json"), "utf8"),
  ),
);

const noFilter: RunFilter = { status: "all", arm: "all", script: "all", clip: "all" };

describe("experiments manifest", () => {
  it("declares controlled replay completed and shadow and A/B unrun", () => {
    const controlled = findExperiment(manifest, "controlledReplay");
    expect(controlled.status).toBe("completed");
    expect(controlled.benchmarkId).toBe("benchmark-v1");
    expect(controlled.artifacts).toEqual({
      scorecard: "scorecard.json",
      holdoutRuns: "holdout-runs.json",
      devRuns: "dev-runs.json",
      gates: "gates.json",
    });
    expect(findExperiment(manifest, "shadowTesting").status).toBe("unrun");
    expect(findExperiment(manifest, "liveAbPilot").status).toBe("unrun");
  });

  it("rejects an unrun experiment that lists artifacts", () => {
    expect(() =>
      parseExperimentsManifest({
        schemaVersion: 1,
        experiments: [
          { id: "controlledReplay", title: "c", status: "completed", artifacts: {} },
          {
            id: "shadowTesting",
            title: "s",
            status: "unrun",
            artifacts: { scorecard: "scorecard.json" },
          },
          { id: "liveAbPilot", title: "a", status: "unrun", artifacts: {} },
        ],
      }),
    ).toThrow(/unrun/);
  });

  it("rejects a manifest that omits an evidence tier", () => {
    expect(() =>
      parseExperimentsManifest({
        schemaVersion: 1,
        experiments: [
          { id: "controlledReplay", title: "c", status: "completed", artifacts: {} },
        ],
      }),
    ).toThrow(/missing/);
  });
});

describe("scorecard parsing", () => {
  it("reads provenance, sample sizes, and the holdout verdict", () => {
    expect(scorecard.evidenceType).toBe("controlled_network_replay");
    const h = scorecard.splits.holdout;
    expect(h.traceCount).toBe(24);
    expect(h.runCount).toBe(96);
    expect(h.seeds).toEqual([201, 202]);
    expect(h.modelVersion).toBe("mlp-v1");
    expect(h.weightsSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(scorecard.splits.dev.traceCount).toBe(12);
    expect(scorecard.splits.dev.runCount).toBe(48);
    expect(scorecard.gateChecks.holdout.overallPassed).toBe(false);
    expect(scorecard.gateChecks.holdout.gates).toHaveLength(5);
  });

  it("exposes per-arm and paired comparison values for both subsets", () => {
    const all = scorecard.splits.holdout.subsets.all;
    expect(all.arms.c.completedCount).toBe(20);
    expect(all.arms.c.failedCount).toBe(4);
    expect(all.comparisons.aVsC.nTraces).toBe(24);
    expect(all.comparisons.aVsC.stallReductionFraction.estimate).toBeNull();
    const unstable = scorecard.splits.holdout.subsets.unstable;
    expect(unstable.scripts).toContain("recovery");
    expect(unstable.scripts).not.toContain("steady-fast");
    expect(all.arms.c.model.p50MedAeMs).not.toBeNull();
  });

  it("rejects a malformed scorecard", () => {
    expect(() => parseScorecard({ holdout: {} })).toThrow(/Invalid results artifact/);
  });
});

describe("run files and filtering", () => {
  it("parses every run in both splits", () => {
    expect(holdout.split).toBe("holdout");
    expect(holdout.runs).toHaveLength(96);
    expect(dev.runs).toHaveLength(48);
    expect(holdout.gitCommit).toBe(scorecard.splits.holdout.gitCommit);
  });

  it("filters to failures, which are all recovery-script format errors", () => {
    const failures = filterRuns(holdout.runs, { ...noFilter, status: "failures" });
    expect(failures).toHaveLength(16);
    expect(failures.every(isFailedRun)).toBe(true);
    expect(failures.every((run) => run.script === "recovery")).toBe(true);
    expect(
      failures.every((run) => run.errorMessage === "MEDIA_ELEMENT_ERROR: Format error"),
    ).toBe(true);
  });

  it("combines status, arm, script, and clip filters", () => {
    expect(filterRuns(holdout.runs, { ...noFilter, status: "completed" })).toHaveLength(
      80,
    );
    expect(filterRuns(holdout.runs, { ...noFilter, arm: "c" })).toHaveLength(24);
    expect(
      filterRuns(holdout.runs, {
        status: "failures",
        arm: "c",
        script: "recovery",
        clip: "sintel",
      }).map((run) => run.runKey),
    ).toEqual(["sintel__recovery__seed-201__c", "sintel__recovery__seed-202__c"]);
    expect(filterRuns(dev.runs, { ...noFilter, status: "failures" }).length).toBe(
      dev.runs.filter((run) => run.status !== "completed").length,
    );
  });

  it("links runs to Compare only when the scenario has a recorded replay", () => {
    const recovery = holdout.runs.find(
      (run) => run.runKey === "big-buck-bunny__recovery__seed-201__a",
    )!;
    expect(scenarioIdForRun(recovery)).toBe("big-buck-bunny__recovery__seed-201");
    expect(compareLinkForRun(recovery, recorded)).toBe(
      "/compare.html?scenario=big-buck-bunny__recovery__seed-201",
    );
    const unrecorded = holdout.runs.find(
      (run) => run.runKey === "sintel__recovery__seed-201__a",
    )!;
    expect(compareLinkForRun(unrecorded, recorded)).toBeNull();
    const devRun = dev.runs[0]!;
    expect(compareLinkForRun(devRun, recorded)).toBeNull();
    expect(recorded.has("big-buck-bunny__oscillating-bandwidth__seed-201")).toBe(false);
  });
});

describe("unrun experiment rendering", () => {
  it("renders an explicit Not run yet state for shadow testing and the A/B pilot", () => {
    const shadow = renderExperimentState(
      findExperiment(manifest, "shadowTesting"),
      () => "<p>should not render</p>",
    );
    const ab = renderExperimentState(
      findExperiment(manifest, "liveAbPilot"),
      () => "<p>should not render</p>",
    );
    expect(shadow).toContain('data-testid="shadow-unrun"');
    expect(ab).toContain('data-testid="ab-unrun"');
    expect(shadow).toContain("Not run yet");
    expect(ab).toContain("Not run yet");
    expect(shadow).not.toContain("should not render");
  });

  it("ships no placeholder numbers in unrun states", () => {
    for (const id of ["controlledReplay", "shadowTesting", "liveAbPilot"] as const) {
      const html = renderUnrunState(id);
      const text = html.replace(/<[^>]*>/g, "").replace(/data-testid="[^"]*"/g, "");
      expect(text).not.toMatch(/\d/);
      expect(html).not.toMatch(/<table|<td|%/);
    }
  });

  it("does not invent results when a completed experiment has no artifacts", () => {
    const html = renderExperimentState(
      findExperiment(manifest, "controlledReplay"),
      () => null,
    );
    expect(html).toContain("could not be loaded");
    expect(html.replace(/<[^>]*>/g, "")).not.toMatch(/\d/);
  });
});
