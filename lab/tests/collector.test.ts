import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { beforeAll, describe, expect, it } from "vitest";

import { type DownloadRow, decisionFeatures } from "../src/collector.js";
import { collectDataset } from "../src/dataset.js";
import { loadClipIndex } from "../src/media-index.js";

const TIERS = ["360p", "480p", "720p"] as const;
const HEIGHTS: Record<string, number> = { "360p": 360, "480p": 480, "720p": 720 };
const KBPS: Record<string, number> = { "360p": 800, "480p": 1400, "720p": 2800 };
const SEGMENTS = 12;

let tmp: string;
let mediaDir: string;
let scriptsDir: string;

function segmentBytes(tier: string, n: number): number {
  if (tier === "audio") {
    return 1500 + (n % 3) * 100;
  }
  const base = { "360p": 6000, "480p": 10000, "720p": 20000 }[tier] ?? 6000;
  return base + ((n * 7919) % 2000);
}

async function writeClip(
  clipId: string,
  audioSegments = SEGMENTS,
  bytesScale = 1,
): Promise<void> {
  const dir = path.join(mediaDir, clipId);
  await mkdir(dir, { recursive: true });
  const representations = [];
  for (const tier of [...TIERS, "audio"]) {
    const segments = [];
    const count = tier === "audio" ? audioSegments : SEGMENTS;
    for (let n = 1; n <= count; n++) {
      const name = `chunk-${tier}-${String(n).padStart(5, "0")}.m4s`;
      const bytes = Math.round(segmentBytes(tier, n) * bytesScale);
      await writeFile(path.join(dir, name), Buffer.alloc(bytes, n));
      segments.push({
        number: n,
        path: name,
        bytes,
        start_seconds: (n - 1) * 2,
        duration_seconds: 2,
      });
    }
    representations.push(
      tier === "audio"
        ? {
            id: "audio",
            content_type: "audio",
            target_bitrate_kbps: 128,
            segments,
          }
        : {
            id: tier,
            content_type: "video",
            height: HEIGHTS[tier],
            target_bitrate_kbps: KBPS[tier],
            segments,
          },
    );
  }
  await writeFile(
    path.join(dir, "segments.json"),
    JSON.stringify({ schema_version: 1, representations }),
  );
}

function script(name: string, kbps: number, outages: unknown[] = []) {
  return {
    schema_version: 1,
    name,
    version: "1.0.0",
    description: "Test script.",
    default_seed: 1,
    latency_ms: 10,
    jitter: { amplitude: 0, step_ms: 500 },
    segments: [{ duration_ms: 60000, from_kbps: kbps, to_kbps: kbps }],
    outages,
  };
}

beforeAll(async () => {
  tmp = await mkdtemp(path.join(os.tmpdir(), "bufferless-collect-"));
  mediaDir = path.join(tmp, "media");
  scriptsDir = path.join(tmp, "scripts");
  await mkdir(mediaDir);
  await mkdir(scriptsDir);
  await writeClip("clip-a");
  await writeClip("clip-b");
  // Small segments and one audio segment fewer than video, so a short
  // session wraps around to the start of the clip.
  await writeClip("clip-short", SEGMENTS - 1, 0.2);
  await writeFile(
    path.join(scriptsDir, "test-fast.json"),
    JSON.stringify(script("test-fast", 4000)),
  );
  await writeFile(
    path.join(scriptsDir, "test-drop.json"),
    JSON.stringify(
      script("test-drop", 4000, [{ start_ms: 1500, duration_ms: 1500, mode: "drop" }]),
    ),
  );
});

interface Manifest {
  schema_version: number;
  dataset_version: string;
  clips: { clip_id: string; segments_json_sha256: string }[];
  scripts: { name: string; version: string; seeds: number[] }[];
  session_count: number;
  row_count: number;
  completed_count: number;
  non_completed_count: number;
  label_handling_policy: string;
  split_key: string;
}

async function readDataset(
  dir: string,
): Promise<{ manifest: Manifest; rows: DownloadRow[] }> {
  const manifest = JSON.parse(
    await readFile(path.join(dir, "manifest.json"), "utf8"),
  ) as Manifest;
  const rows = (await readFile(path.join(dir, "downloads.jsonl"), "utf8"))
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => JSON.parse(line) as DownloadRow);
  return { manifest, rows };
}

async function collect(
  name: string,
  overrides: Partial<Parameters<typeof collectDataset>[0]> = {},
) {
  const outDir = path.join(tmp, name);
  await collectDataset({
    mediaDir,
    outDir,
    datasetVersion: "test-v1",
    clips: ["clip-a"],
    scripts: ["test-fast"],
    tiers: [...TIERS],
    seeds: [1, 2],
    sessionDurationMs: 3000,
    concurrency: 2,
    requestTimeoutMs: 10000,
    retryDelayMs: 200,
    scriptsDir,
    ...overrides,
  });
  return readDataset(outDir);
}

