import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import {
  bufferChartData,
  downloadChartData,
  qualityChartData,
} from "../src/replay/charts.js";
import {
  armStateAt,
  bufferAt,
  clampClock,
  frozenIntervals,
  mediaTimeAt,
  parseReplayIndex,
  parseReplayTrace,
  ReplayFormatError,
  selectScenario,
  type ReplayArmTrace,
  type ReplayTrace,
} from "../src/replay/trace.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const replaysDir = path.resolve(here, "..", "public", "replays");

function loadTrace(id: string): ReplayTrace {
  return parseReplayTrace(
    JSON.parse(readFileSync(path.join(replaysDir, id + ".json"), "utf8")),
  );
}

function loadIndex() {
  return parseReplayIndex(
    JSON.parse(readFileSync(path.join(replaysDir, "index.json"), "utf8")),
  );
}

function arm(overrides: Partial<ReplayArmTrace> = {}): ReplayArmTrace {
  return {
    arm: "a",
    runKey: "test__a",
    policyVersion: "stock-dashjs-5.3.0",
    modelVersion: null,
    status: "completed",
    errorMessage: null,
    startupStartMs: 200,
    firstFrameMs: 1200,
    startupDelayMs: 1000,
    firstFrameMediaTimeS: 0,
    endMs: 20000,
    failureMs: null,
    fallbackToProgressiveMs: null,
    stalls: [],
    summary: {
      startupDelayMs: 1000,
      rebufferCount: 0,
      rebufferDurationMs: 0,
      totalStallMs: 0,
      timeWeightedBitrateKbps: 1000,
      qualitySwitchCount: 0,
      playedDurationMs: 18800,
    },
    buffer: [
      [0, 0],
      [1000, 2],
      [2000, 4],
    ],
    quality: [
      [1300, 360, 783],
      [5000, 720, 2728],
    ],
    downloads: [],
    ...overrides,
  };
}

describe("replay artifacts", () => {
  it("parses the published index with recorded and unrun scenarios", () => {
    const index = loadIndex();
    expect(index.evidenceType).toBe("controlled_network_replay");
    expect(index.split).toBe("holdout");
    const recorded = index.scenarios.filter((s) => s.recorded);
    expect(recorded.length).toBeGreaterThanOrEqual(6);
    expect(recorded.some((s) => s.clip === "sintel")).toBe(true);
    expect(index.benchmarkId).toBe("benchmark-v4");
    expect(recorded.some((s) => s.script === "sharp-cliff")).toBe(true);
    expect(index.scenarios.some((s) => !s.recorded && s.file === null)).toBe(true);
  });

  it("parses every recorded trace with real metadata and series", () => {
    const index = loadIndex();
    for (const entry of index.scenarios.filter((s) => s.recorded)) {
      const trace = loadTrace(entry.id);
      expect(trace.scenarioId).toBe(entry.id);
      expect(trace.evidenceType).toBe("controlled_network_replay");
      expect(trace.split).toBe("holdout");
      expect(trace.gitCommit).toMatch(/^[0-9a-f]{40}$/);
      expect(trace.arms.stock.policyVersion).toBe("stock-dashjs-5.3.0");
      expect(trace.benchmarkId).toBe("benchmark-v4");
      expect(trace.arms.bufferless.policyVersion).toBe("policy-c-mlp-v4");
      expect(trace.arms.bufferless.modelVersion).toBe("mlp-v4");
      for (const key of ["stock", "bufferless"] as const) {
        const a = trace.arms[key];
        expect(a.buffer.length).toBeGreaterThan(10);
        expect(a.quality.length).toBeGreaterThan(0);
        expect(a.downloads.length).toBeGreaterThan(0);
        for (let i = 1; i < a.buffer.length; i += 1) {
          expect(a.buffer[i]![0]).toBeGreaterThanOrEqual(a.buffer[i - 1]![0]);
        }
      }
      expect(
        trace.arms.bufferless.downloads.some(
          (d) => d.p50Ms !== null && d.p90Ms !== null,
        ),
      ).toBe(true);
      expect(trace.arms.stock.downloads.every((d) => d.p90Ms === null)).toBe(true);
    }
  });

  it("records stalls on the stall-inducing v4 scenarios", () => {
    for (const id of [
      "big-buck-bunny__sharp-cliff__seed-207",
      "big-buck-bunny__bursty-mobile__seed-207",
      "big-buck-bunny__deep-congestion__seed-207",
    ]) {
      const trace = loadTrace(id);
      expect(trace.arms.stock.status).toBe("completed");
      expect(trace.arms.bufferless.status).toBe("completed");
      expect(trace.arms.stock.stalls.length).toBeGreaterThan(0);
    }
    // On the seed-207 deep-congestion run Policy C still stalls; on sharp
    // cliff and bursty mobile it does not stall at all.
    expect(
      loadTrace("big-buck-bunny__deep-congestion__seed-207").arms.bufferless.stalls
        .length,
    ).toBeGreaterThan(0);
    for (const id of [
      "big-buck-bunny__sharp-cliff__seed-207",
      "big-buck-bunny__bursty-mobile__seed-207",
    ]) {
      expect(loadTrace(id).arms.bufferless.stalls).toHaveLength(0);
    }
  });

  it("exports stall intervals that never end before they start", () => {
    const index = loadIndex();
    for (const entry of index.scenarios.filter((s) => s.recorded)) {
      const trace = loadTrace(entry.id);
      for (const key of ["stock", "bufferless"] as const) {
        for (const stall of trace.arms[key].stalls) {
          expect(stall.endMs).toBeGreaterThanOrEqual(stall.startMs);
        }
      }
    }
  });

  it("rejects malformed traces", () => {
    expect(() => parseReplayTrace(null)).toThrow(ReplayFormatError);
    expect(() => parseReplayTrace({ schemaVersion: 2 })).toThrow(ReplayFormatError);
    const good = JSON.parse(
      readFileSync(
        path.join(replaysDir, "big-buck-bunny__outage__seed-207.json"),
        "utf8",
      ),
    ) as Record<string, unknown>;
    expect(() => parseReplayTrace({ ...good, evidenceType: "live_ab" })).toThrow(
      ReplayFormatError,
    );
    const arms = good["arms"] as Record<string, Record<string, unknown>>;
    expect(() =>
      parseReplayTrace({
        ...good,
        arms: { ...arms, stock: { ...arms["stock"], buffer: [[0, "x"]] } },
      }),
    ).toThrow(ReplayFormatError);
  });
});

