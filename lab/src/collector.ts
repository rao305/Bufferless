import { get } from "node:http";

import type {
  ClipIndex,
  IndexedRepresentation,
  IndexedSegment,
  VideoTier,
} from "./media-index.js";
import { LabServer } from "./server.js";

export const DATASET_SCHEMA_VERSION = 1;
export const COLLECTOR_VERSION = "1.0.0";
/** Number of recent completed downloads kept in the history features. */
export const HISTORY_WINDOW = 5;

export type DownloadStatus = "completed" | "failed" | "timeout" | "aborted";

export interface DownloadRow {
  session_id: string;
  trace_key: string;
  clip_id: string;
  encode_hash: string;
  script_name: string;
  script_version: string;
  seed: number;
  sweep_tier: VideoTier;
  seq: number;
  /** 1-based media window (video segment plus its audio segment). */
  window: number;
  /** 1-based attempt number for this segment within the session. */
  attempt: number;
  run_elapsed_ms_at_start: number;
  /** Trace time at which the attempt ended, for any status. */
  request_end_ms: number;
  media_type: "video" | "audio";
  representation_id: string;
  segment_index: number;
  segment_duration_ms: number;
  tier_height: number | null;
  tier_bitrate_bps: number;
  requested_bytes: number;
  received_bytes: number;
  http_status: number | null;
  status: DownloadStatus;
  duration_ms: number | null;
  elapsed_ms: number;
  history_count: number;
  last_completed_age_ms: number | null;
  recent_bytes: number[];
  recent_durations_ms: number[];
  recent_throughput_kbps: number | null;
  recent_throughput_std_kbps: number | null;
  last_throughput_kbps: number | null;
  recent_failure_count: number;
}

export interface SessionSpec {
  clip: ClipIndex;
  tier: VideoTier;
  script: string;
  seed: number;
}

export interface SessionOptions {
  mediaDir: string;
  scriptsDir?: string;
  /** Trace time after which no new segment window is started. */
  sessionDurationMs: number;
  /** Per-request timeout. */
  requestTimeoutMs: number;
  /** Pause before retrying a failed request. */
  retryDelayMs: number;
}

export interface SessionResult {
  sessionId: string;
  rows: DownloadRow[];
  wallMs: number;
}

interface Attempt {
  row: DownloadRow;
  startMs: number;
  endMs: number;
}

interface FetchOutcome {
  httpStatus: number | null;
  receivedBytes: number;
  status: DownloadStatus;
  startMs: number;
  endMs: number;
}

const round3 = (value: number): number => Math.round(value * 1000) / 1000;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Downloads one URL and records timing on the trace clock, whose zero is
 * `clockZero`. The request ends when the full body has arrived, the server
 * closes the connection early, the client times out, or the client aborts.
 */
function fetchSegment(
  url: string,
  clockZero: number,
  timeoutMs: number,
  signal: AbortSignal,
): Promise<FetchOutcome> {
  return new Promise((resolve) => {
    const startMs = performance.now() - clockZero;
    let httpStatus: number | null = null;
    let receivedBytes = 0;
    let timedOut = false;
    let settled = false;
    const finish = (status: DownloadStatus) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
      resolve({
        httpStatus,
        receivedBytes,
        status,
        startMs,
        endMs: performance.now() - clockZero,
      });
    };
    const req = get(url, (res) => {
      httpStatus = res.statusCode ?? null;
      res.on("data", (chunk: Buffer) => {
        receivedBytes += chunk.length;
      });
      res.on("end", () => {
        finish(httpStatus === 200 ? "completed" : "failed");
      });
      // The lab closes the connection when a drop outage cuts a response.
      const interrupted = () => {
        if (signal.aborted) {
          finish("aborted");
        } else if (timedOut) {
          finish("timeout");
        } else {
          finish("failed");
        }
      };
      res.on("aborted", interrupted);
      res.on("error", interrupted);
      res.on("close", interrupted);
    });
    const timer = setTimeout(() => {
      timedOut = true;
      req.destroy();
    }, timeoutMs);
    const onAbort = () => {
      req.destroy();
    };
    signal.addEventListener("abort", onAbort, { once: true });
    req.on("error", () => {
      if (signal.aborted) {
        finish("aborted");
      } else if (timedOut) {
        finish("timeout");
      } else {
        finish("failed");
      }
    });
    req.on("close", () => {
      // Give the response handlers a chance to settle first.
      setImmediate(() => {
        if (signal.aborted) {
          finish("aborted");
        } else if (timedOut) {
          finish("timeout");
        } else {
          finish("failed");
        }
      });
    });
  });
}

