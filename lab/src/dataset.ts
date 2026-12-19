import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

import {
  COLLECTOR_VERSION,
  DATASET_SCHEMA_VERSION,
  HISTORY_WINDOW,
  type DownloadRow,
  type SessionResult,
  type SessionSpec,
  collectSession,
} from "./collector.js";
import {
  VIDEO_TIERS,
  type ClipIndex,
  type VideoTier,
  loadClipIndex,
} from "./media-index.js";
import { LabServer, defaultScriptsDir } from "./server.js";

export const DEFAULT_SCRIPTS = [
  "steady-fast",
  "steady-constrained",
  "gradual-slowdown",
  "repeated-dips",
  "outage",
  "recovery",
];
export const DEFAULT_CLIPS = ["big-buck-bunny", "sintel"];

export interface CollectionConfig {
  mediaDir: string;
  outDir: string;
  datasetVersion: string;
  clips: string[];
  scripts: string[];
  tiers: VideoTier[];
  seeds: number[];
  sessionDurationMs: number;
  concurrency: number;
  requestTimeoutMs: number;
  retryDelayMs: number;
  scriptsDir?: string;
}

export interface StatusCounts {
  completed: number;
  failed: number;
  timeout: number;
  aborted: number;
}

export interface CollectionSummary {
  outDir: string;
  sessions: number;
  traces: number;
  rows: number;
  video: StatusCounts;
  audio: StatusCounts;
  wallMs: number;
}

export const LABEL_HANDLING_POLICY =
  "duration_ms is the request-to-completion time and is set only when status is " +
  "completed and received_bytes equals requested_bytes; otherwise it is null. " +
  "Rows with status failed, timeout, or aborted are kept for playback evaluation " +
  "but must be excluded from regression training targets. They are never " +
  "treated as 0 ms or as a completed download.";

export const SPLIT_KEY_POLICY =
  "trace_key is <script_name>:<script_version>:seed-<seed> and identifies one " +
  "network trace. Every session and row with the same trace_key must stay in " +
  "the same split. Splitting by session_id is also safe because each session " +
  "belongs to one trace_key. Never split individual rows.";

function emptyCounts(): StatusCounts {
  return { completed: 0, failed: 0, timeout: 0, aborted: 0 };
}

async function runPool<T>(
  items: T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<void>,
): Promise<void> {
  let next = 0;
  const runners = Array.from(
    { length: Math.max(1, Math.min(concurrency, items.length)) },
    async () => {
      while (next < items.length) {
        const index = next++;
        await worker(items[index] as T, index);
      }
    },
  );
  await Promise.all(runners);
}