describe("media index", () => {
  it("loads clip representations and hashes segments.json", async () => {
    const clip = await loadClipIndex(mediaDir, "clip-a");
    expect([...clip.video.keys()]).toEqual([...TIERS]);
    expect(clip.audio.contentType).toBe("audio");
    const text = await readFile(path.join(mediaDir, "clip-a", "segments.json"));
    expect(clip.segmentsSha256).toBe(createHash("sha256").update(text).digest("hex"));
  });

  it("rejects a segment whose file size differs from the index", async () => {
    const dir = path.join(tmp, "bad-media", "clip-a");
    await mkdir(dir, { recursive: true });
    const source = path.join(mediaDir, "clip-a");
    await writeFile(
      path.join(dir, "segments.json"),
      await readFile(path.join(source, "segments.json")),
    );
    for (const tier of [...TIERS, "audio"]) {
      for (let n = 1; n <= SEGMENTS; n++) {
        const name = `chunk-${tier}-${String(n).padStart(5, "0")}.m4s`;
        await writeFile(path.join(dir, name), await readFile(path.join(source, name)));
      }
    }
    await writeFile(path.join(dir, "chunk-360p-00001.m4s"), Buffer.alloc(3));
    await expect(loadClipIndex(path.join(tmp, "bad-media"), "clip-a")).rejects.toThrow(
      /wrong size/,
    );
  });
});

