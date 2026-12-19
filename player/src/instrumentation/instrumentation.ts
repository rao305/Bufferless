import { DownloadTracker, type FragmentRequestLike } from "./download-tracker.js";
import { PlaybackTracker, type PlaybackSignalType } from "./playback-tracker.js";
import { SegmentIndex } from "./segment-index.js";
import {
  createLocalStorageSink,
  SessionRecorder,
  type LogSink,
  type StorageLike,
} from "./session-log.js";
import type { ControllerDecision } from "../policy/controller.js";
import type { PolicyConfigRecord } from "../policy/dash-adapter.js";
import type { DownloadPredictionProvider } from "./download-tracker.js";
import {
  PROGRESSIVE_POLICY_VERSION,
  STOCK_POLICY_VERSION,
  type DownloadRecord,
  type QualityInfo,
  type SessionLog,
} from "./types.js";

/** Subset of the dash.js player used for instrumentation. */
export interface InstrumentableDashPlayer {
  on(type: string, listener: (event: unknown) => void): void;
  off?(type: string, listener: (event: unknown) => void): void;
}

export interface BufferlessLogApi {
  runId: string;
  getLog(): SessionLog;
  toJSON(): string;
  toJSONL(): string;
  getSinkErrorCount(): number;
}

export interface InstrumentationOptions {
  video: HTMLVideoElement;
  document?: Document;
  window?: Window;
  runId?: string;
  now?: () => number;
  /** URL of segments.json. When omitted or unreachable, sizes come from responses. */
  segmentIndexUrl?: string;
  fetchIndex?: (url: string) => Promise<unknown>;
  storage?: StorageLike | null;
  sinks?: LogSink[];
  persistToLocalStorage?: boolean;
  onQualityDecision?: (decision: ControllerDecision) => void;
  onDownloadRecord?: (record: DownloadRecord) => void;
}

interface RepresentationLike {
  id?: string;
  height?: number;
  bandwidth?: number;
  bitrateInKbit?: number;
}

export function createRunId(): string {
  const cryptoObj = globalThis.crypto as Crypto | undefined;
  if (cryptoObj && typeof cryptoObj.randomUUID === "function") {
    return cryptoObj.randomUUID();
  }
  return Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 10);
}

function qualityFromRepresentation(
  rep: RepresentationLike | null | undefined,
): QualityInfo | null {
  if (!rep) {
    return null;
  }
  const bitrateBps =
    typeof rep.bandwidth === "number"
      ? rep.bandwidth
      : typeof rep.bitrateInKbit === "number"
        ? rep.bitrateInKbit * 1000
        : null;
  return {
    representationId: typeof rep.id === "string" ? rep.id : null,
    height: typeof rep.height === "number" ? rep.height : null,
    bitrateBps,
  };
}

/**
 * Records playback and download events for one watch session.
 *
 * It only listens: media element events, page visibility, and dash.js events.
 * It never changes player settings or quality decisions.
 */
export class PlaybackInstrumentation {
  readonly runId: string;
  readonly recorder: SessionRecorder;
  private readonly video: HTMLVideoElement;
  private readonly doc: Document;
  private readonly win: Window;
  private readonly now: () => number;
  private readonly playback = new PlaybackTracker();
  private readonly downloads: DownloadTracker;
  private source: "dash" | "progressive" = "dash";
  private dashPlayers = new Set<InstrumentableDashPlayer>();
  private lastVideoQuality: QualityInfo | null = null;
  private changingSource = false;
  private lastMediaTimeS = 0;
  private resumeSeekPending = false;
  private loadedOnce = false;
  private detachFns: Array<() => void> = [];
  private dashPolicyVersion = STOCK_POLICY_VERSION;
  private dashModelVersion: string | null = null;
  private readonly onQualityDecisionCb:
    ((decision: ControllerDecision) => void) | undefined;
  private readonly onDownloadRecordCb: ((record: DownloadRecord) => void) | undefined;

