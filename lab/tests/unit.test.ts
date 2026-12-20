import { mkdtemp, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { SharedPacer, type PacedStream } from "../src/pacer.js";
import { defaultScriptsDir, loadScripts } from "../src/server.js";
import {
  REQUIRED_SCRIPT_NAMES,
  RateSchedule,
  ScriptValidationError,
  parseScript,
  type NetworkScript,
} from "../src/scripts.js";

function base(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    schema_version: 1,
    name: "example",
    version: "1.0.0",
    description: "Example script.",
    default_seed: 1,
    segments: [{ duration_ms: 10000, from_kbps: 2000, to_kbps: 2000 }],
    ...overrides,
  };
}

function script(overrides: Record<string, unknown> = {}): NetworkScript {
  return parseScript(base(overrides));
}

describe("script parsing", () => {
  it("loads and validates every shipped script", async () => {
    const scripts = await loadScripts(defaultScriptsDir());
    const names = scripts.map((s) => s.name);
    for (const required of REQUIRED_SCRIPT_NAMES) {
      expect(names).toContain(required);
    }
    for (const s of scripts) {
      expect(s.schema_version).toBe(1);
      expect(s.version).toMatch(/^\d+\.\d+\.\d+$/);
    }
  });

  it("fills defaults", () => {
    const s = script();
    expect(s.latency_ms).toBe(0);
    expect(s.burst_ms).toBe(50);
    expect(s.jitter).toEqual({ amplitude: 0, step_ms: 1000 });
    expect(s.after_end).toBe("hold");
    expect(s.outages).toEqual([]);
  });

  it.each([
    ["not an object", 42, /JSON object/],
    ["wrong schema version", base({ schema_version: 2 }), /schema_version/],
    ["missing name", base({ name: undefined }), /"name"/],
    ["bad version", base({ version: "v1" }), /"version"/],
    [
      "negative rate",
      base({ segments: [{ duration_ms: 10, from_kbps: -1, to_kbps: 1 }] }),
      /from_kbps/,
    ],
    [
      "zero duration",
      base({ segments: [{ duration_ms: 0, from_kbps: 1, to_kbps: 1 }] }),
      /duration_ms/,
    ],
    [
      "first segment without start rate",
      base({ segments: [{ duration_ms: 10, to_kbps: 1 }] }),
      /from_kbps/,
    ],
    ["empty segments", base({ segments: [] }), /segments/],
    ["unknown field", base({ bandwidth: 3 }), /unknown field/],
    [
      "jitter above limit",
      base({ jitter: { amplitude: 1.5, step_ms: 100 } }),
      /amplitude/,
    ],
    [
      "bad outage mode",
      base({ outages: [{ start_ms: 0, duration_ms: 5, mode: "pause" }] }),
      /mode/,
    ],
    [
      "overlapping outages",
      base({
        outages: [
          { start_ms: 0, duration_ms: 500 },
          { start_ms: 400, duration_ms: 500 },
        ],
      }),
      /overlap/,
    ],
    ["bad seed", base({ default_seed: 1.5 }), /default_seed/],
  ])("rejects %s", (_label, input, pattern) => {
    expect(() => parseScript(input)).toThrow(ScriptValidationError);
    expect(() => parseScript(input)).toThrow(pattern);
  });

  it("reports the file name in validation errors", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "bufferless-scripts-"));
    await writeFile(
      path.join(dir, "broken.json"),
      JSON.stringify(base({ version: "x" })),
    );
    await expect(loadScripts(dir)).rejects.toThrow(/broken\.json/);
  });
});