describe("scenario selection", () => {
  it("defaults to the first recorded scenario", () => {
    const index = loadIndex();
    const selection = selectScenario(index, null);
    expect(selection.kind).toBe("recorded");
  });

  it("reports listed and unknown scenarios without recorded runs as unrun", () => {
    const index = loadIndex();
    const unrun = index.scenarios.find((s) => !s.recorded)!;
    expect(selectScenario(index, unrun.id)).toMatchObject({
      kind: "unrun",
      entry: { id: unrun.id },
    });
    expect(selectScenario(index, "no-such-scenario")).toMatchObject({
      kind: "unrun",
      entry: null,
      requestedId: "no-such-scenario",
    });
  });

  it("reports unrun when the index has no recorded scenarios", () => {
    const index = loadIndex();
    index.scenarios = index.scenarios.map((s) => ({
      ...s,
      recorded: false,
      file: null,
    }));
    expect(selectScenario(index, null).kind).toBe("unrun");
  });
});

describe("timeline synchronization", () => {
  it("clamps the shared clock to the replay duration", () => {
    expect(clampClock(-5, 1000)).toBe(0);
    expect(clampClock(1500, 1000)).toBe(1000);
    expect(clampClock(Number.NaN, 1000)).toBe(0);
    expect(clampClock(400, 1000)).toBe(400);
  });

  it("holds media time at zero through startup, then advances in real time", () => {
    const a = arm();
    expect(mediaTimeAt(a, 0)).toBe(0);
    expect(mediaTimeAt(a, 1199)).toBe(0);
    expect(mediaTimeAt(a, 1200)).toBe(0);
    expect(mediaTimeAt(a, 6200)).toBeCloseTo(5, 6);
    expect(mediaTimeAt(a, 30000)).toBeCloseTo(18.8, 6);
  });

  it("freezes media time during stalls and after a failure", () => {
    const stalled = arm({ stalls: [{ startMs: 3000, endMs: 5000 }] });
    expect(mediaTimeAt(stalled, 3000)).toBeCloseTo(1.8, 6);
    expect(mediaTimeAt(stalled, 4000)).toBeCloseTo(1.8, 6);
    expect(mediaTimeAt(stalled, 5000)).toBeCloseTo(1.8, 6);
    expect(mediaTimeAt(stalled, 6000)).toBeCloseTo(2.8, 6);
    expect(armStateAt(stalled, 4000).phase).toBe("stalled");

    const failed = arm({
      status: "playback_failure",
      failureMs: 10000,
      endMs: 10000,
    });
    expect(mediaTimeAt(failed, 12000)).toBeCloseTo(8.8, 6);
    expect(armStateAt(failed, 9999).phase).toBe("playing");
    expect(armStateAt(failed, 10000).phase).toBe("failed");
  });

  it("reports startup, playing, and ended phases with the rendered quality", () => {
    const a = arm();
    expect(armStateAt(a, 100).phase).toBe("loading");
    expect(armStateAt(a, 500).phase).toBe("startup");
    expect(armStateAt(a, 500).quality).toBeNull();
    expect(armStateAt(a, 2000)).toMatchObject({
      phase: "playing",
      quality: { height: 360, kbps: 783 },
    });
    expect(armStateAt(a, 6000).quality).toEqual({ height: 720, kbps: 2728 });
    expect(armStateAt(a, 20000).phase).toBe("ended");
  });

  it("interpolates the buffer series and returns null outside the recording", () => {
    const a = arm();
    expect(bufferAt(a, 1500)).toBeCloseTo(3, 6);
    expect(bufferAt(a, 20000)).toBe(4);
    expect(bufferAt(a, 20001)).toBeNull();
  });

  it("keeps both recorded arms on the same clock with their own startup", () => {
    const trace = loadTrace("big-buck-bunny__bursty-mobile__seed-207");
    const stock = trace.arms.stock;
    const bufferless = trace.arms.bufferless;
    expect(stock.firstFrameMs!).toBeLessThan(bufferless.firstFrameMs!);
    const t = (stock.firstFrameMs! + bufferless.firstFrameMs!) / 2;
    expect(armStateAt(stock, t).phase).toBe("playing");
    expect(armStateAt(bufferless, t).phase).toBe("startup");
    expect(armStateAt(bufferless, t).mediaTimeS).toBe(0);
  });

  it("shows a recorded failure on a pane and holds its media time", () => {
    const a = arm({ status: "playback_failure", failureMs: 12000, endMs: 12000 });
    expect(armStateAt(a, 12000).phase).toBe("failed");
    expect(mediaTimeAt(a, 15000)).toBeCloseTo(mediaTimeAt(a, a.failureMs!), 6);
  });
});

