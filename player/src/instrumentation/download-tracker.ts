import { SegmentIndex, segmentFileName } from "./segment-index.js";
import type { DownloadMediaType, DownloadRecord, DownloadStatus } from "./types.js";

/** The fields of a dash.js FragmentRequest that the log needs. */
export interface FragmentRequestLike {
  url?: string | null;
  mediaType?: string | null;
  type?: string | null;
  representationId?: string | null;
  index?: number | null;
  bytesLoaded?: number | null;
  bytesTotal?: number | null;
}

export interface FragmentCompletedEvent {
  request?: FragmentRequestLike | null;
  response?: ArrayBuffer | null;
  error?: unknown;
}

export interface FragmentAbandonedEvent {
  request?: FragmentRequestLike | null;
  mediaType?: string | null;
}

export type CancelCause = "seek" | "source_change" | "page_unload";

export interface DownloadTrackerOptions {
  runId: string;
  policyVersion: string;
  modelVersion?: string | null;
}

export interface DownloadPredictionResult {
  predictedMs: number | null;
  modelVersion: string | null;
}

/** Supplies the download-time prediction made before a segment request. */
export type DownloadPredictionProvider = (request: {
  representationId: string | null;
  segmentNumber: number | null;
  mediaType: DownloadMediaType;
  url: string;
}) => DownloadPredictionResult | number | null;

export type EmittedDownloadRecord = Omit<DownloadRecord, "kind" | "seq">;

interface PendingDownload {
  request: FragmentRequestLike;
  url: string;
  segmentId: string;
  segmentNumber: number | null;
  representationId: string | null;
  mediaType: DownloadMediaType;
  requestStartMs: number;
  cause: CancelCause | "abandon" | null;
  predictedMs: number | null;
  modelVersion: string | null;
}

/** How long after a seek a cancelled request is still attributed to that seek. */
const SEEK_CAUSE_WINDOW_MS = 2000;

/**
 * Builds one record per media segment request.
 *
 * dash.js reports both an ABR abandon and a seek or teardown cancellation
 * through fragmentLoadingAbandoned. The cause is tracked separately: a seek,
 * source change, or page unload marks open requests as aborted, and a quality
 * change request whose reason has forceAbandon marks them as abandoned.
 * Requests that did not finish are never stored as completed, and their
 * durationMs stays null.
 */
export class DownloadTracker {
  private readonly runId: string;
  private policyVersion: string;
  private modelVersion: string | null;
  private index: SegmentIndex = new SegmentIndex();
  private pending: PendingDownload[] = [];
  private lastSeekMs: number | null = null;
  private predictionProvider: DownloadPredictionProvider | null = null;

  constructor(options: DownloadTrackerOptions) {
    this.runId = options.runId;
    this.policyVersion = options.policyVersion;
    this.modelVersion = options.modelVersion ?? null;
  }

  setSegmentIndex(index: SegmentIndex): void {
    this.index = index;
  }

  setPredictionProvider(provider: DownloadPredictionProvider | null): void {
    this.predictionProvider = provider;
  }

  setPolicyVersion(policyVersion: string): void {
    this.policyVersion = policyVersion;
  }

  setModelVersion(modelVersion: string | null): void {
    this.modelVersion = modelVersion;
  }

  onRequestStarted(request: FragmentRequestLike, tMs: number): void {
    const url = request.url ?? "";
    const entry = this.index.lookup(url);
    const isInit =
      request.type === "InitializationSegment" ||
      entry?.mediaType === "init" ||
      /(^|\/)init-[^/]*\.m4s$/.test(segmentFileName(url));
    const mediaType: DownloadMediaType = isInit
      ? "init"
      : request.mediaType === "audio" || entry?.mediaType === "audio"
        ? "audio"
        : "video";
    const segmentNumber = isInit
      ? null
      : (entry?.segmentNumber ??
        (typeof request.index === "number" && request.index >= 0
          ? request.index
          : null));
    const fileName = segmentFileName(url);
    const repMatch = /^(?:chunk-([^/.]+)-\d+|init-([^/.]+))\.m4s$/.exec(fileName);
    const parsedRepId = repMatch?.[1] ?? repMatch?.[2] ?? null;
    const representationId =
      request.representationId ?? entry?.representationId ?? parsedRepId;
    let predictedMs: number | null = null;
    let modelVersion: string | null = mediaType === "video" ? this.modelVersion : null;
    if (this.predictionProvider && mediaType === "video") {
      try {
        const value = this.predictionProvider({
          representationId,
          segmentNumber,
          mediaType,
          url,
        });
        if (typeof value === "number") {
          predictedMs = Number.isFinite(value) ? value : null;
        } else if (value && typeof value === "object") {
          predictedMs =
            typeof value.predictedMs === "number" && Number.isFinite(value.predictedMs)
              ? value.predictedMs
              : null;
          modelVersion = value.modelVersion ?? null;
        }
      } catch {
        predictedMs = null;
        modelVersion = null;
      }
    }
    this.pending.push({
      request,
      url,
      segmentId: segmentFileName(url),
      segmentNumber,
      representationId,
      mediaType,
      requestStartMs: tMs,
      cause: null,
      predictedMs,
      modelVersion,
    });
  }

  onSeek(tMs: number): void {
    this.lastSeekMs = tMs;
    for (const item of this.pending) {
      item.cause ??= "seek";
    }
  }