describe("rate schedule", () => {
  it("interpolates ramps and carries the previous end rate forward", () => {
    const schedule = new RateSchedule(
      script({
        segments: [
          { duration_ms: 1000, from_kbps: 1000, to_kbps: 1000 },
          { duration_ms: 1000, to_kbps: 3000 },
          { duration_ms: 1000, from_kbps: 500, to_kbps: 500 },
        ],
      }),
      1,
    );
    expect(schedule.baseRateKbps(500)).toBe(1000);
    expect(schedule.baseRateKbps(1500)).toBe(2000);
    expect(schedule.baseRateKbps(2500)).toBe(500);
    expect(schedule.baseRateKbps(9000)).toBe(500);
  });

  it("loops when after_end is loop", () => {
    const schedule = new RateSchedule(
      script({
        after_end: "loop",
        segments: [
          { duration_ms: 1000, from_kbps: 1000, to_kbps: 1000 },
          { duration_ms: 1000, from_kbps: 4000, to_kbps: 4000 },
        ],
      }),
      1,
    );
    expect(schedule.baseRateKbps(2500)).toBe(1000);
    expect(schedule.baseRateKbps(3500)).toBe(4000);
  });

  it("returns zero during an outage and keeps the base rate outside it", () => {
    const schedule = new RateSchedule(
      script({ outages: [{ start_ms: 2000, duration_ms: 1000 }] }),
      1,
    );
    expect(schedule.rateKbpsAt(1999)).toBe(2000);
    expect(schedule.rateKbpsAt(2000)).toBe(0);
    expect(schedule.rateKbpsAt(2999)).toBe(0);
    expect(schedule.rateKbpsAt(3000)).toBe(2000);
    expect(schedule.outageAt(2500)?.mode).toBe("stall");
  });
});

describe("seeded variation", () => {
  it("gives the same schedule for the same script and seed", async () => {
    for (const s of await loadScripts(defaultScriptsDir())) {
      const a = new RateSchedule(s, 42).sample(100);
      const b = new RateSchedule(s, 42).sample(100);
      expect(a).toEqual(b);
      const latencyA = new RateSchedule({ ...s, latency_jitter_ms: 10 }, 42);
      const latencyB = new RateSchedule({ ...s, latency_jitter_ms: 10 }, 42);
      expect([latencyA.nextLatencyMs(), latencyA.nextLatencyMs()]).toEqual([
        latencyB.nextLatencyMs(),
        latencyB.nextLatencyMs(),
      ]);
    }
  });

  it("gives different variation for different seeds", async () => {
    for (const s of await loadScripts(defaultScriptsDir())) {
      expect(s.jitter.amplitude).toBeGreaterThan(0);
      const a = new RateSchedule(s, 1).sample(100);
      const b = new RateSchedule(s, 2).sample(100);
      expect(a).not.toEqual(b);
    }
  });

  it("keeps jitter inside the configured amplitude", () => {
    const s = script({ jitter: { amplitude: 0.1, step_ms: 250 } });
    const schedule = new RateSchedule(s, 9);
    for (const { kbps } of schedule.sample(50, 60000)) {
      expect(kbps).toBeGreaterThanOrEqual(1800);
      expect(kbps).toBeLessThanOrEqual(2200);
    }
  });

  it("uses the default seed when none is given by the caller", async () => {
    const scripts = await loadScripts(defaultScriptsDir());
    const s = scripts[0]!;
    expect(new RateSchedule(s, s.default_seed).sample(100)).toEqual(
      new RateSchedule(s, s.default_seed).sample(100),
    );
  });
});

class FakeStream implements PacedStream {
  received = 0;
  dropped = false;
  blocked = false;
  constructor(
    readonly id: number,
    private readonly remaining = Number.POSITIVE_INFINITY,
  ) {}
  write(maxBytes: number): number {
    if (this.blocked) {
      return 0;
    }
    const n = Math.min(maxBytes, this.remaining - this.received);
    this.received += n;
    return n;
  }
  drop(): void {
    this.dropped = true;
  }
}

