/**
 * Structured records for the local playback log.
 *
 * Times are milliseconds on the page clock (performance.now()), so they line up
 * with resource timing and are not affected by wall-clock changes.
 */

export const STOCK_POLICY_VERSION = "stock-dashjs-5.3.0";
export const PROGRESSIVE_POLICY_VERSION = "progressive-mp4";

export const LOG_SCHEMA_VERSION = 1;

export type PlaybackEventType =
  "startup" | "user_pause" | "seek" | "background" | "rebuffer";

export type PlaybackEventPhase = "start" | "end" | "cancel";

export interface QualityInfo {
  representationId: string | null;
  height: number | null;
  bitrateBps: number | null;
}

export interface PlaybackEventRecord {
  kind: "playback";
  runId: string;
  seq: number;
  type: PlaybackEventType;
  /**
   * start opens an interval, end closes it normally, cancel closes it because
   * something else took over (for example a seek during startup).
   */
  phase: PlaybackEventPhase;
  tMs: number;
  mediaTimeS: number;
  /** Wall time the interval lasted, set on end and cancel records. */
  durationMs?: number;
  /** Set on the startup end record: play attempt to first rendered frame. */
  attemptToFirstFrameMs?: number;
  fromMediaTimeS?: number;
  toMediaTimeS?: number;
  reason?: string;
}

export interface QualityChangeRecord {
  kind: "quality_change";
  runId: string;
  seq: number;
  tMs: number;
  mediaTimeS: number;
  mediaType: "video" | "audio";
  from: QualityInfo | null;
  to: QualityInfo;
}

export interface QualitySampleRecord {
  kind: "quality_sample";
  runId: string;
  seq: number;
  tMs: number;
  mediaTimeS: number;
  quality: QualityInfo;
}

export interface SourceChangeRecord {
  kind: "source_change";
  runId: string;
  seq: number;
  tMs: number;
  source: "dash" | "progressive";
  policyVersion: string;
}

export type DownloadMediaType = "video" | "audio" | "init";

export type DownloadStatus = "completed" | "failed" | "aborted" | "abandoned";

export interface DownloadRecord {
  kind: "download";
  runId: string;
  seq: number;
  /** File name of the segment, for example chunk-480p-00012.m4s. */
  segmentId: string;
  url: string;
  /** Segment number within the representation; null for init segments. */
  segmentNumber: number | null;
  representationId: string | null;
  mediaType: DownloadMediaType;
  policyVersion: string;
  modelVersion: string | null;
  requestedBytes: number | null;
  requestedBytesSource: "index" | "response" | null;
  predictedMs: number | null;
  requestStartMs: number;
  /** Time the request finished, failed, or was cancelled. */
  completionMs: number;
  /** Elapsed request time. Null unless the download completed. */
  durationMs: number | null;
  /** Time until the request stopped, for requests that did not complete. */
  elapsedMs: number | null;
  transferredBytes: number | null;
  status: DownloadStatus;
  httpStatus: number | null;
  reason?: string;
}

/** Why the quality controller chose a tier. */
export interface QualityDecisionTier {
  representationId: string;
  bitrateBps: number;
  height?: number | null;
  candidateBytes: number;
  bytesSource: "index" | "bitrate";
  predictedMs: number | null;
  p50Ms?: number | null;
  p90Ms?: number | null;
  modelVersion?: string | null;
  fallbackReason?: string | null;
  fits: boolean;
}

export interface QualityDecisionRecord {
  kind: "quality_decision";
  runId: string;
  seq: number;
  tMs: number;
  mediaTimeS: number | null;
  policyVersion: string;
  decisionIndex: number;
  nextSegmentNumber: number | null;
  fromRepresentationId: string | null;
  chosenRepresentationId: string;
  reason: string;
  predictedMs: number | null;
  estimatorSource: string;
  modelVersion?: string | null;
  fallbackReason?: string | null;
  safetyMarginS?: number;
  playableBufferS: number;
  availableTimeMs: number;
  historyCount: number;
  tiers: QualityDecisionTier[];
}

export type LogRecord =
  | PlaybackEventRecord
  | QualityChangeRecord
  | QualitySampleRecord
  | SourceChangeRecord
  | QualityDecisionRecord
  | DownloadRecord;

export interface SessionSummary {
  attemptToFirstFrameMs: number | null;
  playedDurationMs: number;
  rebufferCount: number;
  rebufferDurationMs: number;
  userPauseCount: number;
  seekCount: number;
  backgroundCount: number;
  currentQuality: QualityInfo | null;
  downloads: Record<DownloadStatus, number>;
}

export interface SessionLog {
  schemaVersion: number;
  runId: string;
  startedAtIso: string;
  policyVersion: string;
  modelVersion: string | null;
  /**
   * Selected policy and the dash.js ABR rule settings read back from the
   * player. Null until a dash.js player is configured, and for sessions that
   * only used standard playback.
   */
  policyConfig: PolicyConfig | null;
  records: LogRecord[];
  summary: SessionSummary;
}

export interface PolicyConfig {
  policy: string;
  policyVersion: string;
  customQualityRule: string | null;
  estimatorSource: string | null;
  modelVersion: string | null;
  disabledBuiltinRules: string[];
  abrRules: {
    throughputRule: boolean | null;
    bolaRule: boolean | null;
    insufficientBufferRule: boolean | null;
    switchHistoryRule: boolean | null;
    droppedFramesRule: boolean | null;
    abandonRequestsRule: {
      active: boolean | null;
      priority: number | null;
      parameters: {
        abandonDurationMultiplier: number | null;
        minSegmentDownloadTimeThresholdInMs: number | null;
        minThroughputSamplesThreshold: number | null;
      };
    };
  } | null;
  dashjsVersion: string;
}
