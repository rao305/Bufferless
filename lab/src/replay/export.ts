/**
 * Builds compact replay traces for the Compare page from recorded benchmark
 * runs. Every value in a trace comes from the saved session log of a real
 * Chromium run; nothing is simulated.
 *
 * The session logs record startup, rebuffer, quality, download, and decision
 * events, but not the playable buffer over time. The buffer series is
 * reconstructed from the recorded completion time of each media segment and the
 * packaged segment timeline: a segment counts as buffered once its download
 * completed, and the playable buffer is the contiguous buffered end ahead of
 * the playhead, limited by the audio and video tracks. For Policy C runs this
 * reconstruction matches the buffer the controller logged at each decision to
 * within about 0.1 s.
 */

export type ReplayArmId = "a" | "c";

export interface SegmentTiming {
  number: number;
  startSeconds: number;
  durationSeconds: number;
}

export interface ClipTimeline {
  video: SegmentTiming[];
  audio: SegmentTiming[];
}

interface RawRecord {
  kind: string;
  tMs?: number;
  type?: string;
  phase?: string;
  mediaTimeS?: number;
  mediaType?: string | null;
  segmentId?: string;
  representationId?: string | null;
  status?: string;
  requestStartMs?: number | null;
  completionMs?: number | null;
  durationMs?: number | null;
  elapsedMs?: number | null;
  predictedMs?: number | null;
  source?: string;
  to?: { representationId: string; height: number | null; bitrateBps: number } | null;
  nextSegmentNumber?: number;
  chosenRepresentationId?: string;
  playableBufferS?: number;
  tiers?: {
    representationId: string;
    p50Ms: number | null;
    p90Ms: number | null;
  }[];
  seq?: number;
}

export interface RawRunFile {
  summary: {
    runKey: string;
    split: string;
    clip: string;
    script: string;
    scriptVersion: string;
    seed: number;
    arm: string;
    policyVersion: string;
    modelVersion: string | null;
    wallDurationMs: number;
    status: string;
    errorMessage: string | null;
    startupDelayMs: number | null;
    playedDurationMs: number;
    rebufferCount: number;
    rebufferDurationMs: number;
    timeWeightedBitrateKbps: number | null;
    qualitySwitchCount: number;
  };
  sessionLog: {
    policyVersion?: string;
    modelVersion?: string | null;
    records: RawRecord[];
  };
}

/**
 * The policy a run started with. After a fatal playback error the player falls
 * back to the progressive MP4 and the run summary reports progressive-mp4, so
 * the session log's own policy version is used when it is available.
 */
const ARM_POLICY_VERSIONS: Record<ReplayArmId, string> = {
  a: "stock-dashjs-5.3.0",
  c: "policy-c-mlp-v1",
};

export type ReplayPhase = "loading" | "startup" | "playing" | "stalled" | "failed";

export interface ReplayStall {
  startMs: number;
  endMs: number;
}

/** [tMs, playable buffer seconds] */
export type BufferPoint = [number, number];
/** [tMs, height, bitrate kbps] of the rendered video quality */
export type QualityPoint = [number, number, number];

export interface ReplayDownload {
  startMs: number;
  endMs: number | null;
  segment: number;
  tier: string | null;
  status: string;
  observedMs: number | null;
  p50Ms: number | null;
  p90Ms: number | null;
  predictedMs: number | null;
}

export interface ReplayArmTrace {
  arm: ReplayArmId;
  runKey: string;
  policyVersion: string;
  modelVersion: string | null;
  status: string;
  errorMessage: string | null;
  startupStartMs: number | null;
  firstFrameMs: number | null;
  startupDelayMs: number | null;
  firstFrameMediaTimeS: number;
  endMs: number;
  failureMs: number | null;
  fallbackToProgressiveMs: number | null;
  stalls: ReplayStall[];
  summary: {
    startupDelayMs: number | null;
    rebufferCount: number;
    rebufferDurationMs: number;
    totalStallMs: number;
    timeWeightedBitrateKbps: number | null;
    qualitySwitchCount: number;
    playedDurationMs: number;
  };
  buffer: BufferPoint[];
  quality: QualityPoint[];
  downloads: ReplayDownload[];
  recordedBufferChecks: { count: number; maxAbsErrorS: number | null };
}

