import type { Outage, RateSchedule } from "./scripts.js";

/** Smallest piece handed to one response at a time, in bytes. */
export const MIN_SLICE_BYTES = 512;
/** Largest piece handed to one response at a time, in bytes. */
export const MAX_SLICE_BYTES = 16 * 1024;
/** Target time one full round of slices should take at the current rate. */
const SLICE_TARGET_MS = 4;

export interface PacedStream {
  readonly id: number;
  /**
   * Sends up to maxBytes and returns how many bytes were accepted, which may be
   * fewer when the socket is backed up. Returning 0 pauses the stream until
   * resume() is called.
   */
  write(maxBytes: number): number;
  /** Called when the outage mode is "drop". The stream should close its connection. */
  drop(): void;
}

interface Entry {
  stream: PacedStream;
  paused: boolean;
}

/** Credit for the interval that just ended, using the rate in the middle of it. */
function accrued(
  schedule: RateSchedule,
  fromMs: number,
  toMs: number,
  elapsedMs: number,
): number {
  if (elapsedMs <= 0) {
    return 0;
  }
  const mid = (Math.max(0, fromMs) + Math.max(0, toMs)) / 2;
  if (schedule.outageAt(mid)) {
    return 0;
  }
  return (schedule.rateBytesPerSecondAt(mid) * elapsedMs) / 1000;
}

/**
 * One token bucket shared by every response in a run. Credit accrues at the
 * schedule's rate for the current trace time. Waiting responses are served
 * round-robin in small slices, so N concurrent responses each get about 1/N of
 * the link instead of each getting the full rate.
 */
export class SharedPacer {
  private tokens = 0;
  private lastTickMs: number;
  private lastTraceMs = 0;
  private entries: Entry[] = [];
  private cursor = 0;
  /** Bytes the stream at cursor has received during its current turn. */
  private turnBytes = 0;
  private dropped = new Set<number>();
  bytesReleased = 0;

  constructor(
    private schedule: RateSchedule | null,
    private readonly now: () => number,
  ) {
    this.lastTickMs = now();
  }

  get activeStreams(): number {
    return this.entries.length;
  }

  get availableTokens(): number {
    return this.tokens;
  }

  /** Switches to a new schedule and empties the bucket. */
  reset(schedule: RateSchedule | null): void {
    this.schedule = schedule;
    this.tokens = 0;
    this.dropped.clear();
    this.turnBytes = 0;
    this.lastTickMs = this.now();
    this.lastTraceMs = 0;
  }

  add(stream: PacedStream): void {
    if (!this.entries.some((entry) => entry.stream.id === stream.id)) {
      this.entries.push({ stream, paused: false });
    }
  }

  resume(id: number): void {
    const entry = this.entries.find((candidate) => candidate.stream.id === id);
    if (entry) {
      entry.paused = false;
    }
  }

  remove(id: number): void {
    const index = this.entries.findIndex((entry) => entry.stream.id === id);
    if (index >= 0) {
      this.entries.splice(index, 1);
      if (index === this.cursor) {
        this.turnBytes = 0;
      }
      if (index < this.cursor) {
        this.cursor -= 1;
      }
      if (this.cursor >= this.entries.length) {
        this.cursor = 0;
      }
    }
    this.dropped.delete(id);
  }

  private outage(): Outage | null {
    return this.schedule ? this.schedule.outageAt(this.traceMs) : null;
  }

  /** Trace time in ms, set by the owner before each tick. */
  traceMs = 0;

  /**
   * Adds credit for the time since the last tick and releases bytes.
   * traceMs is the trace clock at the end of the interval.
   */
  tick(traceMs: number, running: boolean): void {
    const nowMs = this.now();
    const elapsedMs = Math.max(0, nowMs - this.lastTickMs);
    this.lastTickMs = nowMs;
    const previousTraceMs = this.lastTraceMs;
    this.lastTraceMs = traceMs;
    this.traceMs = traceMs;

    if (!this.schedule || !running) {
      // No active run: pass traffic through without pacing.
      this.tokens = Number.POSITIVE_INFINITY;
      this.release(Number.POSITIVE_INFINITY);
      return;
    }

    const outage = this.outage();
    if (outage) {
      // Nothing accrues during an outage, so recovery does not start with a burst.
      this.tokens = 0;
      if (outage.mode === "drop") {
        for (const entry of [...this.entries]) {
          if (!this.dropped.has(entry.stream.id)) {
            this.dropped.add(entry.stream.id);
            entry.stream.drop();
          }
        }
      }
      return;
    }

    const rate = this.schedule.rateBytesPerSecondAt(traceMs);
    const added = accrued(this.schedule, previousTraceMs, traceMs, elapsedMs);
    const capacity = Math.max(
      MIN_SLICE_BYTES,
      (rate * this.schedule.script.burst_ms) / 1000,
    );
    if (Number.isFinite(this.tokens)) {
      this.tokens = Math.min(capacity, this.tokens + added);
    } else {
      this.tokens = capacity;
    }
    this.release(rate);
  }

  private sliceSize(rate: number): number {
    if (!Number.isFinite(rate)) {
      return MAX_SLICE_BYTES;
    }
    const active = Math.max(1, this.entries.length);
    const target = (rate * SLICE_TARGET_MS) / 1000 / active;
    return Math.floor(Math.min(MAX_SLICE_BYTES, Math.max(MIN_SLICE_BYTES, target)));
  }

  private release(rate: number): void {
    let guard = 0;
    while (this.tokens >= 1 && this.entries.length > 0 && guard < 100_000) {
      guard += 1;
      const runnable = this.entries.filter((entry) => !entry.paused);
      if (runnable.length === 0) {
        return;
      }
      if (this.cursor >= this.entries.length) {
        this.cursor = 0;
      }
      const entry = this.entries[this.cursor]!;
      if (entry.paused) {
        this.cursor = (this.cursor + 1) % this.entries.length;
        this.turnBytes = 0;
        continue;
      }
      const slice = this.sliceSize(rate);
      // The slice shrinks when another stream joins, so a turn that was
      // already long enough for the new slice ends here.
      if (this.turnBytes >= slice) {
        this.cursor = (this.cursor + 1) % this.entries.length;
        this.turnBytes = 0;
        continue;
      }
      // A stream keeps its turn until it has received a full slice, even when
      // the bucket runs dry partway through. Otherwise the next stream would
      // get the small remainder as its whole turn and the stream after it
      // would take the next full slice, which starves one of the streams.
      const allowed = Math.floor(Math.min(slice - this.turnBytes, this.tokens));
      if (allowed < 1) {
        return;
      }
      const written = entry.stream.write(allowed);
      if (written <= 0) {
        entry.paused = true;
        this.cursor = (this.cursor + 1) % this.entries.length;
        this.turnBytes = 0;
        continue;
      }
      this.tokens -= written;
      this.bytesReleased += written;
      this.turnBytes += written;
      if (this.turnBytes >= slice) {
        this.cursor = (this.cursor + 1) % this.entries.length;
        this.turnBytes = 0;
      }
    }
  }
}