  constructor(options: InstrumentationOptions) {
    this.video = options.video;
    this.doc = options.document ?? document;
    this.win = options.window ?? window;
    this.now = options.now ?? (() => this.win.performance.now());
    this.runId = options.runId ?? createRunId();
    this.onQualityDecisionCb = options.onQualityDecision;
    this.onDownloadRecordCb = options.onDownloadRecord;

    const sinks = [...(options.sinks ?? [])];
    if (options.persistToLocalStorage !== false) {
      const storage =
        options.storage === undefined ? safeLocalStorage(this.win) : options.storage;
      if (storage) {
        sinks.push(createLocalStorageSink(storage, this.runId));
      }
    }

    this.recorder = new SessionRecorder({
      runId: this.runId,
      startedAtIso: new Date().toISOString(),
      policyVersion: STOCK_POLICY_VERSION,
      modelVersion: null,
      sinks,
    });
    this.recorder.setPlayedDurationProvider(() =>
      this.playback.getPlayedDurationMs(this.now()),
    );
    this.downloads = new DownloadTracker({
      runId: this.runId,
      policyVersion: STOCK_POLICY_VERSION,
      modelVersion: null,
    });

    this.attachMediaEvents();
    this.loadSegmentIndex(options);
    this.exposeApi();
  }

  /**
   * Called before the player tears down its source. The pause and load events
   * that teardown fires are not viewer actions, so they are ignored until the
   * next source is loaded.
   */
  onSourceChanging(): void {
    this.changingSource = true;
  }

  /** Called when the watch page loads or switches a source. */
  onSourceLoaded(source: "dash" | "progressive"): void {
    const tMs = this.now();
    if (this.loadedOnce) {
      this.signal("reset", tMs);
      for (const record of this.downloads.closeOpenRequests(tMs, "source_change")) {
        this.recorder.add({ kind: "download", ...record });
      }
    }
    if (this.loadedOnce && this.lastMediaTimeS > 0) {
      this.resumeSeekPending = true;
    }
    this.loadedOnce = true;
    this.changingSource = false;
    this.source = source;
    const policyVersion =
      source === "dash" ? this.dashPolicyVersion : PROGRESSIVE_POLICY_VERSION;
    const modelVersion = source === "dash" ? this.dashModelVersion : null;
    this.recorder.setPolicyVersion(policyVersion);
    this.recorder.setModelVersion(modelVersion);
    this.downloads.setPolicyVersion(policyVersion);
    this.downloads.setModelVersion(modelVersion);
    this.lastVideoQuality = null;
    this.recorder.add({
      kind: "source_change",
      runId: this.runId,
      tMs,
      source,
      policyVersion,
    });
  }

  /**
   * Sets the policy used for DASH playback and the rule configuration recorded
   * with the log. Called by the policy adapter before the source loads.
   */
  setDashPolicy(policyVersion: string, config: PolicyConfigRecord | null): void {
    this.dashPolicyVersion = policyVersion;
    this.dashModelVersion = config?.modelVersion ?? null;
    this.recorder.setPolicyConfig(config);
    if (this.source === "dash") {
      this.recorder.setModelVersion(this.dashModelVersion);
      this.downloads.setModelVersion(this.dashModelVersion);
      if (this.loadedOnce) {
        this.recorder.setPolicyVersion(policyVersion);
        this.downloads.setPolicyVersion(policyVersion);
      }
    }
  }

  setDownloadPredictionProvider(provider: DownloadPredictionProvider | null): void {
    this.downloads.setPredictionProvider(provider);
  }

  /** Records one decision of the Bufferless quality controller. */
  recordQualityDecision(decision: ControllerDecision): void {
    this.guard(() => {
      this.recorder.add({
        kind: "quality_decision",
        runId: this.runId,
        tMs: decision.tMs,
        mediaTimeS: decision.mediaTimeS,
        policyVersion: this.dashPolicyVersion,
        decisionIndex: decision.decisionIndex,
        nextSegmentNumber: decision.nextSegmentNumber,
        fromRepresentationId: decision.currentRepresentationId,
        chosenRepresentationId: decision.chosenRepresentationId,
        reason: decision.reason,
        predictedMs: decision.predictedMs,
        estimatorSource: decision.estimatorSource,
        modelVersion: decision.modelVersion,
        fallbackReason: decision.fallbackReason,
        safetyMarginS: decision.safetyMarginS,
        playableBufferS: decision.playableBufferS,
        availableTimeMs: decision.availableTimeMs,
        historyCount: decision.historyCount,
        tiers: decision.tiers.map((tier) => ({ ...tier })),
      });
      this.onQualityDecisionCb?.(decision);
    });
  }

