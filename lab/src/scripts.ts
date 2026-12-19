import { deriveSeed, mulberry32 } from "./random.js";

export const SCRIPT_SCHEMA_VERSION = 1;

export const REQUIRED_SCRIPT_NAMES = [
  "steady-fast",
  "steady-constrained",
  "gradual-slowdown",
  "repeated-dips",
  "outage",
  "recovery",
] as const;

/** One leg of a script. from_kbps defaults to the previous leg's end rate. */
export interface RateSegment {
  duration_ms: number;
  from_kbps?: number;
  to_kbps: number;
}

/** A window where the link carries nothing. mode "stall" holds responses open, "drop" closes them. */
export interface Outage {
  start_ms: number;
  duration_ms: number;
  mode: "stall" | "drop";
}

export interface Jitter {
  /** Each jitter step multiplies the rate by a value in [1 - amplitude, 1 + amplitude]. */
  amplitude: number;
  step_ms: number;
}

export interface NetworkScript {
  schema_version: number;
  name: string;
  version: string;
  description: string;
  default_seed: number;
  /** One-way delay added before each response starts, in ms. */
  latency_ms: number;
  /** Extra seeded delay per response, uniform in [0, latency_jitter_ms]. */
  latency_jitter_ms: number;
  /** How much unsent credit the bucket may hold, in ms of the current rate. */
  burst_ms: number;
  jitter: Jitter;
  segments: RateSegment[];
  /** What happens after the last segment: hold its end rate, or start over. */
  after_end: "hold" | "loop";
  outages: Outage[];
}

export class ScriptValidationError extends Error {
  constructor(
    public readonly source: string,
    public readonly problems: string[],
  ) {
    super(`Invalid network script ${source}: ${problems.join("; ")}`);
    this.name = "ScriptValidationError";
  }
}

type Json = Record<string, unknown>;