/** Collects every clip x tier x script x seed session and writes the dataset. */
export async function collectDataset(
  config: CollectionConfig,
  log: (line: string) => void = () => undefined,
): Promise<CollectionSummary> {
  const wallStart = performance.now();
  const scriptsDir = config.scriptsDir ?? defaultScriptsDir();
  const probe = await LabServer.create({ mediaDir: config.mediaDir, scriptsDir });
  const known = new Map(probe.listScripts().map((s) => [s.name, s.version]));
  for (const name of config.scripts) {
    if (!known.has(name)) {
      throw new Error(
        `Unknown script "${name}". Known scripts: ${[...known.keys()].join(", ")}`,
      );
    }
  }
  const clips = new Map<string, ClipIndex>();
  for (const clipId of config.clips) {
    clips.set(clipId, await loadClipIndex(config.mediaDir, clipId));
  }
  for (const clip of clips.values()) {
    for (const tier of config.tiers) {
      if (!clip.video.has(tier)) {
        throw new Error(`Clip ${clip.clipId} has no ${tier} representation`);
      }
    }
  }

  const specs: SessionSpec[] = [];
  for (const script of config.scripts) {
    for (const seed of config.seeds) {
      for (const clipId of config.clips) {
        const clip = clips.get(clipId) as ClipIndex;
        for (const tier of config.tiers) {
          specs.push({ clip, tier, script, seed });
        }
      }
    }
  }

  const results: SessionResult[] = new Array<SessionResult>(specs.length);
  let done = 0;
  await runPool(specs, config.concurrency, async (spec, index) => {
    const result = await collectSession(spec, {
      mediaDir: config.mediaDir,
      scriptsDir,
      sessionDurationMs: config.sessionDurationMs,
      requestTimeoutMs: config.requestTimeoutMs,
      retryDelayMs: config.retryDelayMs,
    });
    results[index] = result;
    done += 1;
    log(`[${done}/${specs.length}] ${result.sessionId}: ${result.rows.length} rows`);
  });

  const sessions = results
    .slice()
    .sort((a, b) =>
      a.sessionId < b.sessionId ? -1 : a.sessionId > b.sessionId ? 1 : 0,
    );
  const rows: DownloadRow[] = [];
  for (const session of sessions) {
    rows.push(...session.rows);
  }

  const video = emptyCounts();
  const audio = emptyCounts();
  for (const row of rows) {
    (row.media_type === "video" ? video : audio)[row.status] += 1;
  }
  const completed = video.completed + audio.completed;
  const traces = new Set(rows.map((row) => row.trace_key));

  const manifest = {
    schema_version: DATASET_SCHEMA_VERSION,
    dataset_version: config.datasetVersion,
    created_at: new Date().toISOString(),
    collector_version: COLLECTOR_VERSION,
    media_dir: path.resolve(config.mediaDir),
    clips: [...clips.values()].map((clip) => ({
      clip_id: clip.clipId,
      segments_json_sha256: clip.segmentsSha256,
      segments_json_bytes: clip.segmentsJsonBytes,
      encode_version: clip.segmentsSha256,
      video_tiers: [...clip.video.values()].map((rep) => ({
        id: rep.id,
        height: rep.height,
        bitrate_bps: rep.bitrateBps,
        segment_count: rep.segments.length,
      })),
      audio: {
        id: clip.audio.id,
        bitrate_bps: clip.audio.bitrateBps,
        segment_count: clip.audio.segments.length,
      },
    })),
    scripts: config.scripts.map((name) => ({
      name,
      version: known.get(name),
      seeds: [...config.seeds],
    })),
    sweep_tiers: config.tiers,
    seeds: config.seeds,
    session_duration_ms: config.sessionDurationMs,
    request_timeout_ms: config.requestTimeoutMs,
    retry_delay_ms: config.retryDelayMs,
    concurrency: config.concurrency,
    history_window: HISTORY_WINDOW,
    session_count: sessions.length,
    trace_count: traces.size,
    row_count: rows.length,
    completed_count: completed,
    non_completed_count: rows.length - completed,
    status_counts: { video, audio },
    label_handling_policy: LABEL_HANDLING_POLICY,
    split_key: "trace_key",
    split_key_documentation: SPLIT_KEY_POLICY,
    files: { downloads: "downloads.jsonl" },
  };

  await mkdir(config.outDir, { recursive: true });
  await writeFile(
    path.join(config.outDir, "downloads.jsonl"),
    rows.map((row) => JSON.stringify(row)).join("\n") + (rows.length ? "\n" : ""),
  );
  await writeFile(
    path.join(config.outDir, "manifest.json"),
    JSON.stringify(manifest, null, 2) + "\n",
  );

  return {
    outDir: path.resolve(config.outDir),
    sessions: sessions.length,
    traces: traces.size,
    rows: rows.length,
    video,
    audio,
    wallMs: performance.now() - wallStart,
  };
}

export function parseTiers(value: string): VideoTier[] {
  const tiers = value.split(",").map((tier) => tier.trim());
  for (const tier of tiers) {
    if (!(VIDEO_TIERS as readonly string[]).includes(tier)) {
      throw new Error(`Unknown tier "${tier}". Use ${VIDEO_TIERS.join(", ")}`);
    }
  }
  return tiers as VideoTier[];
}
