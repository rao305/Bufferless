import type {
  PlaybackEventPhase,
  PlaybackEventRecord,
  PlaybackEventType,
  QualityInfo,
} from "./types.js";

export type PlaybackSignalType =
  | "play"
  | "playing"
  | "pause"
  | "seeking"
  | "seeked"
  | "waiting"
  | "ended"
  | "hidden"
  | "visible"
  | "reset";

export interface PlaybackSignal {
  type: PlaybackSignalType;
  tMs: number;
  mediaTimeS: number;
}

export type EmittedPlaybackEvent = Omit<PlaybackEventRecord, "kind" | "runId" | "seq">;

interface OpenInterval {
  startMs: number;
  fromMediaTimeS: number;
}

export interface PlaybackTrackerState {
  started: boolean;
  startupPending: boolean;
  paused: boolean;
  seeking: boolean;
  hidden: boolean;
  ended: boolean;
  rebuffering: boolean;
  playedDurationMs: number;
  currentQuality: QualityInfo | null;
}

/**
 * Turns raw media element and page visibility signals into startup, user pause,
 * seek, background, and rebuffer intervals.
 *
 * Rules:
 * - startup runs from the first play attempt until the first rendered frame.
 *   A pause or seek before the first frame cancels it instead of counting as a
 *   stall.
 * - A pause counts as a user pause unless the media ended.
 * - waiting or stalled while the viewer wants playback, after the first frame,
 *   and outside pauses, seeks, and hidden periods is a rebuffer.
 * - A rebuffer that is interrupted by a pause, seek, hidden tab, or end is
 *   closed with phase "cancel".
 */
export class PlaybackTracker {
  private started = false;
  private startupPending = false;
  private paused = true;
  private seeking = false;
  private hidden = false;
  private ended = false;

  private startup: OpenInterval | null = null;
  private userPause: OpenInterval | null = null;
  private seek: OpenInterval | null = null;
  private background: OpenInterval | null = null;
  private rebuffer: OpenInterval | null = null;

  private playedDurationMs = 0;
  private playingSinceMs: number | null = null;
  private currentQuality: QualityInfo | null = null;

  handle(signal: PlaybackSignal): EmittedPlaybackEvent[] {
    const events: EmittedPlaybackEvent[] = [];
    this.advancePlayedTime(signal.tMs);

    switch (signal.type) {
      case "play":
        this.onPlay(signal, events);
        break;
      case "playing":
        this.onPlaying(signal, events);
        break;
      case "pause":
        this.onPause(signal, events);
        break;
      case "seeking":
        this.onSeeking(signal, events);
        break;
      case "seeked":
        this.onSeeked(signal, events);
        break;
      case "waiting":
        this.onWaiting(signal, events);
        break;
      case "ended":
        this.onEnded(signal, events);
        break;
      case "hidden":
        this.onHidden(signal, events);
        break;
      case "visible":
        this.onVisible(signal, events);
        break;
      case "reset":
        this.onReset(signal, events);
        break;
    }

    this.updatePlayingClock(signal.tMs);
    return events;
  }

  setCurrentQuality(quality: QualityInfo | null): void {
    this.currentQuality = quality;
  }

  /** Played time so far, including the interval still in progress at tMs. */
  getPlayedDurationMs(tMs: number): number {
    if (this.playingSinceMs === null) {
      return this.playedDurationMs;
    }
    return this.playedDurationMs + Math.max(0, tMs - this.playingSinceMs);
  }

  getState(): PlaybackTrackerState {
    return {
      started: this.started,
      startupPending: this.startupPending,
      paused: this.paused,
      seeking: this.seeking,
      hidden: this.hidden,
      ended: this.ended,
      rebuffering: this.rebuffer !== null,
      playedDurationMs: this.playedDurationMs,
      currentQuality: this.currentQuality,
    };
  }

  private onPlay(signal: PlaybackSignal, events: EmittedPlaybackEvent[]): void {
    this.paused = false;
    this.ended = false;
    if (this.userPause) {
      this.close("user_pause", "end", this.userPause, signal, events);
      this.userPause = null;
    }
    if (!this.started && !this.startup) {
      this.startup = { startMs: signal.tMs, fromMediaTimeS: signal.mediaTimeS };
      this.startupPending = true;
      events.push(this.record("startup", "start", signal));
    }
  }

  private onPlaying(signal: PlaybackSignal, events: EmittedPlaybackEvent[]): void {
    this.paused = false;
    this.started = true;
    if (this.startup) {
      const attemptToFirstFrameMs = Math.max(0, signal.tMs - this.startup.startMs);
      this.close("startup", "end", this.startup, signal, events, {
        attemptToFirstFrameMs,
      });
      this.startup = null;
      this.startupPending = false;
      this.started = true;
    }
    if (this.rebuffer) {
      this.close("rebuffer", "end", this.rebuffer, signal, events);
      this.rebuffer = null;
    }
  }

  private onPause(signal: PlaybackSignal, events: EmittedPlaybackEvent[]): void {
    if (this.ended) {
      this.paused = true;
      return;
    }
    this.paused = true;
    if (this.rebuffer) {
      this.close("rebuffer", "cancel", this.rebuffer, signal, events, {
        reason: "user_pause",
      });
      this.rebuffer = null;
    }
    if (this.startup) {
      this.close("startup", "cancel", this.startup, signal, events, {
        reason: "user_pause",
      });
      this.startup = null;
    }
    // A pause fired while seeking belongs to the seek, not the viewer.
    if (!this.seeking && !this.userPause) {
      this.userPause = { startMs: signal.tMs, fromMediaTimeS: signal.mediaTimeS };
      events.push(this.record("user_pause", "start", signal));
    }
  }

