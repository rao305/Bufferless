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
  "/workspace/bufferless-data/benchmark-v2/raw/raw";
const mediaDir = process.env.BUFFERLESS_MEDIA_DIR ?? "/workspace/bufferless-media-out";
const runsFile = path.resolve(
  __dirname,
  "../../reports/benchmark-v2/holdout-runs.json",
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
          path.join(rawDir, "holdout", `big-buck-bunny__${script}__seed-203__c.json`),
        );
        const trace = buildArmTrace(run, timeline, "c");
        expect(trace.recordedBufferChecks.count).toBeGreaterThan(10);
        expect(trace.recordedBufferChecks.maxAbsErrorS!).toBeLessThan(0.1);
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
      // Every benchmark-v2 holdout run completed, so this check uses the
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
});