export interface ReplayTrace {
  schemaVersion: 1;
  scenarioId: string;
  evidenceType: "controlled_network_replay";
  benchmarkId: string;
  split: string;
  clip: string;
  script: string;
  scriptVersion: string;
  seed: number;
  gitCommit: string;
  modelVersion: string;
  durationMs: number;
  bufferSource: string;
  arms: { stock: ReplayArmTrace; bufferless: ReplayArmTrace };
}

const BUFFER_STEP_MS = 250;

function round(value: number, digits: number): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function segmentNumberOf(segmentId: string | undefined): number | null {
  const match = /-([0-9]+).m4s$/.exec(segmentId ?? "");
  return match ? Number(match[1]) : null;
}

export function readClipTimeline(segmentsJson: unknown): ClipTimeline {
  const reps = (segmentsJson as { representations?: unknown[] }).representations;
  if (!Array.isArray(reps)) {
    throw new Error("segments.json has no representations");
  }
  const timeline: ClipTimeline = { video: [], audio: [] };
  for (const rep of reps as {
    id: string;
    content_type: string;
    segments: { number: number; start_seconds: number; duration_seconds: number }[];
  }[]) {
    const list = rep.segments.map((s) => ({
      number: s.number,
      startSeconds: s.start_seconds,
      durationSeconds: s.duration_seconds,
    }));
    if (rep.content_type === "audio") {
      timeline.audio = list;
    } else if (rep.content_type === "video" && timeline.video.length === 0) {
      timeline.video = list;
    }
  }
  if (timeline.video.length === 0 || timeline.audio.length === 0) {
    throw new Error("segments.json is missing video or audio segments");
  }
  return timeline;
}

interface PlaybackSpan {
  startupStartMs: number | null;
  firstFrameMs: number | null;
  firstFrameMediaTimeS: number;
  stalls: ReplayStall[];
}

function playbackSpan(records: RawRecord[], endMs: number): PlaybackSpan {
  let startupStartMs: number | null = null;
  let firstFrameMs: number | null = null;
  let firstFrameMediaTimeS = 0;
  const stalls: ReplayStall[] = [];
  let openStall: number | null = null;
  for (const r of records) {
    if (r.kind !== "playback") {
      continue;
    }
    if (r.type === "startup" && r.phase === "start") {
      startupStartMs = r.tMs ?? null;
    } else if (r.type === "startup" && r.phase === "end") {
      firstFrameMs = r.tMs ?? null;
      firstFrameMediaTimeS = r.mediaTimeS ?? 0;
    } else if (r.type === "rebuffer" && r.phase === "start") {
      openStall = r.tMs ?? null;
    } else if (r.type === "rebuffer" && openStall !== null) {
      stalls.push({ startMs: openStall, endMs: Math.max(openStall, r.tMs ?? endMs) });
      openStall = null;
    }
  }
  if (openStall !== null) {
    stalls.push({ startMs: openStall, endMs: Math.max(openStall, endMs) });
  }
  return { startupStartMs, firstFrameMs, firstFrameMediaTimeS, stalls };
}

/** Media time of the playhead at session time tMs. */
export function mediaTimeAt(span: PlaybackSpan, tMs: number, endMs: number): number {
  if (span.firstFrameMs === null || tMs < span.firstFrameMs) {
    return 0;
  }
  const t = Math.min(tMs, endMs);
  let stalled = 0;
  for (const s of span.stalls) {
    stalled += Math.max(0, Math.min(t, s.endMs) - s.startMs);
  }
  return span.firstFrameMediaTimeS + (t - span.firstFrameMs - stalled) / 1000;
}

function completedSegments(
  records: RawRecord[],
  track: "video" | "audio",
): Map<number, number> {
  const done = new Map<number, number>();
  for (const r of records) {
    if (
      r.kind !== "download" ||
      r.status !== "completed" ||
      r.mediaType !== track ||
      r.completionMs === null ||
      r.completionMs === undefined
    ) {
      continue;
    }
    const n = segmentNumberOf(r.segmentId);
    if (n === null) {
      continue;
    }
    const prev = done.get(n);
    if (prev === undefined || r.completionMs < prev) {
      done.set(n, r.completionMs);
    }
  }
  return done;
}