function isObject(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function checkKeys(
  obj: Json,
  allowed: string[],
  where: string,
  problems: string[],
): void {
  for (const key of Object.keys(obj)) {
    if (!allowed.includes(key)) {
      problems.push(`${where}: unknown field "${key}"`);
    }
  }
}

function numberField(
  obj: Json,
  key: string,
  where: string,
  problems: string[],
  options: { required?: boolean; min?: number; max?: number; integer?: boolean } = {},
): number | undefined {
  const value = obj[key];
  if (value === undefined) {
    if (options.required) {
      problems.push(`${where}: missing "${key}"`);
    }
    return undefined;
  }
  if (typeof value !== "number" || !Number.isFinite(value)) {
    problems.push(`${where}: "${key}" must be a finite number`);
    return undefined;
  }
  if (options.integer && !Number.isInteger(value)) {
    problems.push(`${where}: "${key}" must be an integer`);
  }
  if (options.min !== undefined && value < options.min) {
    problems.push(`${where}: "${key}" must be >= ${options.min}`);
  }
  if (options.max !== undefined && value > options.max) {
    problems.push(`${where}: "${key}" must be <= ${options.max}`);
  }
  return value;
}

function stringField(
  obj: Json,
  key: string,
  where: string,
  problems: string[],
  pattern?: RegExp,
): string {
  const value = obj[key];
  if (typeof value !== "string" || value.trim() === "") {
    problems.push(`${where}: "${key}" must be a non-empty string`);
    return "";
  }
  if (pattern && !pattern.test(value)) {
    problems.push(`${where}: "${key}" has an invalid format`);
  }
  return value;
}

/** Validates untrusted JSON and returns a normalized script, or throws ScriptValidationError. */
export function parseScript(input: unknown, source = "<input>"): NetworkScript {
  const problems: string[] = [];
  if (!isObject(input)) {
    throw new ScriptValidationError(source, ["script must be a JSON object"]);
  }
  checkKeys(
    input,
    [
      "schema_version",
      "name",
      "version",
      "description",
      "default_seed",
      "latency_ms",
      "latency_jitter_ms",
      "burst_ms",
      "jitter",
      "segments",
      "after_end",
      "outages",
    ],
    "script",
    problems,
  );

  const schemaVersion = numberField(input, "schema_version", "script", problems, {
    required: true,
    integer: true,
  });
  if (schemaVersion !== undefined && schemaVersion !== SCRIPT_SCHEMA_VERSION) {
    problems.push(
      `script: unsupported schema_version ${schemaVersion}, expected ${SCRIPT_SCHEMA_VERSION}`,
    );
  }
  const name = stringField(input, "name", "script", problems, /^[a-z0-9][a-z0-9-]*$/);
  const version = stringField(input, "version", "script", problems, /^\d+\.\d+\.\d+$/);
  const description = stringField(input, "description", "script", problems);
  const defaultSeed =
    numberField(input, "default_seed", "script", problems, {
      required: true,
      integer: true,
      min: 0,
      max: 0xffffffff,
    }) ?? 0;
  const latency = numberField(input, "latency_ms", "script", problems, { min: 0 }) ?? 0;
  const latencyJitter =
    numberField(input, "latency_jitter_ms", "script", problems, { min: 0 }) ?? 0;
  const burst = numberField(input, "burst_ms", "script", problems, { min: 0 }) ?? 50;

  let jitter: Jitter = { amplitude: 0, step_ms: 1000 };
  if (input.jitter !== undefined) {
    if (!isObject(input.jitter)) {
      problems.push('script: "jitter" must be an object');
    } else {
      checkKeys(input.jitter, ["amplitude", "step_ms"], "jitter", problems);
      jitter = {
        amplitude:
          numberField(input.jitter, "amplitude", "jitter", problems, {
            required: true,
            min: 0,
            max: 0.9,
          }) ?? 0,
        step_ms:
          numberField(input.jitter, "step_ms", "jitter", problems, {
            required: true,
            min: 1,
          }) ?? 1000,
      };
    }
  }

  const segments: RateSegment[] = [];
  if (!Array.isArray(input.segments) || input.segments.length === 0) {
    problems.push('script: "segments" must be a non-empty array');
  } else {
    input.segments.forEach((raw, index) => {
      const where = `segments[${index}]`;
      if (!isObject(raw)) {
        problems.push(`${where}: must be an object`);
        return;
      }
      checkKeys(raw, ["duration_ms", "from_kbps", "to_kbps"], where, problems);
      const segment: RateSegment = {
        duration_ms:
          numberField(raw, "duration_ms", where, problems, {
            required: true,
            min: 1,
          }) ?? 1,
        to_kbps:
          numberField(raw, "to_kbps", where, problems, { required: true, min: 0 }) ?? 0,
      };
      const from = numberField(raw, "from_kbps", where, problems, { min: 0 });
      if (from !== undefined) {
        segment.from_kbps = from;
      }
      segments.push(segment);
    });
  }
  if (segments[0] && segments[0].from_kbps === undefined) {
    problems.push('segments[0]: the first segment must set "from_kbps"');
  }

  let afterEnd: "hold" | "loop" = "hold";
  if (input.after_end !== undefined) {
    if (input.after_end === "hold" || input.after_end === "loop") {
      afterEnd = input.after_end;
    } else {
      problems.push('script: "after_end" must be "hold" or "loop"');
    }
  }

  const outages: Outage[] = [];
  if (input.outages !== undefined) {
    if (!Array.isArray(input.outages)) {
      problems.push('script: "outages" must be an array');
    } else {
      input.outages.forEach((raw, index) => {
        const where = `outages[${index}]`;
        if (!isObject(raw)) {
          problems.push(`${where}: must be an object`);
          return;
        }
        checkKeys(raw, ["start_ms", "duration_ms", "mode"], where, problems);
        let mode: "stall" | "drop" = "stall";
        if (raw.mode !== undefined) {
          if (raw.mode === "stall" || raw.mode === "drop") {
            mode = raw.mode;
          } else {
            problems.push(`${where}: "mode" must be "stall" or "drop"`);
          }
        }
        outages.push({
          start_ms:
            numberField(raw, "start_ms", where, problems, {
              required: true,
              min: 0,
            }) ?? 0,
          duration_ms:
            numberField(raw, "duration_ms", where, problems, {
              required: true,
              min: 1,
            }) ?? 1,
          mode,
        });
      });
    }
  }
  const sorted = [...outages].sort((a, b) => a.start_ms - b.start_ms);
  for (let i = 1; i < sorted.length; i += 1) {
    const prev = sorted[i - 1]!;
    const current = sorted[i]!;
    if (current.start_ms < prev.start_ms + prev.duration_ms) {
      problems.push("script: outages must not overlap");
      break;
    }
  }

  if (problems.length > 0) {
    throw new ScriptValidationError(source, problems);
  }

  return {
    schema_version: SCRIPT_SCHEMA_VERSION,
    name,
    version,
    description,
    default_seed: defaultSeed,
    latency_ms: latency,
    latency_jitter_ms: latencyJitter,
    burst_ms: burst,
    jitter,
    segments,
    after_end: afterEnd,
    outages: sorted,
  };
}

export function scriptDurationMs(script: NetworkScript): number {
  return script.segments.reduce((sum, segment) => sum + segment.duration_ms, 0);
}

interface Leg {
  start_ms: number;
  end_ms: number;
  from_kbps: number;
  to_kbps: number;
}

/**
 * The rate schedule a (script, seed) pair produces. Rates are in kbps where
 * 1 kbps = 1000 bits per second. The schedule is a pure function of trace time.
 */
export class RateSchedule {
  private readonly legs: Leg[] = [];
  private readonly totalMs: number;
  private readonly jitterSteps: number[] = [];
  private readonly latencyRandom: () => number;

  constructor(
    public readonly script: NetworkScript,
    public readonly seed: number,
  ) {
    let cursor = 0;
    let previousEnd = 0;
    script.segments.forEach((segment, index) => {
      const from = segment.from_kbps ?? (index === 0 ? segment.to_kbps : previousEnd);
      this.legs.push({
        start_ms: cursor,
        end_ms: cursor + segment.duration_ms,
        from_kbps: from,
        to_kbps: segment.to_kbps,
      });
      cursor += segment.duration_ms;
      previousEnd = segment.to_kbps;
    });
    this.totalMs = cursor;

    const jitterRandom = mulberry32(
      deriveSeed(seed, `${script.name}@${script.version}:rate`),
    );
    this.latencyRandom = mulberry32(
      deriveSeed(seed, `${script.name}@${script.version}:latency`),
    );
    // Pre-draw a fixed number of steps so lookups stay cheap; later steps extend it.
    for (let i = 0; i < 64; i += 1) {
      this.jitterSteps.push(jitterRandom());
    }
    this.jitterRandom = jitterRandom;
  }

  private readonly jitterRandom: () => number;

  get durationMs(): number {
    return this.totalMs;
  }

  private traceTime(tMs: number): number {
    const t = Math.max(0, tMs);
    if (this.script.after_end === "loop" && this.totalMs > 0) {
      return t % this.totalMs;
    }
    return t;
  }

  /** Base rate from the segments, before jitter and outages. */
  baseRateKbps(tMs: number): number {
    const t = this.traceTime(tMs);
    for (const leg of this.legs) {
      if (t < leg.end_ms) {
        const progress = (t - leg.start_ms) / (leg.end_ms - leg.start_ms);
        return leg.from_kbps + (leg.to_kbps - leg.from_kbps) * progress;
      }
    }
    return this.legs[this.legs.length - 1]?.to_kbps ?? 0;
  }

  jitterMultiplier(tMs: number): number {
    const { amplitude, step_ms: stepMs } = this.script.jitter;
    if (amplitude === 0) {
      return 1;
    }
    const step = Math.floor(Math.max(0, tMs) / stepMs);
    while (this.jitterSteps.length <= step) {
      this.jitterSteps.push(this.jitterRandom());
    }
    const draw = this.jitterSteps[step] ?? 0.5;
    return 1 + amplitude * (2 * draw - 1);
  }

  /** The outage covering trace time tMs, if any. Outages follow the loop too. */
  outageAt(tMs: number): Outage | null {
    const t = this.traceTime(tMs);
    for (const outage of this.script.outages) {
      if (t >= outage.start_ms && t < outage.start_ms + outage.duration_ms) {
        return outage;
      }
    }
    return null;
  }

  /** Target link rate at trace time tMs, including jitter. Zero during an outage. */
  rateKbpsAt(tMs: number): number {
    if (this.outageAt(tMs)) {
      return 0;
    }
    return this.baseRateKbps(tMs) * this.jitterMultiplier(tMs);
  }

  /** Target rate in bytes per second at trace time tMs. */
  rateBytesPerSecondAt(tMs: number): number {
    return (this.rateKbpsAt(tMs) * 1000) / 8;
  }

  /** Seeded one-way delay for the next response, in ms. Call once per response, in arrival order. */
  nextLatencyMs(): number {
    const extra =
      this.script.latency_jitter_ms > 0
        ? this.latencyRandom() * this.script.latency_jitter_ms
        : 0;
    return this.script.latency_ms + extra;
  }

  /** Samples the schedule on a fixed grid, for logs and tests. */
  sample(stepMs: number, untilMs = this.totalMs): { t_ms: number; kbps: number }[] {
    const samples: { t_ms: number; kbps: number }[] = [];
    for (let t = 0; t < untilMs; t += stepMs) {
      samples.push({ t_ms: t, kbps: this.rateKbpsAt(t) });
    }
    return samples;
  }
}
