import type {
  DownloadRecord,
  DownloadStatus,
  LogRecord,
  PolicyConfig,
  QualityInfo,
  SessionLog,
  SessionSummary,
} from "./types.js";
import { LOG_SCHEMA_VERSION } from "./types.js";

/** Receives the serialized log after each record. May throw. */
export interface LogSink {
  write(serialized: string): void;
}

export interface StorageLike {
  setItem(key: string, value: string): void;
  getItem(key: string): string | null;
  removeItem(key: string): void;
}

export const STORAGE_KEY_PREFIX = "bufferless.log.";

/** Keeps only the most recent runs so localStorage does not fill up. */
export function createLocalStorageSink(
  storage: StorageLike,
  runId: string,
  keepRuns = 5,
): LogSink {
  const key = STORAGE_KEY_PREFIX + runId;
  let registered = false;
  return {
    write(serialized: string): void {
      if (!registered) {
        pruneOldRuns(storage, keepRuns - 1);
        registered = true;
      }
      storage.setItem(key, serialized);
    },
  };
}

function pruneOldRuns(storage: StorageLike, keep: number): void {
  const keys: string[] = [];
  const length = (storage as StorageLike & { length?: number }).length;
  const keyFn = (storage as StorageLike & { key?: (i: number) => string | null }).key;
  if (typeof length !== "number" || typeof keyFn !== "function") {
    return;
  }
  for (let i = 0; i < length; i += 1) {
    const candidate = keyFn.call(storage, i);
    if (candidate && candidate.startsWith(STORAGE_KEY_PREFIX)) {
      keys.push(candidate);
    }
  }
  const withTime = keys.map((k) => {
    let started: number;
    try {
      const parsed = JSON.parse(storage.getItem(k) ?? "{}") as {
        startedAtIso?: string;
      };
      started = parsed.startedAtIso ? Date.parse(parsed.startedAtIso) || 0 : 0;
    } catch {
      started = 0;
    }
    return { key: k, started };
  });
  withTime.sort((a, b) => b.started - a.started);
  for (const entry of withTime.slice(Math.max(0, keep))) {
    storage.removeItem(entry.key);
  }
}

export interface SessionRecorderOptions {
  runId: string;
  startedAtIso: string;
  policyVersion: string;
  modelVersion?: string | null;
  sinks?: LogSink[];
}

type NewRecord = LogRecord extends infer R
  ? R extends LogRecord
    ? Omit<R, "seq">
    : never
  : never;

/**
 * In-memory session log. Sink failures are counted and otherwise ignored so
 * logging can never interrupt playback.
 */
export class SessionRecorder {
  readonly runId: string;
  private readonly startedAtIso: string;
  private policyVersion: string;
  private modelVersion: string | null;
  private policyConfig: PolicyConfig | null = null;
  private readonly sinks: LogSink[];
  private records: LogRecord[] = [];
  private seq = 0;
  private sinkErrors = 0;
  private currentQuality: QualityInfo | null = null;
  private playedDuration: () => number = () => 0;

  constructor(options: SessionRecorderOptions) {
    this.runId = options.runId;
    this.startedAtIso = options.startedAtIso;
    this.policyVersion = options.policyVersion;
    this.modelVersion = options.modelVersion ?? null;
    this.sinks = [...(options.sinks ?? [])];
  }

  addSink(sink: LogSink): void {
    this.sinks.push(sink);
  }

  setPolicyConfig(config: PolicyConfig | null): void {
    this.policyConfig = config;
    this.persist();
  }

  setPolicyVersion(policyVersion: string): void {
    this.policyVersion = policyVersion;
  }

