import { describe, expect, it } from "vitest";

import {
  createLocalStorageSink,
  SessionRecorder,
  STORAGE_KEY_PREFIX,
  type StorageLike,
} from "../src/instrumentation/session-log.js";
import { STOCK_POLICY_VERSION } from "../src/instrumentation/types.js";

class MemoryStorage implements StorageLike {
  private data = new Map<string, string>();
  failWith: Error | null = null;

  get length(): number {
    return this.data.size;
  }

  key(i: number): string | null {
    return [...this.data.keys()][i] ?? null;
  }

  setItem(key: string, value: string): void {
    if (this.failWith) {
      throw this.failWith;
    }
    this.data.set(key, value);
  }

  getItem(key: string): string | null {
    return this.data.get(key) ?? null;
  }

  removeItem(key: string): void {
    this.data.delete(key);
  }
}

function recorder(
  sinks: ConstructorParameters<typeof SessionRecorder>[0]["sinks"] = [],
) {
  return new SessionRecorder({
    runId: "run-1",
    startedAtIso: "2026-12-18T00:00:00.000Z",
    policyVersion: STOCK_POLICY_VERSION,
    sinks,
  });
}

describe("session log", () => {
  it("keeps records in order and exports JSON and JSONL", () => {
    const log = recorder();
    log.add({
      kind: "playback",
      runId: "run-1",
      type: "startup",
      phase: "start",
      tMs: 0,
      mediaTimeS: 0,
    });
    log.add({
      kind: "playback",
      runId: "run-1",
      type: "startup",
      phase: "end",
      tMs: 420,
      mediaTimeS: 0,
      durationMs: 420,
      attemptToFirstFrameMs: 420,
    });
    log.add({
      kind: "playback",
      runId: "run-1",
      type: "rebuffer",
      phase: "start",
      tMs: 2000,
      mediaTimeS: 1.5,
    });
    log.add({
      kind: "playback",
      runId: "run-1",
      type: "rebuffer",
      phase: "end",
      tMs: 2600,
      mediaTimeS: 1.5,
      durationMs: 600,
    });

    const exported = JSON.parse(log.toJSON());
    expect(exported.runId).toBe("run-1");
    expect(exported.records.map((r: { seq: number }) => r.seq)).toEqual([0, 1, 2, 3]);
    expect(exported.summary).toMatchObject({
      attemptToFirstFrameMs: 420,
      rebufferCount: 1,
      rebufferDurationMs: 600,
    });
    expect(exported.modelVersion).toBeNull();

    const lines = log.toJSONL().trim().split("\n");
    expect(lines).toHaveLength(5);
    expect(JSON.parse(lines[0]!).kind).toBe("session");
  });

  it("writes to localStorage under the run id", () => {
    const storage = new MemoryStorage();
    const log = recorder([createLocalStorageSink(storage, "run-1")]);
    log.add({
      kind: "source_change",
      runId: "run-1",
      tMs: 0,
      source: "dash",
      policyVersion: STOCK_POLICY_VERSION,
    });
    const saved = storage.getItem(STORAGE_KEY_PREFIX + "run-1");
    expect(saved).not.toBeNull();
    expect(JSON.parse(saved!).records).toHaveLength(1);
  });

  it("keeps recording when the sink throws a quota error", () => {
    const storage = new MemoryStorage();
    storage.failWith = new Error("QuotaExceededError");
    const log = recorder([
      createLocalStorageSink(storage, "run-1"),
      {
        write() {
          throw new Error("sink unavailable");
        },
      },
    ]);
    expect(() => {
      for (let i = 0; i < 3; i += 1) {
        log.add({
          kind: "playback",
          runId: "run-1",
          type: "seek",
          phase: "start",
          tMs: i,
          mediaTimeS: i,
        });
      }
    }).not.toThrow();
    expect(log.getRecords()).toHaveLength(3);
    expect(log.getSinkErrorCount()).toBe(6);
  });

  it("drops older saved runs to limit storage use", () => {
    const storage = new MemoryStorage();
    for (let i = 0; i < 6; i += 1) {
      storage.setItem(
        STORAGE_KEY_PREFIX + "old-" + i,
        JSON.stringify({ startedAtIso: "2026-12-0" + (i + 1) + "T00:00:00.000Z" }),
      );
    }
    const sink = createLocalStorageSink(storage, "new", 5);
    sink.write("{}");
    expect(storage.length).toBe(5);
    expect(storage.getItem(STORAGE_KEY_PREFIX + "old-0")).toBeNull();
    expect(storage.getItem(STORAGE_KEY_PREFIX + "old-1")).toBeNull();
    expect(storage.getItem(STORAGE_KEY_PREFIX + "new")).toBe("{}");
  });
});