function throughputKbps(bytes: number, durationMs: number): number | null {
  if (!(durationMs > 0)) {
    return null;
  }
  return (bytes * 8) / durationMs;
}

/**
 * Decision-time features for a request that starts at `startMs`, using only
 * attempts in the same session that ended at or before `startMs`.
 */
export function decisionFeatures(
  history: readonly Attempt[],
  startMs: number,
): Pick<
  DownloadRow,
  | "history_count"
  | "last_completed_age_ms"
  | "recent_bytes"
  | "recent_durations_ms"
  | "recent_throughput_kbps"
  | "recent_throughput_std_kbps"
  | "last_throughput_kbps"
  | "recent_failure_count"
> {
  const known = history
    .filter((attempt) => attempt.endMs <= startMs)
    .sort((a, b) => a.endMs - b.endMs || a.row.seq - b.row.seq);
  const completedVideo = known.filter(
    (attempt) =>
      attempt.row.media_type === "video" && attempt.row.status === "completed",
  );
  const recent = completedVideo.slice(-HISTORY_WINDOW);
  const throughputs = recent
    .map((attempt) =>
      throughputKbps(attempt.row.received_bytes, attempt.row.elapsed_ms),
    )
    .filter((value): value is number => value !== null);
  let recentThroughput: number | null = null;
  if (throughputs.length > 0) {
    const inverse = throughputs.reduce((sum, value) => sum + 1 / value, 0);
    recentThroughput = throughputs.length / inverse;
  }
  let std: number | null = null;
  if (throughputs.length >= 2) {
    const mean =
      throughputs.reduce((sum, value) => sum + value, 0) / throughputs.length;
    std = Math.sqrt(
      throughputs.reduce((sum, value) => sum + (value - mean) ** 2, 0) /
        throughputs.length,
    );
  }
  const last = completedVideo[completedVideo.length - 1];
  const lastThroughput = last
    ? throughputKbps(last.row.received_bytes, last.row.elapsed_ms)
    : null;
  const recentAttempts = known.slice(-HISTORY_WINDOW);
  return {
    history_count: completedVideo.length,
    last_completed_age_ms: last ? round3(startMs - last.endMs) : null,
    recent_bytes: recent.map((attempt) => attempt.row.received_bytes),
    recent_durations_ms: recent.map(
      (attempt) => attempt.row.duration_ms ?? attempt.row.elapsed_ms,
    ),
    recent_throughput_kbps: recentThroughput === null ? null : round3(recentThroughput),
    recent_throughput_std_kbps: std === null ? null : round3(std),
    last_throughput_kbps: lastThroughput === null ? null : round3(lastThroughput),
    recent_failure_count: recentAttempts.filter(
      (attempt) => attempt.row.status !== "completed",
    ).length,
  };
}

export function traceKey(script: string, version: string, seed: number): string {
  return `${script}:${version}:seed-${seed}`;
}

export function sessionId(spec: SessionSpec, scriptVersion: string): string {
  return `${spec.clip.clipId}/${spec.tier}/${traceKey(spec.script, scriptVersion, spec.seed)}`;
}

function segmentAt(
  rep: IndexedRepresentation,
  index: number,
): IndexedSegment | undefined {
  return rep.segments[index];
}

/**
 * Runs one collection session: one clip, one video tier, one script and seed.
 *
 * The collector behaves like a player filling its buffer: for each 2 s media
 * window it requests the tier's video segment and the audio segment with the
 * same number at the same time, waits for both to finish, and then moves on.
 * A request that fails (for example because a drop outage closed it) is
 * retried after `retryDelayMs`, as a player would. Every attempt is recorded.
 */