  private onSeeking(signal: PlaybackSignal, events: EmittedPlaybackEvent[]): void {
    if (this.seek) {
      return;
    }
    if (this.rebuffer) {
      this.close("rebuffer", "cancel", this.rebuffer, signal, events, {
        reason: "seek",
      });
      this.rebuffer = null;
    }
    if (this.startup) {
      this.close("startup", "cancel", this.startup, signal, events, {
        reason: "seek",
      });
      this.startup = null;
    }
    this.seeking = true;
    this.seek = { startMs: signal.tMs, fromMediaTimeS: signal.mediaTimeS };
    const event = this.record("seek", "start", signal);
    event.fromMediaTimeS = signal.mediaTimeS;
    events.push(event);
  }

  private onSeeked(signal: PlaybackSignal, events: EmittedPlaybackEvent[]): void {
    if (!this.seek) {
      return;
    }
    const event = this.record("seek", "end", signal);
    event.durationMs = Math.max(0, signal.tMs - this.seek.startMs);
    event.fromMediaTimeS = this.seek.fromMediaTimeS;
    event.toMediaTimeS = signal.mediaTimeS;
    events.push(event);
    this.seek = null;
    this.seeking = false;
  }

  private onWaiting(signal: PlaybackSignal, events: EmittedPlaybackEvent[]): void {
    if (
      !this.started ||
      this.paused ||
      this.seeking ||
      this.hidden ||
      this.ended ||
      this.rebuffer
    ) {
      return;
    }
    this.rebuffer = { startMs: signal.tMs, fromMediaTimeS: signal.mediaTimeS };
    events.push(this.record("rebuffer", "start", signal));
  }

  private onEnded(signal: PlaybackSignal, events: EmittedPlaybackEvent[]): void {
    this.ended = true;
    this.paused = true;
    if (this.rebuffer) {
      this.close("rebuffer", "cancel", this.rebuffer, signal, events, {
        reason: "ended",
      });
      this.rebuffer = null;
    }
    if (this.startup) {
      this.close("startup", "cancel", this.startup, signal, events, {
        reason: "ended",
      });
      this.startup = null;
    }
  }

  private onHidden(signal: PlaybackSignal, events: EmittedPlaybackEvent[]): void {
    if (this.hidden) {
      return;
    }
    this.hidden = true;
    if (this.rebuffer) {
      this.close("rebuffer", "cancel", this.rebuffer, signal, events, {
        reason: "background",
      });
      this.rebuffer = null;
    }
    this.background = { startMs: signal.tMs, fromMediaTimeS: signal.mediaTimeS };
    events.push(this.record("background", "start", signal));
  }

  private onVisible(signal: PlaybackSignal, events: EmittedPlaybackEvent[]): void {
    if (!this.hidden) {
      return;
    }
    this.hidden = false;
    if (this.background) {
      this.close("background", "end", this.background, signal, events);
      this.background = null;
    }
  }

  /** The source changed or was torn down. Close anything still open. */
  private onReset(signal: PlaybackSignal, events: EmittedPlaybackEvent[]): void {
    const reason = "source_change";
    if (this.rebuffer) {
      this.close("rebuffer", "cancel", this.rebuffer, signal, events, { reason });
      this.rebuffer = null;
    }
    if (this.startup) {
      this.close("startup", "cancel", this.startup, signal, events, { reason });
      this.startup = null;
    }
    if (this.seek) {
      this.close("seek", "cancel", this.seek, signal, events, { reason });
      this.seek = null;
    }
    if (this.userPause) {
      this.close("user_pause", "cancel", this.userPause, signal, events, { reason });
      this.userPause = null;
    }
    this.started = false;
    this.startupPending = false;
    this.seeking = false;
    this.ended = false;
    this.paused = true;
  }

  private advancePlayedTime(tMs: number): void {
    if (this.playingSinceMs !== null) {
      this.playedDurationMs += Math.max(0, tMs - this.playingSinceMs);
      this.playingSinceMs = null;
    }
  }

  private updatePlayingClock(tMs: number): void {
    const playing =
      this.started &&
      !this.paused &&
      !this.seeking &&
      !this.ended &&
      this.rebuffer === null;
    this.playingSinceMs = playing ? tMs : null;
  }

  private record(
    type: PlaybackEventType,
    phase: PlaybackEventPhase,
    signal: PlaybackSignal,
  ): EmittedPlaybackEvent {
    return { type, phase, tMs: signal.tMs, mediaTimeS: signal.mediaTimeS };
  }

  private close(
    type: PlaybackEventType,
    phase: PlaybackEventPhase,
    interval: OpenInterval,
    signal: PlaybackSignal,
    events: EmittedPlaybackEvent[],
    extra: Partial<EmittedPlaybackEvent> = {},
  ): void {
    const event = this.record(type, phase, signal);
    event.durationMs = Math.max(0, signal.tMs - interval.startMs);
    events.push({ ...event, ...extra });
  }
}
