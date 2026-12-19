import type { CatalogClip } from "./catalog.js";
import { joinMediaUrl } from "./catalog.js";
import {
  bufferedAhead,
  formatBufferedSeconds,
  formatQuality,
  UNKNOWN_QUALITY,
} from "./format.js";
import { decideMode, modeLabel, sourceForMode, type PlaybackMode } from "./modes.js";

/** The subset of dash.js MediaPlayerClass used by the watch page. */
export interface DashPlayerLike {
  initialize(
    view: HTMLVideoElement,
    source: string,
    autoPlay: boolean,
    startTime?: number,
  ): void;
  updateSettings?(settings: object): void;
  on(type: string, listener: (event: unknown) => void): void;
  getCurrentRepresentationForType(
    type: "video",
  ): { height?: number; bandwidth?: number } | null;
  destroy(): void;
}

export type DashPlayerFactory = () => DashPlayerLike;

export interface PlaybackSnapshot {
  mode: PlaybackMode;
  modeLabel: string;
  source: "dash" | "progressive";
  forcedStandard: boolean;
  quality: string;
  bufferedSeconds: number;
  bufferedLabel: string;
}

export interface PlaybackControllerOptions {
  video: HTMLVideoElement;
  clip: CatalogClip;
  mediaBaseUrl: string;
  adaptiveSupported: boolean;
  fallbackModeLabel?: string;
  createDashPlayer: DashPlayerFactory;
  onChange?: (snapshot: PlaybackSnapshot) => void;
  onError?: (message: string) => void;
  /** Called with each dash.js player right after it is created. */
  onDashPlayerCreated?: (player: DashPlayerLike) => void;
  /** Called before the current source is torn down to load another one. */
  onSourceChanging?: () => void;
  /** Called after a source has been loaded. */
  onSourceLoaded?: (source: "dash" | "progressive") => void;
}

interface ResumeState {
  time: number;
  playing: boolean;
}

export class PlaybackController {
  private readonly video: HTMLVideoElement;
  private readonly clip: CatalogClip;
  private readonly mediaBaseUrl: string;
  private readonly adaptiveSupported: boolean;
  private readonly fallbackModeLabel: string | undefined;
  private readonly createDashPlayer: DashPlayerFactory;
  private readonly onChange: ((snapshot: PlaybackSnapshot) => void) | undefined;
  private readonly onError: ((message: string) => void) | undefined;
  private readonly onDashPlayerCreated: ((player: DashPlayerLike) => void) | undefined;
  private readonly onSourceChanging: (() => void) | undefined;
  private readonly onSourceLoaded:
    ((source: "dash" | "progressive") => void) | undefined;

  private dash: DashPlayerLike | null = null;
  private mode: PlaybackMode = "auto";
  private forcedStandard = false;
  private pendingResume: ResumeState | null = null;
  private dashFailed = false;

  constructor(options: PlaybackControllerOptions) {
    this.video = options.video;
    this.clip = options.clip;
    this.mediaBaseUrl = options.mediaBaseUrl;
    this.adaptiveSupported = options.adaptiveSupported;
    this.fallbackModeLabel = options.fallbackModeLabel;
    this.createDashPlayer = options.createDashPlayer;
    this.onChange = options.onChange;
    this.onError = options.onError;
    this.onDashPlayerCreated = options.onDashPlayerCreated;
    this.onSourceChanging = options.onSourceChanging;
    this.onSourceLoaded = options.onSourceLoaded;

    this.video.addEventListener("loadedmetadata", () => this.applyPendingResume());
    this.video.addEventListener("timeupdate", () => this.emitChange());
    this.video.addEventListener("progress", () => this.emitChange());
    this.video.addEventListener("seeked", () => this.emitChange());
    this.video.addEventListener("error", () => {
      if (this.sourceKind() === "progressive") {
        this.onError?.("The video could not be loaded.");
      }
    });
  }

  get manifestUrl(): string {
    return joinMediaUrl(this.mediaBaseUrl, this.clip.manifestPath);
  }

  get progressiveUrl(): string {
    return joinMediaUrl(this.mediaBaseUrl, this.clip.progressivePath);
  }

  /** Loads the requested mode, or standard playback if adaptive is unsupported. */
  start(requested: PlaybackMode = "auto"): PlaybackSnapshot {
    return this.setMode(requested);
  }