export async function collectSession(
  spec: SessionSpec,
  options: SessionOptions,
  signal: AbortSignal = new AbortController().signal,
): Promise<SessionResult> {
  const video = spec.clip.video.get(spec.tier);
  if (!video) {
    throw new Error(`Clip ${spec.clip.clipId} has no ${spec.tier} representation`);
  }
  const audio = spec.clip.audio;
  const wallStart = performance.now();
  const server = await LabServer.create({
    mediaDir: options.mediaDir,
    ...(options.scriptsDir ? { scriptsDir: options.scriptsDir } : {}),
  });
  const rows: DownloadRow[] = [];
  try {
    const port = await server.listen(0);
    const scriptInfo = server
      .listScripts()
      .find((script) => script.name === spec.script);
    if (!scriptInfo) {
      throw new Error(`Unknown script "${spec.script}"`);
    }
    const scriptVersion = scriptInfo.version;
    const id = sessionId(spec, scriptVersion);
    const key = traceKey(spec.script, scriptVersion, spec.seed);
    server.startRun(spec.script, spec.seed);
    const clockZero = performance.now();

    const history: Attempt[] = [];
    let issued = 0;
    const base = `http://127.0.0.1:${port}/${spec.clip.clipId}`;

    const run = async (
      mediaType: "video" | "audio",
      segment: IndexedSegment,
      window: number,
      attempt: number,
    ): Promise<boolean> => {
      const rep = mediaType === "video" ? video : audio;
      // Rows are numbered in the order requests were issued.
      issued += 1;
      const seq = issued;
      const outcome = await fetchSegment(
        `${base}/${segment.path}`,
        clockZero,
        options.requestTimeoutMs,
        signal,
      );
      const complete =
        outcome.status === "completed" && outcome.receivedBytes === segment.bytes;
      const status: DownloadStatus =
        outcome.status === "completed" && !complete ? "failed" : outcome.status;
      const elapsed = round3(outcome.endMs - outcome.startMs);
      const row: DownloadRow = {
        session_id: id,
        trace_key: key,
        clip_id: spec.clip.clipId,
        encode_hash: spec.clip.segmentsSha256,
        script_name: spec.script,
        script_version: scriptVersion,
        seed: spec.seed,
        sweep_tier: spec.tier,
        seq,
        window,
        attempt,
        run_elapsed_ms_at_start: round3(outcome.startMs),
        request_end_ms: round3(outcome.endMs),
        media_type: mediaType,
        representation_id: rep.id,
        segment_index: segment.number,
        segment_duration_ms: segment.durationMs,
        tier_height: rep.height,
        tier_bitrate_bps: rep.bitrateBps,
        requested_bytes: segment.bytes,
        received_bytes: outcome.receivedBytes,
        http_status: outcome.httpStatus,
        status,
        duration_ms: complete ? elapsed : null,
        elapsed_ms: elapsed,
        ...decisionFeatures(history, outcome.startMs),
      };
      rows.push(row);
      history.push({ row, startMs: outcome.startMs, endMs: outcome.endMs });
      return status === "completed";
    };

    let index = 0;
    let window = 0;
    while (
      performance.now() - clockZero < options.sessionDurationMs &&
      !signal.aborted
    ) {
      // Wrap both representations together so audio stays paired with the
      // video segment for the same media window, even when the audio track
      // has one segment fewer than the video.
      const cycle = Math.min(video.segments.length, audio.segments.length);
      const videoSegment = segmentAt(video, index % cycle);
      const audioSegment = segmentAt(audio, index % cycle);
      if (!videoSegment || !audioSegment) {
        break;
      }
      window += 1;
      let videoDone = false;
      let audioDone = false;
      let videoAttempt = 0;
      let audioAttempt = 0;
      while ((!videoDone || !audioDone) && !signal.aborted) {
        const pending: Promise<void>[] = [];
        if (!videoDone) {
          videoAttempt += 1;
          pending.push(
            run("video", videoSegment, window, videoAttempt).then((ok) => {
              videoDone = ok;
            }),
          );
        }
        if (!audioDone) {
          audioAttempt += 1;
          pending.push(
            run("audio", audioSegment, window, audioAttempt).then((ok) => {
              audioDone = ok;
            }),
          );
        }
        await Promise.all(pending);
        if ((!videoDone || !audioDone) && !signal.aborted) {
          await sleep(options.retryDelayMs);
        }
      }
      index += 1;
    }
    server.stopRun();
    rows.sort((a, b) => a.seq - b.seq);
    return { sessionId: id, rows, wallMs: performance.now() - wallStart };
  } finally {
    await server.close();
  }
}