  attachDashPlayer(player: InstrumentableDashPlayer): void {
    if (this.dashPlayers.has(player)) {
      return;
    }
    this.dashPlayers.add(player);
    player.on("fragmentLoadingStarted", (event) =>
      this.guard(() => {
        const request = (event as { request?: FragmentRequestLike }).request;
        if (request) {
          this.downloads.onRequestStarted(request, this.now());
        }
      }),
    );
    player.on("fragmentLoadingCompleted", (event) =>
      this.guard(() => {
        const record = this.downloads.onRequestCompleted(
          event as Parameters<DownloadTracker["onRequestCompleted"]>[0],
          this.now(),
        );
        if (record) {
          const stored = this.recorder.add({
            kind: "download",
            ...record,
          }) as DownloadRecord;
          this.onDownloadRecordCb?.(stored);
        }
      }),
    );
    player.on("fragmentLoadingAbandoned", (event) =>
      this.guard(() => {
        const record = this.downloads.onRequestAbandoned(
          event as Parameters<DownloadTracker["onRequestAbandoned"]>[0],
          this.now(),
        );
        if (record) {
          this.recorder.add({ kind: "download", ...record });
        }
      }),
    );
    player.on("qualityChangeRequested", (event) =>
      this.guard(() => {
        this.downloads.onQualityChangeRequested((event as { reason?: unknown }).reason);
      }),
    );
    player.on("qualityChangeRendered", (event) =>
      this.guard(() => this.onQualityRendered(event)),
    );
  }

  getApi(): BufferlessLogApi {
    return {
      runId: this.runId,
      getLog: () => this.recorder.toLog(),
      toJSON: () => this.recorder.toJSON(),
      toJSONL: () => this.recorder.toJSONL(),
      getSinkErrorCount: () => this.recorder.getSinkErrorCount(),
    };
  }

  /** Closes open requests, for example when the page is unloaded. */
  flush(cause: "page_unload" | "source_change" = "page_unload"): void {
    this.guard(() => {
      for (const record of this.downloads.closeOpenRequests(this.now(), cause)) {
        this.recorder.add({ kind: "download", ...record });
      }
    });
  }

  private onQualityRendered(event: unknown): void {
    const e = event as {
      mediaType?: string;
      oldRepresentation?: RepresentationLike | null;
      newRepresentation?: RepresentationLike | null;
    };
    const to = qualityFromRepresentation(e.newRepresentation);
    if (!to) {
      return;
    }
    const mediaType = e.mediaType === "audio" ? "audio" : "video";
    const from = qualityFromRepresentation(e.oldRepresentation);
    this.recorder.add({
      kind: "quality_change",
      runId: this.runId,
      tMs: this.now(),
      mediaTimeS: this.video.currentTime,
      mediaType,
      from,
      to,
    });
    if (mediaType === "video") {
      this.noteVideoQuality(to);
    }
  }

  private noteVideoQuality(quality: QualityInfo): void {
    const previous = this.lastVideoQuality;
    const changed =
      !previous ||
      previous.representationId !== quality.representationId ||
      previous.height !== quality.height;
    this.lastVideoQuality = quality;
    this.playback.setCurrentQuality(quality);
    this.recorder.setCurrentQuality(quality);
    if (changed) {
      this.recorder.add({
        kind: "quality_sample",
        runId: this.runId,
        tMs: this.now(),
        mediaTimeS: this.video.currentTime,
        quality,
      });
    }
  }

  private attachMediaEvents(): void {
    const map: Array<[string, PlaybackSignalType]> = [
      ["play", "play"],
      ["playing", "playing"],
      ["seeking", "seeking"],
      ["seeked", "seeked"],
      ["waiting", "waiting"],
      ["ended", "ended"],
    ];
    for (const [domEvent, signal] of map) {
      this.listen(this.video, domEvent, () => {
        const tMs = this.now();
        if (signal === "seeking") {
          this.downloads.onSeek(tMs);
        }
        // The seeking event fires after currentTime already moved to the
        // target, so the seek starts from the last time seen before it.
        const mediaTimeS =
          signal === "seeking" ? this.lastMediaTimeS : this.video.currentTime;
        const before = this.playbackEvents();
        this.signal(signal, tMs, mediaTimeS);
        if (signal === "seeked") {
          this.lastMediaTimeS = this.video.currentTime;
        }
        if (this.resumeSeekPending) {
          if (signal === "seeking") {
            this.resumeSeekPending = false;
            this.markLastSeekAsResume(before);
          } else if (signal === "playing") {
            // Playback resumed without a seek, so the next seek is the viewer's.
            this.resumeSeekPending = false;
          }
        }
      });
    }
    this.listen(this.video, "pause", () => {
      const tMs = this.now();
      const duration = this.video.duration;
      const atEnd =
        this.video.ended ||
        (Number.isFinite(duration) &&
          duration > 0 &&
          this.video.currentTime >= duration - 0.25);
      if (atEnd) {
        this.signal("ended", tMs);
        return;
      }
      this.signal("pause", tMs);
    });
    this.listen(this.video, "timeupdate", () => {
      // Teardown resets currentTime to 0; keep the position from before it.
      if (!this.video.seeking && !this.changingSource && !this.resumeSeekPending) {
        this.lastMediaTimeS = this.video.currentTime;
      }
    });
    this.listen(this.video, "loadedmetadata", () => {
      if (this.source === "progressive" && this.video.videoHeight > 0) {
        this.noteVideoQuality({
          representationId: null,
          height: this.video.videoHeight,
          bitrateBps: null,
        });
      }
    });
    this.listen(this.doc, "visibilitychange", () => {
      this.signal(this.doc.hidden ? "hidden" : "visible", this.now());
    });
    this.listen(this.win, "pagehide", () => this.flush("page_unload"));
  }

