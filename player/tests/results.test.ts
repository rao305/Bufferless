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
  parseShadowReport,
  parseScorecard,
  scenarioIdForRun,
  type RunFilter,
} from "../src/results/data.js";
import {
  renderExperimentState,
  renderShadowReport,
  renderUnrunState,
} from "../src/results/view.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const reportsDir = path.resolve(here, "..", "..", "reports", "benchmark-v5");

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
  it("declares controlled replay and shadow completed and the A/B pilot unrun", () => {
    const controlled = findExperiment(manifest, "controlledReplay");
    expect(controlled.status).toBe("completed");
    expect(controlled.benchmarkId).toBe("benchmark-v5");
    expect(controlled.artifacts).toEqual({
      scorecard: "scorecard.json",
      holdoutRuns: "holdout-runs.json",
      devRuns: "dev-runs.json",
      gates: "gates.json",
    });
    expect(findExperiment(manifest, "shadowTesting").status).toBe("completed");
    expect(findExperiment(manifest, "shadowTesting").artifacts).toEqual({
      summary: "shadow-summary.json",
    });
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
    expect(h.traceCount).toBe(32);
    expect(h.runCount).toBe(128);
    expect(h.seeds).toEqual([209, 210]);
    expect(h.modelVersion).toBe("mlp-v5");
    expect(h.weightsSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(scorecard.splits.dev.traceCount).toBe(16);
    expect(scorecard.splits.dev.runCount).toBe(64);
    expect(scorecard.gateChecks.holdout.overallPassed).toBe(true);
    expect(scorecard.gateChecks.holdout.gates).toHaveLength(5);
  });

  it("exposes per-arm and paired comparison values for both subsets", () => {
    const all = scorecard.splits.holdout.subsets.all;
    expect(all.arms.c.completedCount).toBe(32);
    expect(all.arms.c.failedCount).toBe(0);
    expect(all.comparisons.aVsC.nTraces).toBe(32);
    expect(all.comparisons.aVsC.stallReductionFraction.estimate).toBeGreaterThan(0);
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
    expect(holdout.runs).toHaveLength(128);
    expect(dev.runs).toHaveLength(64);
    expect(holdout.gitCommit).toBe(scorecard.splits.holdout.gitCommit);
  });

  it("filters to failures, of which benchmark-v5 holdout has none", () => {
    const failures = filterRuns(holdout.runs, { ...noFilter, status: "failures" });
    expect(failures).toHaveLength(0);
    expect(holdout.runs.some(isFailedRun)).toBe(false);
  });

  it("combines status, arm, script, and clip filters", () => {
    expect(filterRuns(holdout.runs, { ...noFilter, status: "completed" })).toHaveLength(
      128,
    );
    expect(filterRuns(holdout.runs, { ...noFilter, arm: "c" })).toHaveLength(32);
    expect(
      filterRuns(holdout.runs, {
        status: "completed",
        arm: "c",
        script: "recovery",
        clip: "sintel",
      }).map((run) => run.runKey),
    ).toEqual(["sintel__recovery__seed-209__c", "sintel__recovery__seed-210__c"]);
    expect(filterRuns(dev.runs, { ...noFilter, status: "failures" }).length).toBe(
      dev.runs.filter((run) => run.status !== "completed").length,
    );
  });

  it("links runs to Compare only when the scenario has a recorded replay", () => {
    const recovery = holdout.runs.find(
      (run) => run.runKey === "big-buck-bunny__recovery__seed-209__a",
    )!;
    expect(scenarioIdForRun(recovery)).toBe("big-buck-bunny__recovery__seed-209");
    expect(compareLinkForRun(recovery, recorded)).toBe(
      "/compare.html?scenario=big-buck-bunny__recovery__seed-209",
    );
    const unrecorded = holdout.runs.find(
      (run) => run.runKey === "sintel__recovery__seed-209__a",
    )!;
    expect(compareLinkForRun(unrecorded, recorded)).toBeNull();
    const devRun = dev.runs[0]!;
    expect(compareLinkForRun(devRun, recorded)).toBeNull();
    expect(recorded.has("big-buck-bunny__oscillating-bandwidth__seed-209")).toBe(false);
  });
});

describe("unrun experiment rendering", () => {
  it("renders an explicit Not run yet state for the A/B pilot", () => {
    const ab = renderExperimentState(
      findExperiment(manifest, "liveAbPilot"),
      () => "<p>should not render</p>",
    );
    expect(ab).toContain('data-testid="ab-unrun"');
    expect(ab).toContain("Not run yet");
    expect(ab).not.toContain("should not render");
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

describe("real-network shadow report", () => {
  const shadowDir = path.resolve(here, "..", "..", "reports", "shadow-v1");
  const report = parseShadowReport(
    JSON.parse(readFileSync(path.join(shadowDir, "shadow-summary.json"), "utf8")),
  );

  it("reads the committed shadow-v1 sessions and combined metrics", () => {
    expect(report.id).toBe("shadow-v1");
    expect(report.modelVersion).toBe("mlp-v5");
    expect(report.sessions.map((s) => s.clip)).toEqual(["big-buck-bunny", "sintel"]);
    expect(report.sessions.reduce((n, s) => n + s.metrics.matchedChunks, 0)).toBe(
      report.combined.matchedChunks,
    );
    for (const session of report.sessions) {
      expect(session.policy).toBe("a");
      expect(session.customQualityRule).toBeNull();
    }
  });

  it("renders the shadow metrics and keeps the honesty disclaimer", () => {
    const html = renderShadowReport(report);
    expect(html).toContain('data-testid="shadow-results"');
    expect(html).toContain('data-testid="shadow-combined"');
    expect(html).toContain(String(report.combined.matchedChunks));
    expect(html).toContain("Stock dash.js (Policy A) stayed in charge");
    expect(html).toContain("it cannot prove stall reduction");
    expect(html).not.toContain("Not run yet");
  });

  it("rejects a shadow report without sessions", () => {
    expect(() =>
      parseShadowReport({
        id: "x",
        executedAtIso: "2026-12-19T00:00:00Z",
        modelVersion: "mlp-v5",
        disclaimer: "d",
        environment: { network: "n", client: "c" },
        sessions: [],
        combined: {},
      }),
    ).toThrow(/no sessions/);
  });
});