describe("shared token bucket", () => {
  function setup(overrides: Record<string, unknown> = {}) {
    let now = 0;
    const schedule = new RateSchedule(script({ burst_ms: 50, ...overrides }), 1);
    const pacer = new SharedPacer(schedule, () => now);
    pacer.reset(schedule);
    const advance = (ms: number, step = 2) => {
      for (let t = 0; t < ms; t += step) {
        now += step;
        pacer.tick(now, true);
      }
    };
    return { pacer, advance, setNow: (v: number) => (now = v) };
  }

  it("releases bytes at the schedule rate", () => {
    const { pacer, advance } = setup();
    const stream = new FakeStream(1);
    pacer.add(stream);
    advance(4000);
    // 2000 kbps = 250000 bytes per second.
    expect(stream.received).toBeGreaterThan(250000 * 4 * 0.98);
    expect(stream.received).toBeLessThanOrEqual(250000 * 4 + 1);
    expect(pacer.bytesReleased).toBe(stream.received);
  });

  it("splits one budget across concurrent streams", () => {
    const { pacer, advance } = setup();
    const a = new FakeStream(1);
    const b = new FakeStream(2);
    pacer.add(a);
    pacer.add(b);
    advance(4000);
    const total = a.received + b.received;
    expect(total).toBeLessThanOrEqual(250000 * 4 + 1);
    expect(total).toBeGreaterThan(250000 * 4 * 0.98);
    expect(Math.abs(a.received - b.received) / total).toBeLessThan(0.02);
  });

  it("keeps sharing fair when a tick leaves less than one slice", () => {
    // 2.14 ms ticks add about 535 bytes, and the slice for two streams at
    // 2000 kbps is 500 bytes. The leftover must stay with the same stream
    // until its slice is complete instead of counting as the next turn.
    const { pacer, advance } = setup();
    const a = new FakeStream(1);
    const b = new FakeStream(2);
    pacer.add(a);
    pacer.add(b);
    advance(4280, 2.14);
    const total = a.received + b.received;
    expect(total).toBeGreaterThan(250000 * 4.28 * 0.95);
    expect(Math.abs(a.received - b.received) / total).toBeLessThan(0.02);
  });

  it("still releases bytes when the burst cap is smaller than one slice", () => {
    const { pacer, advance } = setup({ burst_ms: 0 });
    const stream = new FakeStream(1);
    pacer.add(stream);
    advance(4000);
    // The bucket holds MIN_SLICE_BYTES (512), less than the 1000-byte slice.
    expect(stream.received).toBeGreaterThan(250000 * 4 * 0.95);
  });

  it("caps the burst after an idle period", () => {
    const { pacer, advance } = setup();
    advance(5000);
    const stream = new FakeStream(1);
    pacer.add(stream);
    const before = stream.received;
    advance(2);
    // Burst is 50 ms of 250000 B/s = 12500 bytes.
    expect(stream.received - before).toBeLessThanOrEqual(12500 + 512);
  });

  it("holds bytes during a stall outage and does not burst afterwards", () => {
    const { pacer, advance } = setup({
      outages: [{ start_ms: 1000, duration_ms: 1000, mode: "stall" }],
    });
    const stream = new FakeStream(1);
    pacer.add(stream);
    advance(1000);
    const atOutage = stream.received;
    advance(998);
    expect(stream.received).toBe(atOutage);
    expect(stream.dropped).toBe(false);
    advance(102);
    expect(stream.received - atOutage).toBeLessThanOrEqual(250000 * 0.1 + 12500);
    expect(stream.received).toBeGreaterThan(atOutage);
  });

  it("drops streams during a drop outage", () => {
    const { pacer, advance } = setup({
      outages: [{ start_ms: 500, duration_ms: 500, mode: "drop" }],
    });
    const stream = new FakeStream(1);
    pacer.add(stream);
    advance(1200);
    expect(stream.dropped).toBe(true);
  });

  it("waits while a stream is backed up and continues after it drains", () => {
    const { pacer, advance } = setup();
    const slow = new FakeStream(1);
    const other = new FakeStream(2);
    slow.blocked = true;
    pacer.add(slow);
    pacer.add(other);
    advance(1000);
    expect(slow.received).toBe(0);
    expect(other.received).toBeGreaterThan(200000);
    slow.blocked = false;
    pacer.resume(1);
    advance(1000);
    expect(slow.received).toBeGreaterThan(0);
  });

  it("does not pace when no run is active", () => {
    let now = 0;
    const pacer = new SharedPacer(null, () => now);
    const stream = new FakeStream(1, 100000);
    pacer.add(stream);
    now = 2;
    pacer.tick(0, false);
    expect(stream.received).toBe(100000);
  });
});