  /** dash.js qualityChangeRequested. Only abandon switches cancel a download. */
  onQualityChangeRequested(reason: unknown): void {
    const forceAbandon =
      !!reason &&
      typeof reason === "object" &&
      (reason as { forceAbandon?: unknown }).forceAbandon === true;
    if (!forceAbandon) {
      return;
    }
    for (const item of this.pending) {
      item.cause ??= "abandon";
    }
  }

  onRequestCompleted(
    event: FragmentCompletedEvent,
    tMs: number,
  ): EmittedDownloadRecord | null {
    const item = this.take(event.request);
    if (!item) {
      return null;
    }
    const request = event.request ?? item.request;
    const responseBytes =
      event.response && typeof event.response.byteLength === "number"
        ? event.response.byteLength
        : null;
    const loaded =
      typeof request.bytesLoaded === "number" && request.bytesLoaded > 0
        ? request.bytesLoaded
        : null;
    const transferredBytes = responseBytes ?? loaded;

    if (event.error) {
      return this.finish(item, tMs, "failed", {
        transferredBytes,
        reason: describeError(event.error),
      });
    }
    if (responseBytes === null && loaded === null) {
      // dash.js reports an aborted load as completed with no response.
      return this.finish(item, tMs, this.cancelStatus(item, tMs), {
        transferredBytes: null,
        reason: this.cancelReason(item, tMs),
      });
    }
    return this.finish(item, tMs, "completed", { transferredBytes });
  }

  onRequestAbandoned(
    event: FragmentAbandonedEvent,
    tMs: number,
  ): EmittedDownloadRecord | null {
    const item = this.take(event.request);
    if (!item) {
      return null;
    }
    const request = event.request ?? item.request;
    const transferredBytes =
      typeof request.bytesLoaded === "number" ? request.bytesLoaded : null;
    return this.finish(item, tMs, this.cancelStatus(item, tMs), {
      transferredBytes,
      reason: this.cancelReason(item, tMs),
    });
  }

  /** Closes requests still open when the source goes away or the page unloads. */
  closeOpenRequests(tMs: number, cause: CancelCause): EmittedDownloadRecord[] {
    const open = this.pending;
    this.pending = [];
    return open.map((item) => {
      item.cause = cause;
      const loaded =
        typeof item.request.bytesLoaded === "number" ? item.request.bytesLoaded : null;
      return this.finish(item, tMs, "aborted", {
        transferredBytes: loaded,
        reason: cause,
      });
    });
  }

  get openCount(): number {
    return this.pending.length;
  }

  private take(
    request: FragmentRequestLike | null | undefined,
  ): PendingDownload | null {
    if (!request) {
      return null;
    }
    let position = this.pending.findIndex((item) => item.request === request);
    if (position < 0 && request.url) {
      position = this.pending.findIndex((item) => item.url === request.url);
    }
    if (position < 0) {
      return null;
    }
    const [item] = this.pending.splice(position, 1);
    return item ?? null;
  }

  private recentSeek(tMs: number): boolean {
    return this.lastSeekMs !== null && tMs - this.lastSeekMs <= SEEK_CAUSE_WINDOW_MS;
  }

  private cancelStatus(item: PendingDownload, tMs: number): DownloadStatus {
    if (item.cause === "abandon") {
      return "abandoned";
    }
    if (item.cause !== null || this.recentSeek(tMs)) {
      return "aborted";
    }
    // dash.js only abandons a fragment load on its own through the ABR
    // abandon rule, which re-requests the segment at a lower quality.
    return "abandoned";
  }

  private cancelReason(item: PendingDownload, tMs: number): string {
    if (item.cause === "abandon") {
      return "abr_abandon";
    }
    if (item.cause !== null) {
      return item.cause;
    }
    if (this.recentSeek(tMs)) {
      return "seek";
    }
    return "abr_abandon";
  }

  private finish(
    item: PendingDownload,
    tMs: number,
    status: DownloadStatus,
    extra: { transferredBytes: number | null; reason?: string },
  ): EmittedDownloadRecord {
    const entry = this.index.lookup(item.url);
    const total =
      typeof item.request.bytesTotal === "number" && item.request.bytesTotal > 0
        ? item.request.bytesTotal
        : null;
    const fromResponse =
      status === "completed" && extra.transferredBytes !== null
        ? extra.transferredBytes
        : null;
    const requestedBytes = entry ? entry.bytes : (total ?? fromResponse);
    const requestedBytesSource = entry
      ? "index"
      : requestedBytes !== null
        ? "response"
        : null;
    const elapsed = Math.max(0, tMs - item.requestStartMs);
    const record: EmittedDownloadRecord = {
      runId: this.runId,
      segmentId: item.segmentId,
      url: item.url,
      segmentNumber: item.segmentNumber,
      representationId: item.representationId,
      mediaType: item.mediaType,
      policyVersion: this.policyVersion,
      modelVersion: item.modelVersion,
      requestedBytes,
      requestedBytesSource,
      predictedMs: item.predictedMs,
      requestStartMs: item.requestStartMs,
      completionMs: tMs,
      durationMs: status === "completed" ? elapsed : null,
      elapsedMs: status === "completed" ? null : elapsed,
      transferredBytes: extra.transferredBytes,
      status,
      httpStatus: null,
    };
    if (extra.reason) {
      record.reason = extra.reason;
    }
    return record;
  }
}

function describeError(error: unknown): string {
  if (typeof error === "string") {
    return error;
  }
  if (error && typeof error === "object") {
    const candidate = error as { message?: unknown; code?: unknown };
    if (typeof candidate.message === "string" && candidate.message !== "") {
      return candidate.message;
    }
    if (candidate.code !== undefined) {
      return "error code " + String(candidate.code);
    }
  }
  return "download failed";
}
