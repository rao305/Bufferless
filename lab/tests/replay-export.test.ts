import { mkdtemp, readdir, readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { exportReplays } from "../src/replay-cli.js";
import {
  buildArmTrace,
  readClipTimeline,
  type RawRunFile,
} from "../src/replay/export.js";

const rawDir =
  process.env.BUFFERLESS_BENCHMARK_RAW_DIR ??
  "/workspace/bufferless-data/benchmark-v4/raw/raw";
const mediaDir = process.env.BUFFERLESS_MEDIA_DIR ?? "/workspace/bufferless-media-out";
const runsFile = path.resolve(
  __dirname,
  "../../reports/benchmark-v4/holdout-runs.json",
);
const committedDir = path.resolve(__dirname, "../../player/public/replays");

const haveInputs =
  existsSync(path.join(rawDir, "holdout")) &&
  existsSync(path.join(mediaDir, "big-buck-bunny", "segments.json"));

async function readJson<T>(file: string): Promise<T> {
  return JSON.parse(await readFile(file, "utf8")) as T;
}

describe("replay export", () => {
  it("reads the packaged segment timeline for both tracks", async () => {
    if (!existsSync(path.join(mediaDir, "big-buck-bunny", "segments.json"))) {
      return;
    }
    const timeline = readClipTimeline(
      await readJson(path.join(mediaDir, "big-buck-bunny", "segments.json")),
    );
    expect(timeline.video[0]).toMatchObject({ number: 1, startSeconds: 0 });
    expect(timeline.audio.length).toBeGreaterThan(0);
    expect(() => readClipTimeline({})).toThrow();
  });

  it.skipIf(!haveInputs)(
    "reconstructs the Policy C buffer close to the buffer logged at decisions",
    async () => {
      const timeline = readClipTimeline(
        await readJson(path.join(mediaDir, "big-buck-bunny", "segments.json")),
      );
      for (const script of ["sharp-cliff", "outage", "steady-constrained"]) {
        const run = await readJson<RawRunFile>(
          path.join(rawDir, "holdout", `big-buck-bunny__${script}__seed-207__c.json`),
        );
        const trace = buildArmTrace(run, timeline, "c");
        expect(trace.recordedBufferChecks.count).toBeGreaterThan(10);
        // The reconstruction assumes the media clock advances in real time.
        // On the seed-207 steady-constrained run the logged media clock falls
        // about 0.1 s behind wall time by the end of the run, so the largest
        // difference there is 0.107 s. A missing segment would show up as a
        // difference of about 2 s.
        expect(trace.recordedBufferChecks.maxAbsErrorS!).toBeLessThan(0.15);
      }
    },
  );

  it.skipIf(!haveInputs)(
    "exports deterministic traces that match the committed replay files",
    async () => {
      const outA = await mkdtemp(path.join(tmpdir(), "replays-a-"));
      const outB = await mkdtemp(path.join(tmpdir(), "replays-b-"));
      const options = { rawDir, runsFile, mediaDir };
      const files = await exportReplays({ ...options, outDir: outA });
      await exportReplays({ ...options, outDir: outB });
      expect((await readdir(outA)).sort()).toEqual([...files].sort());
      for (const file of files) {
        const a = await readFile(path.join(outA, file), "utf8");
        const b = await readFile(path.join(outB, file), "utf8");
        expect(a).toBe(b);
        expect(a).toBe(await readFile(path.join(committedDir, file), "utf8"));
      }
    },
  );

  it.skipIf(!haveInputs)(
    "keeps the starting policy version on failed runs",
    async () => {
      const timeline = readClipTimeline(
        await readJson(path.join(mediaDir, "big-buck-bunny", "segments.json")),
      );
      // Every benchmark-v4 holdout run completed, so this check uses the
      // recorded benchmark-v1 recovery failure when those raw logs exist.
      const file = path.join(
        "/workspace/bufferless-data/benchmark-v1/raw/holdout",
        "big-buck-bunny__recovery__seed-201__a.json",
      );
      if (!existsSync(file)) {
        return;
      }
      const run = await readJson<RawRunFile>(file);
      const trace = buildArmTrace(run, timeline, "a");
      expect(trace.status).toBe("playback_failure");
      expect(trace.policyVersion).toBe("stock-dashjs-5.3.0");
      expect(trace.failureMs).toBe(trace.endMs);
    },
  );

  it("closes trailing stalls at firstFrameMs + playedDurationMs + rebufferDurationMs without inverting intervals", () => {
    const timeline = {
      video: Array.from({ length: 30 }, (_, i) => ({
        number: i + 1,
        startSeconds: i * 2,
        durationSeconds: 2,
      })),
      audio: Array.from({ length: 30 }, (_, i) => ({
        number: i + 1,
        startSeconds: i * 2,
        durationSeconds: 2,
      })),
    };
    const syntheticRun: RawRunFile = {
      summary: {
        runKey: "synthetic__volatile-cellular__seed-207__c",
        split: "holdout",
        clip: "big-buck-bunny",
        script: "volatile-cellular",
        scriptVersion: "1.0.0",
        seed: 207,
        arm: "c",
        policyVersion: "policy-c-mlp-v4",
        modelVersion: "mlp-v4",
        wallDurationMs: 60308,
        status: "completed",
        errorMessage: null,
        startupDelayMs: 882,
        playedDurationMs: 50885,
        rebufferCount: 3,
        rebufferDurationMs: 8037,
        timeWeightedBitrateKbps: 900,
        qualitySwitchCount: 2,
      },
      sessionLog: {
        policyVersion: "policy-c-mlp-v4",
        modelVersion: "mlp-v4",
        records: [
          {
            kind: "playback",
            type: "startup",
            phase: "start",
            tMs: 189,
            mediaTimeS: 0,
          },
          { kind: "playback", type: "startup", phase: "end", tMs: 1071, mediaTimeS: 0 },
          {
            kind: "playback",
            type: "rebuffer",
            phase: "start",
            tMs: 12007,
            mediaTimeS: 10.89,
          },
          {
            kind: "playback",
            type: "rebuffer",
            phase: "end",
            tMs: 16061,
            mediaTimeS: 10.94,
          },
          {
            kind: "playback",
            type: "rebuffer",
            phase: "start",
            tMs: 44072,
            mediaTimeS: 38.91,
          },
          {
            kind: "playback",
            type: "rebuffer",
            phase: "end",
            tMs: 45432,
            mediaTimeS: 38.98,
          },
          {
            kind: "playback",
            type: "rebuffer",
            phase: "start",
            tMs: 57370,
            mediaTimeS: 50.87,
          },
        ],
      },
    };
    const trace = buildArmTrace(syntheticRun, timeline, "c");
    expect(trace.endMs).toBe(59993);
    expect(trace.stalls).toEqual([
      { startMs: 12007, endMs: 16061 },
      { startMs: 44072, endMs: 45432 },
      { startMs: 57370, endMs: 59993 },
    ]);
    for (const stall of trace.stalls) {
      expect(stall.endMs).toBeGreaterThanOrEqual(stall.startMs);
    }
  });
});