function bufferedEndSeconds(
  done: Map<number, number>,
  timeline: SegmentTiming[],
  tMs: number,
): number {
  let n = 1;
  while (true) {
    const at = done.get(n);
    if (at === undefined || at > tMs) {
      break;
    }
    n += 1;
  }
  if (n === 1) {
    return 0;
  }
  const seg = timeline[n - 2];
  return seg ? seg.startSeconds + seg.durationSeconds : 0;
}

function lastRecordMs(records: RawRecord[]): number {
  let last = 0;
  for (const r of records) {
    last = Math.max(last, r.tMs ?? 0, r.completionMs ?? 0);
  }
  return last;
}

export function buildArmTrace(
  run: RawRunFile,
  timeline: ClipTimeline,
  arm: ReplayArmId,
): ReplayArmTrace {
  const s = run.summary;
  const records = run.sessionLog.records;
  const failed = s.status !== "completed";
  const probe = playbackSpan(records, Number.POSITIVE_INFINITY);
  const endMs =
    probe.firstFrameMs !== null
      ? probe.firstFrameMs + s.playedDurationMs + s.rebufferDurationMs
      : lastRecordMs(records);
  const span = playbackSpan(records, endMs);
  const failureMs = failed ? endMs : null;
  const progressive = records.find(
    (r) => r.kind === "source_change" && r.source === "progressive",
  );

  const video = completedSegments(records, "video");
  const audio = completedSegments(records, "audio");
  const completions = [...video.values(), ...audio.values()].filter((t) => t <= endMs);

  const sampleTimes = new Set<number>([0, round(endMs, 0)]);
  for (let t = BUFFER_STEP_MS; t < endMs; t += BUFFER_STEP_MS) {
    sampleTimes.add(t);
  }
  for (const t of completions) {
    sampleTimes.add(round(t, 0));
  }
  for (const t of [span.startupStartMs, span.firstFrameMs]) {
    if (t !== null) {
      sampleTimes.add(round(t, 0));
    }
  }
  for (const stall of span.stalls) {
    sampleTimes.add(round(stall.startMs, 0));
    sampleTimes.add(round(stall.endMs, 0));
  }

  const bufferAt = (t: number): number => {
    const media = mediaTimeAt(span, t, endMs);
    const end = Math.min(
      bufferedEndSeconds(video, timeline.video, t),
      bufferedEndSeconds(audio, timeline.audio, t),
    );
    return Math.max(0, end - media);
  };

  const buffer: BufferPoint[] = [...sampleTimes]
    .filter((t) => t >= 0 && t <= Math.ceil(endMs))
    .sort((a, b) => a - b)
    .map((t) => [t, round(bufferAt(t), 3)]);

  // Compare the reconstruction with the buffer Policy C logged at each decision.
  let checks = 0;
  let maxErr: number | null = null;
  for (const r of records) {
    if (
      r.kind === "quality_decision" &&
      typeof r.playableBufferS === "number" &&
      r.tMs !== undefined &&
      r.tMs <= endMs
    ) {
      const err = Math.abs(bufferAt(r.tMs) - r.playableBufferS);
      maxErr = maxErr === null ? err : Math.max(maxErr, err);
      checks += 1;
    }
  }

  const quality: QualityPoint[] = records
    .filter(
      (r) =>
        r.kind === "quality_change" &&
        r.mediaType === "video" &&
        r.to !== null &&
        r.to !== undefined &&
        r.tMs !== undefined,
    )
    .map((r): QualityPoint => [
      round(r.tMs ?? 0, 0),
      r.to?.height ?? 0,
      round((r.to?.bitrateBps ?? 0) / 1000, 0),
    ])
    .sort((a, b) => a[0] - b[0]);

  const downloads = buildDownloads(records, arm);

  const totalStallMs = s.rebufferDurationMs;

  return {
    arm,
    runKey: s.runKey,
    policyVersion:
      run.sessionLog.policyVersion && run.sessionLog.policyVersion !== "progressive-mp4"
        ? run.sessionLog.policyVersion
        : ARM_POLICY_VERSIONS[arm],
    modelVersion: run.sessionLog.modelVersion ?? s.modelVersion,
    status: s.status,
    errorMessage: s.errorMessage,
    startupStartMs: span.startupStartMs === null ? null : round(span.startupStartMs, 0),
    firstFrameMs: span.firstFrameMs === null ? null : round(span.firstFrameMs, 0),
    startupDelayMs: s.startupDelayMs,
    firstFrameMediaTimeS: round(span.firstFrameMediaTimeS, 4),
    endMs: round(endMs, 0),
    failureMs: failureMs === null ? null : round(failureMs, 0),
    fallbackToProgressiveMs:
      progressive?.tMs === undefined ? null : round(progressive.tMs, 0),
    stalls: span.stalls.map((x) => ({
      startMs: round(x.startMs, 0),
      endMs: round(x.endMs, 0),
    })),
    summary: {
      startupDelayMs: s.startupDelayMs,
      rebufferCount: s.rebufferCount,
      rebufferDurationMs: s.rebufferDurationMs,
      totalStallMs: round(totalStallMs, 0),
      timeWeightedBitrateKbps:
        s.timeWeightedBitrateKbps === null ? null : round(s.timeWeightedBitrateKbps, 0),
      qualitySwitchCount: s.qualitySwitchCount,
      playedDurationMs: round(s.playedDurationMs, 0),
    },
    buffer,
    quality,
    downloads,
    recordedBufferChecks: {
      count: checks,
      maxAbsErrorS: maxErr === null ? null : round(maxErr, 3),
    },
  };
}