  private listen(target: EventTarget, type: string, listener: () => void): void {
    const wrapped = (): void => this.guard(listener);
    target.addEventListener(type, wrapped);
    this.detachFns.push(() => target.removeEventListener(type, wrapped));
  }

  private playbackEvents(): number {
    return this.recorder.getRecords().length;
  }

  /** Tags the seek the player makes to restore the position after a source switch. */
  private markLastSeekAsResume(fromIndex: number): void {
    const records = this.recorder.getRecords();
    for (let i = records.length - 1; i >= fromIndex; i -= 1) {
      const record = records[i]!;
      if (
        record.kind === "playback" &&
        record.type === "seek" &&
        record.phase === "start"
      ) {
        record.reason = "source_change";
      }
    }
  }

  private signal(type: PlaybackSignalType, tMs: number, mediaTimeS?: number): void {
    if (
      this.changingSource &&
      type !== "reset" &&
      type !== "hidden" &&
      type !== "visible"
    ) {
      return;
    }
    const events = this.playback.handle({
      type,
      tMs,
      mediaTimeS: mediaTimeS ?? this.video.currentTime,
    });
    for (const event of events) {
      this.recorder.add({ kind: "playback", runId: this.runId, ...event });
    }
  }

  private loadSegmentIndex(options: InstrumentationOptions): void {
    const indexUrl = options.segmentIndexUrl;
    if (!indexUrl) {
      return;
    }
    let started = false;
    const startLoad = () => {
      if (started) {
        return;
      }
      started = true;
      this.video.removeEventListener("playing", onPlaying);
      this.video.removeEventListener("timeupdate", onTimeUpdate);
      const fetcher =
        options.fetchIndex ??
        (async (url: string) => {
          const response = await fetch(url);
          if (!response.ok) {
            throw new Error("segments.json request failed: " + response.status);
          }
          return response.json() as Promise<unknown>;
        });
      fetcher(indexUrl)
        .then((data) => {
          const index = SegmentIndex.fromJson(data);
          this.downloads.setSegmentIndex(index);
          this.recorder.backfillSegmentIndex((segmentId) => index.lookup(segmentId));
        })
        .catch(() => {
          // Without the index, sizes fall back to the response size.
        });
    };
    const onPlaying = () => startLoad();
    const onTimeUpdate = () => {
      if (this.video.currentTime > 0) {
        startLoad();
      }
    };
    if (
      this.video.readyState >= 2 &&
      !this.video.paused &&
      this.video.currentTime > 0
    ) {
      startLoad();
      return;
    }
    this.video.addEventListener("playing", onPlaying);
    this.video.addEventListener("timeupdate", onTimeUpdate);
    this.detachFns.push(() => {
      this.video.removeEventListener("playing", onPlaying);
      this.video.removeEventListener("timeupdate", onTimeUpdate);
    });
  }

  private exposeApi(): void {
    try {
      (this.win as Window & { __bufferlessLog?: BufferlessLogApi }).__bufferlessLog =
        this.getApi();
    } catch {
      // Read-only window properties should not break playback.
    }
  }

  /** Instrumentation errors are swallowed so playback is never affected. */
  private guard(fn: () => void): void {
    try {
      fn();
    } catch {
      // Ignore logging failures.
    }
  }
}

function safeLocalStorage(win: Window): StorageLike | null {
  try {
    return win.localStorage;
  } catch {
    return null;
  }
}