  backfillSegmentIndex(
    lookup: (segmentId: string) => {
      bytes: number;
      representationId: string;
      segmentNumber: number | null;
    } | null,
  ): void {
    for (const record of this.records) {
      if (record.kind !== "download") {
        continue;
      }
      const entry = lookup(record.segmentId);
      if (!entry) {
        continue;
      }
      if (record.representationId === null) {
        record.representationId = entry.representationId;
      }
      if (record.segmentNumber === null && entry.segmentNumber !== null) {
        record.segmentNumber = entry.segmentNumber;
      }
      if (record.requestedBytesSource !== "index" && entry.bytes > 0) {
        record.requestedBytes = entry.bytes;
        record.requestedBytesSource = "index";
      }
    }
  }

  setModelVersion(modelVersion: string | null): void {
    this.modelVersion = modelVersion;
  }

  setCurrentQuality(quality: QualityInfo | null): void {
    this.currentQuality = quality;
  }

  setPlayedDurationProvider(provider: () => number): void {
    this.playedDuration = provider;
  }

  add(record: NewRecord): LogRecord {
    const stored = { ...record, seq: this.seq } as LogRecord;
    this.seq += 1;
    this.records.push(stored);
    this.persist();
    return stored;
  }

  getRecords(): readonly LogRecord[] {
    return this.records;
  }

  getSinkErrorCount(): number {
    return this.sinkErrors;
  }

  toLog(): SessionLog {
    return {
      schemaVersion: LOG_SCHEMA_VERSION,
      runId: this.runId,
      startedAtIso: this.startedAtIso,
      policyVersion: this.policyVersion,
      modelVersion: this.modelVersion,
      policyConfig: this.policyConfig ? structuredClone(this.policyConfig) : null,
      records: this.records.map((record) => ({ ...record })),
      summary: this.summarize(),
    };
  }

  toJSON(): string {
    return JSON.stringify(this.toLog(), null, 2);
  }

  toJSONL(): string {
    const header = {
      kind: "session",
      schemaVersion: LOG_SCHEMA_VERSION,
      runId: this.runId,
      startedAtIso: this.startedAtIso,
      policyVersion: this.policyVersion,
      modelVersion: this.modelVersion,
      policyConfig: this.policyConfig,
    };
    return (
      [header, ...this.records].map((entry) => JSON.stringify(entry)).join("\n") + "\n"
    );
  }

  summarize(): SessionSummary {
    const summary: SessionSummary = {
      attemptToFirstFrameMs: null,
      playedDurationMs: safeNumber(this.playedDuration),
      rebufferCount: 0,
      rebufferDurationMs: 0,
      userPauseCount: 0,
      seekCount: 0,
      backgroundCount: 0,
      currentQuality: this.currentQuality,
      downloads: { completed: 0, failed: 0, aborted: 0, abandoned: 0 },
    };
    for (const record of this.records) {
      if (record.kind === "playback") {
        if (record.type === "startup" && record.phase === "end") {
          summary.attemptToFirstFrameMs ??= record.attemptToFirstFrameMs ?? null;
        } else if (record.type === "rebuffer" && record.phase === "start") {
          summary.rebufferCount += 1;
        } else if (record.type === "rebuffer" && record.phase !== "start") {
          summary.rebufferDurationMs += record.durationMs ?? 0;
        } else if (record.type === "user_pause" && record.phase === "start") {
          summary.userPauseCount += 1;
        } else if (
          record.type === "seek" &&
          record.phase === "start" &&
          record.reason !== "source_change"
        ) {
          summary.seekCount += 1;
        } else if (record.type === "background" && record.phase === "start") {
          summary.backgroundCount += 1;
        }
      } else if (record.kind === "download") {
        const status: DownloadStatus = (record as DownloadRecord).status;
        summary.downloads[status] += 1;
      }
    }
    return summary;
  }

  private persist(): void {
    if (this.sinks.length === 0) {
      return;
    }
    let serialized: string | null = null;
    for (const sink of this.sinks) {
      try {
        serialized ??= JSON.stringify(this.toLog());
        sink.write(serialized);
      } catch {
        this.sinkErrors += 1;
      }
    }
  }
}

function safeNumber(provider: () => number): number {
  try {
    const value = provider();
    return Number.isFinite(value) ? value : 0;
  } catch {
    return 0;
  }
}