function buildDownloads(records: RawRecord[], arm: ReplayArmId): ReplayDownload[] {
  const decisions = records.filter((r) => r.kind === "quality_decision");
  const out: ReplayDownload[] = [];
  for (const r of records) {
    if (
      r.kind !== "download" ||
      r.mediaType !== "video" ||
      r.requestStartMs === null ||
      r.requestStartMs === undefined
    ) {
      continue;
    }
    const segment = segmentNumberOf(r.segmentId);
    if (segment === null) {
      continue;
    }
    const tier =
      r.representationId ?? /^chunk-([0-9]+p)-/.exec(r.segmentId ?? "")?.[1] ?? null;
    let p50Ms: number | null = null;
    let p90Ms: number | null = null;
    let predictedMs: number | null = null;
    if (arm === "c") {
      // The prediction is the one logged on the request itself; the p50/p90
      // pair comes from the latest decision for this segment and tier.
      predictedMs = r.predictedMs ?? null;
      // Decisions can be logged for a segment that is already in flight, so
      // match on the tier and on the prediction the request logged rather
      // than on the segment number. Fall back to the latest earlier decision
      // that predicted the same value for this tier.
      let best: RawRecord | null = null;
      if (predictedMs !== null) {
        for (const d of decisions) {
          if (d.tMs === undefined || d.tMs > r.requestStartMs + 5) {
            continue;
          }
          const tierPrediction = d.tiers?.find((t) => t.representationId === tier);
          if (
            !tierPrediction ||
            tierPrediction.p50Ms === null ||
            tierPrediction.p90Ms === null
          ) {
            continue;
          }
          const chosenTier = d.chosenRepresentationId === tier;
          const sameValue =
            Math.abs(tierPrediction.p90Ms - predictedMs) < 0.01 ||
            (chosenTier &&
              d.predictedMs !== null &&
              d.predictedMs !== undefined &&
              Math.abs(d.predictedMs - predictedMs) < 0.01);
          if (!sameValue) {
            continue;
          }
          if (
            best === null ||
            (chosenTier && best.chosenRepresentationId !== tier) ||
            ((best.chosenRepresentationId === tier) === chosenTier && d.tMs > best.tMs!)
          ) {
            best = d;
          }
        }
      }
      const chosen = best?.tiers?.find((t) => t.representationId === tier);
      if (chosen) {
        p50Ms = chosen.p50Ms;
        p90Ms = chosen.p90Ms;
      }
    }
    const completed = r.status === "completed";
    out.push({
      startMs: round(r.requestStartMs, 0),
      endMs:
        r.completionMs === null || r.completionMs === undefined
          ? null
          : round(r.completionMs, 0),
      segment,
      tier,
      status: r.status ?? "unknown",
      observedMs:
        completed && r.durationMs !== null && r.durationMs !== undefined
          ? round(r.durationMs, 0)
          : null,
      p50Ms: p50Ms === null ? null : round(p50Ms, 0),
      p90Ms: p90Ms === null ? null : round(p90Ms, 0),
      predictedMs: predictedMs === null ? null : round(predictedMs, 0),
    });
  }
  return out.sort((a, b) => a.startMs - b.startMs);
}