describe("collection", () => {
  it("sweeps each tier separately and writes a versioned manifest", async () => {
    const { manifest, rows } = await collect("tiers", { clips: ["clip-a", "clip-b"] });

    expect(manifest.schema_version).toBe(1);
    expect(manifest.dataset_version).toBe("test-v1");
    expect(manifest.split_key).toBe("trace_key");
    expect(manifest.label_handling_policy).toMatch(/never/);
    expect(manifest.clips.map((clip) => clip.clip_id)).toEqual(["clip-a", "clip-b"]);
    expect(manifest.scripts).toEqual([
      { name: "test-fast", version: "1.0.0", seeds: [1, 2] },
    ]);

    // 2 clips x 3 tiers x 1 script x 2 seeds.
    const sessions = new Set(rows.map((row) => row.session_id));
    expect(sessions.size).toBe(12);
    expect(manifest.session_count).toBe(12);
    expect(manifest.row_count).toBe(rows.length);
    expect(manifest.completed_count + manifest.non_completed_count).toBe(rows.length);

    for (const session of sessions) {
      const sessionRows = rows.filter((row) => row.session_id === session);
      const tier = sessionRows[0]!.sweep_tier;
      expect(sessionRows.every((row) => row.sweep_tier === tier)).toBe(true);
      for (const row of sessionRows) {
        if (row.media_type === "video") {
          expect(row.representation_id).toBe(tier);
          expect(row.tier_height).toBe(HEIGHTS[tier]);
        } else {
          expect(row.representation_id).toBe("audio");
        }
      }
      // Video and audio are both requested for each window.
      expect(sessionRows.some((row) => row.media_type === "audio")).toBe(true);
      expect(sessionRows.map((row) => row.seq)).toEqual(
        sessionRows.map((_, i) => i + 1),
      );
    }
    for (const tier of TIERS) {
      expect(rows.some((row) => row.sweep_tier === tier)).toBe(true);
    }

    // Rows are ordered by session_id, then seq.
    for (let i = 1; i < rows.length; i++) {
      const a = rows[i - 1]!;
      const b = rows[i]!;
      expect(
        a.session_id < b.session_id || (a.session_id === b.session_id && a.seq < b.seq),
      ).toBe(true);
    }

    for (const row of rows) {
      expect(row.trace_key).toBe(
        `${row.script_name}:${row.script_version}:seed-${row.seed}`,
      );
      expect(row.requested_bytes).toBe(
        segmentBytes(row.representation_id, row.segment_index),
      );
      if (row.status === "completed") {
        expect(row.received_bytes).toBe(row.requested_bytes);
        expect(row.duration_ms).toBe(row.elapsed_ms);
      } else {
        expect(row.duration_ms).toBeNull();
      }
    }
  });

  it("keeps audio paired with video after wrapping to the start of the clip", async () => {
    const { rows } = await collect("wrap", {
      clips: ["clip-short"],
      tiers: ["360p"],
      seeds: [1],
      sessionDurationMs: 6000,
    });
    const windows = new Map<number, DownloadRow[]>();
    for (const row of rows) {
      windows.set(row.window, [...(windows.get(row.window) ?? []), row]);
    }
    expect(Math.max(...windows.keys())).toBeGreaterThan(SEGMENTS);
    for (const windowRows of windows.values()) {
      const video = windowRows.find((row) => row.media_type === "video");
      const audio = windowRows.find((row) => row.media_type === "audio");
      expect(video).toBeDefined();
      expect(audio).toBeDefined();
      expect(audio!.segment_index).toBe(video!.segment_index);
    }
    expect(rows.some((row) => row.window > 1 && row.segment_index === 1)).toBe(true);
  });

  it("computes history features only from downloads completed before the request", async () => {
    const { rows } = await collect("features");
    const sessions = new Set(rows.map((row) => row.session_id));
    let checked = 0;
    for (const session of sessions) {
      const sessionRows = rows.filter((row) => row.session_id === session);
      for (const row of sessionRows) {
        const start = row.run_elapsed_ms_at_start;
        const prior = sessionRows
          .filter((other) => other !== row && other.request_end_ms <= start + 0.002)
          .filter(
            (other) => other.media_type === "video" && other.status === "completed",
          )
          .sort((a, b) => a.request_end_ms - b.request_end_ms);
        expect(row.history_count).toBe(prior.length);
        expect(row.recent_bytes).toEqual(
          prior.slice(-5).map((other) => other.received_bytes),
        );
        if (prior.length === 0) {
          expect(row.last_completed_age_ms).toBeNull();
          expect(row.recent_throughput_kbps).toBeNull();
        } else {
          const last = prior[prior.length - 1]!;
          expect(row.last_completed_age_ms).toBeCloseTo(start - last.request_end_ms, 2);
        }
        // The current request and later requests never appear in its history.
        expect(row.history_count).toBeLessThanOrEqual(
          sessionRows.filter(
            (other) => other.seq < row.seq && other.media_type === "video",
          ).length,
        );
        checked += 1;
      }
    }
    expect(checked).toBe(rows.length);
    expect(rows.some((row) => row.history_count >= 5)).toBe(true);
  });

  it("keeps dropped requests as failed rows and retries them", async () => {
    const { manifest, rows } = await collect("drops", {
      scripts: ["test-drop"],
      tiers: ["720p"],
      seeds: [1],
      sessionDurationMs: 5000,
    });
    const failed = rows.filter((row) => row.status !== "completed");
    expect(failed.length).toBeGreaterThan(0);
    for (const row of failed) {
      expect(row.duration_ms).toBeNull();
      expect(row.received_bytes).toBeLessThan(row.requested_bytes);
      expect(row.elapsed_ms).toBeGreaterThanOrEqual(0);
    }
    expect(manifest.non_completed_count).toBe(failed.length);
    // A failed segment is requested again.
    expect(rows.some((row) => row.attempt > 1)).toBe(true);
    // After the drop, failures show up in the recent failure count.
    expect(rows.some((row) => row.recent_failure_count > 0)).toBe(true);
    // The session continues after the outage.
    const last = rows[rows.length - 1]!;
    expect(last.run_elapsed_ms_at_start).toBeGreaterThan(3000);
    expect(rows.some((row) => row.status === "completed" && row.attempt > 1)).toBe(
      true,
    );
  });
});

describe("decisionFeatures", () => {
  const attempt = (
    seq: number,
    media: "video" | "audio",
    status: DownloadRow["status"],
    startMs: number,
    endMs: number,
    bytes: number,
  ) => ({
    startMs,
    endMs,
    row: {
      seq,
      media_type: media,
      status,
      received_bytes: bytes,
      elapsed_ms: endMs - startMs,
      duration_ms: status === "completed" ? endMs - startMs : null,
    } as DownloadRow,
  });

  it("ignores attempts that end after the request starts", () => {
    const history = [
      attempt(1, "video", "completed", 0, 100, 1000),
      attempt(2, "audio", "completed", 0, 50, 100),
      attempt(3, "video", "completed", 100, 400, 3000),
    ];
    const features = decisionFeatures(history, 200);
    expect(features.history_count).toBe(1);
    expect(features.recent_bytes).toEqual([1000]);
    expect(features.last_throughput_kbps).toBeCloseTo(80, 6);
    expect(features.last_completed_age_ms).toBe(100);
  });

  it("counts recent failures among the last attempts that already ended", () => {
    const history = [
      attempt(1, "video", "completed", 0, 100, 1000),
      attempt(2, "video", "failed", 100, 150, 10),
      attempt(3, "audio", "failed", 100, 140, 0),
    ];
    const features = decisionFeatures(history, 160);
    expect(features.history_count).toBe(1);
    expect(features.recent_failure_count).toBe(2);
    expect(decisionFeatures(history, 145).recent_failure_count).toBe(1);
  });
});