describe("chart data", () => {
  const trace = loadTrace("big-buck-bunny__sharp-cliff__seed-207");

  it("builds buffer series for both arms and shades startup", () => {
    const data = bufferChartData(trace);
    expect(data.series.map((s) => s.id)).toEqual(["stock", "bufferless"]);
    expect(data.series[0]!.points).toEqual(trace.arms.stock.buffer);
    expect(data.yMax).toBeGreaterThanOrEqual(
      Math.max(...trace.arms.stock.buffer.map((p) => p[1])),
    );
    expect(data.bands.filter((b) => b.arm === "stock")).toHaveLength(
      frozenIntervals(trace.arms.stock).length,
    );
    expect(data.bands[0]).toMatchObject({ startMs: 0 });
  });

  it("builds step series of rendered quality held to the end of each run", () => {
    const data = qualityChartData(trace);
    for (const [i, key] of (["stock", "bufferless"] as const).entries()) {
      const series = data.series[i]!;
      expect(series.step).toBe(true);
      const lastQuality = trace.arms[key].quality.at(-1)!;
      expect(series.points.at(-1)).toEqual([trace.arms[key].endMs, lastQuality[2]]);
    }
    expect(data.ticks.map((t) => t.label)).toContain("720p");
  });

  it("builds prediction lines for Bufferless and observed markers for both arms", () => {
    const data = downloadChartData(trace);
    const p90 = data.lines.find((l) => l.id === "p90")!;
    const p50 = data.lines.find((l) => l.id === "p50")!;
    expect(p90.points.length).toBeGreaterThan(10);
    expect(p50.points.length).toBe(p90.points.length);
    const stockObserved = data.markers.find((m) => m.id === "stock-observed")!;
    expect(stockObserved.points.length).toBe(
      trace.arms.stock.downloads.filter((d) => d.observedMs !== null).length,
    );
    const incomplete = data.markers.find((m) => m.id === "incomplete")!;
    expect(incomplete.points.length).toBe(
      [...trace.arms.stock.downloads, ...trace.arms.bufferless.downloads].filter(
        (d) => d.observedMs === null && d.endMs !== null,
      ).length,
    );
  });
});