  setMode(requested: PlaybackMode): PlaybackSnapshot {
    const decision = decideMode(requested, this.adaptiveSupported);
    const resume = this.captureResumeState();
    this.onSourceChanging?.();
    this.teardownSource();
    this.mode = decision.mode;
    this.forcedStandard = decision.forcedStandard;
    this.dashFailed = false;
    this.loadCurrentMode(resume);
    this.onSourceLoaded?.(this.sourceKind());
    return this.emitChange();
  }

  getMode(): PlaybackMode {
    return this.mode;
  }

  isAdaptiveSupported(): boolean {
    return this.adaptiveSupported;
  }

  sourceKind(): "dash" | "progressive" {
    return sourceForMode(this.mode);
  }

  snapshot(): PlaybackSnapshot {
    const bufferedSeconds = bufferedAhead(this.video.buffered, this.video.currentTime);
    return {
      mode: this.mode,
      modeLabel:
        this.forcedStandard && !this.adaptiveSupported && this.fallbackModeLabel
          ? this.fallbackModeLabel
          : modeLabel(this.mode),
      source: this.sourceKind(),
      forcedStandard: this.forcedStandard,
      quality: this.currentQuality(),
      bufferedSeconds,
      bufferedLabel: formatBufferedSeconds(bufferedSeconds),
    };
  }

  destroy(): void {
    this.teardownSource();
  }

  private currentQuality(): string {
    if (this.mode === "standard") {
      const height = this.video.videoHeight || this.clip.progressiveHeight;
      return formatQuality({ height });
    }
    if (!this.dash) {
      return UNKNOWN_QUALITY;
    }
    const representation = this.dash.getCurrentRepresentationForType("video");
    if (representation) {
      return formatQuality(representation);
    }
    if (this.video.videoHeight > 0) {
      return formatQuality({ height: this.video.videoHeight });
    }
    return UNKNOWN_QUALITY;
  }

  private captureResumeState(): ResumeState | null {
    if (
      this.dash === null &&
      !this.video.currentSrc &&
      !this.video.getAttribute("src")
    ) {
      return null;
    }
    return {
      time: this.video.currentTime,
      playing: !this.video.paused && !this.video.ended,
    };
  }

  private loadCurrentMode(resume: ResumeState | null): void {
    this.pendingResume =
      resume && resume.time > 0 ? resume : resume?.playing ? resume : null;
    if (this.mode === "auto") {
      const dash = this.createDashPlayer();
      this.dash = dash;
      dash.updateSettings?.({
        streaming: {
          retryAttempts: {
            MPD: 8,
            MediaSegment: 8,
            InitializationSegment: 8,
          },
          retryIntervals: {
            MPD: 1000,
            MediaSegment: 1000,
            InitializationSegment: 1000,
          },
        },
      });
      this.onDashPlayerCreated?.(dash);
      dash.on("qualityChangeRendered", () => this.emitChange());
      dash.on("streamInitialized", () => this.emitChange());
      dash.on("error", () => this.handleDashError());
      dash.initialize(
        this.video,
        this.manifestUrl,
        resume?.playing ?? false,
        resume && resume.time > 0 ? resume.time : undefined,
      );
      if (resume && resume.time > 0) {
        // dash.js seeks to the start time itself; no metadata hook needed.
        this.pendingResume = null;
      }
      return;
    }
    this.video.src = this.progressiveUrl;
    this.video.load();
    if (resume?.playing) {
      this.pendingResume = resume;
    }
  }

  private applyPendingResume(): void {
    const resume = this.pendingResume;
    if (!resume) {
      return;
    }
    this.pendingResume = null;
    if (resume.time > 0 && Number.isFinite(this.video.duration)) {
      this.video.currentTime = Math.min(resume.time, this.video.duration);
    }
    if (resume.playing) {
      void this.video.play().catch(() => undefined);
    }
  }

  private handleDashError(): void {
    if (this.mode !== "auto" || this.dashFailed) {
      return;
    }
    this.dashFailed = true;
    const resume = this.captureResumeState();
    this.onSourceChanging?.();
    this.teardownSource();
    this.mode = "standard";
    this.forcedStandard = true;
    this.loadCurrentMode(resume);
    this.onSourceLoaded?.(this.sourceKind());
    this.onError?.(
      "Adaptive playback failed, so the video switched to standard playback.",
    );
    this.emitChange();
  }

  private teardownSource(): void {
    if (this.dash) {
      this.dash.destroy();
      this.dash = null;
    }
    this.pendingResume = null;
    this.video.pause();
    this.video.removeAttribute("src");
    this.video.load();
  }

  private emitChange(): PlaybackSnapshot {
    const snapshot = this.snapshot();
    this.onChange?.(snapshot);
    return snapshot;
  }
}
