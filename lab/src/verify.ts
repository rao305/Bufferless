import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";

import { LabServer } from "./server.js";
import { RateSchedule } from "./scripts.js";

const BLOB_BYTES = 64 * 1024 * 1024;
/** Documented tolerance for measured throughput against the script. */
export const TOLERANCE = 0.15;
/** Trace time skipped at the start of a window so connection setup does not count. */
const WARMUP_MS = 500;

interface Sample {
  t: number;
  bytes: number;
}

interface Download {
  label: string;
  status: number;
  bytes: number;
  start: number;
  end: number;
  samples: Sample[];
  aborted: boolean;
  error: string | null;
}

export interface Check {
  script: string;
  version: string;
  seed: number;
  check: string;
  window: string;
  target_kbps: number | null;
  observed_kbps: number | null;
  ratio: number | null;
  pass: boolean;
  note?: string;
}

async function download(
  url: string,
  label: string,
  range: string | undefined,
  origin: number,
  signal: AbortSignal,
): Promise<Download> {
  const result: Download = {
    label,
    status: 0,
    bytes: 0,
    start: performance.now() - origin,
    end: 0,
    samples: [],
    aborted: false,
    error: null,
  };
  try {
    const res = await fetch(url, { headers: range ? { range } : {}, signal });
    result.status = res.status;
    const reader = res.body?.getReader();
    while (reader) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      result.bytes += value.byteLength;
      result.samples.push({ t: performance.now() - origin, bytes: result.bytes });
    }
  } catch (error) {
    if (signal.aborted) {
      result.aborted = true;
    } else {
      result.error = (error as Error).message;
    }
  }
  result.end = performance.now() - origin;
  return result;
}

function bytesAt(samples: Sample[], t: number): number {
  let bytes = 0;
  for (const s of samples) {
    if (s.t <= t) {
      bytes = s.bytes;
    } else {
      break;
    }
  }
  return bytes;
}

/** Average scheduled rate over [fromMs, toMs), sampled every 5 ms. */
function averageTargetKbps(
  schedule: RateSchedule,
  fromMs: number,
  toMs: number,
): number {
  const step = 5;
  let sum = 0;
  let n = 0;
  for (let t = fromMs; t < toMs; t += step) {
    sum += schedule.rateKbpsAt(Math.min(t + step / 2, toMs));
    n += 1;
  }
  return n === 0 ? 0 : sum / n;
}

function kbps(bytes: number, ms: number): number {
  return ms <= 0 ? 0 : (bytes * 8) / ms;
}

function round(value: number | null, digits = 0): number | null {
  if (value === null) {
    return null;
  }
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export async function verify(options: {
  script?: string;
  seed?: number;
}): Promise<Check[]> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "bufferless-lab-verify-"));
  await writeFile(path.join(dir, "blob.bin"), Buffer.alloc(BLOB_BYTES, 7));
  const lab = await LabServer.create({ mediaDir: dir });
  const port = await lab.listen(0);
  const base = "http://127.0.0.1:" + port;
  const blob = base + "/blob.bin";
  const checks: Check[] = [];

  const scripts = lab
    .listScripts()
    .filter((s) => !options.script || s.name === options.script);

  const start = async (name: string, seed: number): Promise<number> => {
    const res = await fetch(base + "/__lab/run/start", {
      method: "POST",
      body: JSON.stringify({ script: name, seed }),
    });
    if (!res.ok) {
      throw new Error("Could not start " + name + ": " + (await res.text()));
    }
    return performance.now();
  };

  const rateCheck = (
    meta: { script: string; version: string; seed: number },
    check: string,
    window: string,
    target: number,
    observed: number,
    note?: string,
  ): Check => {
    const ratio = target > 0 ? observed / target : null;
    const result: Check = {
      ...meta,
      check,
      window,
      target_kbps: round(target),
      observed_kbps: round(observed),
      ratio: round(ratio, 3),
      pass: ratio !== null && Math.abs(ratio - 1) <= TOLERANCE,
    };
    if (note) {
      result.note = note;
    }
    return result;
  };

  try {
    for (const script of scripts) {
      const seed = options.seed ?? script.default_seed;
      const schedule = new RateSchedule(script, seed);
      const meta = { script: script.name, version: script.version, seed };
      const firstOutage = script.outages[0];
      // Measure before any outage starts, leaving a margin.
      const horizon = firstOutage ? firstOutage.start_ms - 1000 : 20000;

      // 1. Single stream.
      {
        const windowEnd = Math.min(4500, horizon);
        const origin = await start(script.name, seed);
        const controller = new AbortController();
        const pending = download(blob, "single", undefined, origin, controller.signal);
        await sleep(windowEnd);
        controller.abort();
        const d = await pending;
        const observed = kbps(
          bytesAt(d.samples, windowEnd) - bytesAt(d.samples, WARMUP_MS),
          windowEnd - WARMUP_MS,
        );
        checks.push(
          rateCheck(
            meta,
            "single stream",
            WARMUP_MS + "-" + windowEnd + " ms",
            averageTargetKbps(schedule, WARMUP_MS, windowEnd),
            observed,
          ),
        );
      }

      // 2. Two simultaneous streams share one budget.
      {
        const windowEnd = Math.min(4500, horizon);
        const origin = await start(script.name, seed);
        const controller = new AbortController();
        const half = BLOB_BYTES / 2;
        const pending = Promise.all([
          download(blob, "a", "bytes=0-" + (half - 1), origin, controller.signal),
          download(
            blob,
            "b",
            "bytes=" + half + "-" + (BLOB_BYTES - 1),
            origin,
            controller.signal,
          ),
        ]);
        await sleep(windowEnd);
        controller.abort();
        const [a, b] = await pending;
        const aBytes = bytesAt(a.samples, windowEnd) - bytesAt(a.samples, WARMUP_MS);
        const bBytes = bytesAt(b.samples, windowEnd) - bytesAt(b.samples, WARMUP_MS);
        const combined = kbps(aBytes + bBytes, windowEnd - WARMUP_MS);
        const share = Math.min(aBytes, bBytes) / Math.max(1, aBytes + bBytes);
        checks.push(
          rateCheck(
            meta,
            "two streams combined",
            WARMUP_MS + "-" + windowEnd + " ms",
            averageTargetKbps(schedule, WARMUP_MS, windowEnd),
            combined,
            "smaller stream got " + (share * 100).toFixed(1) + "% of the bytes",
          ),
        );
      }

      // 3. Later windows that show the shape of the script, before any outage.
      const windows: [number, number][] = [];
      if (script.name === "gradual-slowdown") {
        windows.push([16000, 20000], [31000, 35000], [46000, 50000]);
      } else if (script.name === "repeated-dips") {
        windows.push([10500, 14500], [15500, 19500], [25500, 29500]);
      }
      for (const [from, to] of windows) {
        if (firstOutage && to > firstOutage.start_ms) {
          continue;
        }
        const origin = await start(script.name, seed);
        const controller = new AbortController();
        const pending = download(blob, "window", undefined, origin, controller.signal);
        await sleep(to);
        controller.abort();
        const d = await pending;
        checks.push(
          rateCheck(
            meta,
            "single stream, later window",
            from + "-" + to + " ms",
            averageTargetKbps(schedule, from, to),
            kbps(bytesAt(d.samples, to) - bytesAt(d.samples, from), to - from),
          ),
        );
      }

      // 4. Outage behavior.
      if (firstOutage) {
        const outageEnd = firstOutage.start_ms + firstOutage.duration_ms;
        const origin = await start(script.name, seed);
        const controller = new AbortController();
        const pending = download(blob, "outage", undefined, origin, controller.signal);
        await sleep(outageEnd + 2500);
        controller.abort();
        const d = await pending;
        const during =
          bytesAt(d.samples, outageEnd - 100) -
          bytesAt(d.samples, firstOutage.start_ms + 150);
        const after =
          bytesAt(d.samples, outageEnd + 2000) - bytesAt(d.samples, outageEnd + 300);
        const before =
          bytesAt(d.samples, firstOutage.start_ms - 100) -
          bytesAt(d.samples, firstOutage.start_ms - 1100);
        const dropped = d.error !== null;
        const pass =
          before > 0 &&
          during === 0 &&
          (firstOutage.mode === "drop" ? dropped : !dropped && after > 0);
        checks.push({
          ...meta,
          check: "outage (" + firstOutage.mode + ")",
          window: firstOutage.start_ms + "-" + outageEnd + " ms",
          target_kbps: 0,
          observed_kbps: round(kbps(during, firstOutage.duration_ms - 250)),
          ratio: null,
          pass,
          note:
            before +
            " bytes in the second before, " +
            during +
            " bytes during, " +
            after +
            " bytes in the 1.7 s after" +
            (dropped ? ", connection closed: " + d.error : ""),
        });
        if (firstOutage.mode === "drop") {
          const from = outageEnd + 3000;
          const to = outageEnd + 7000;
          const origin2 = await start(script.name, seed);
          // A drop closes open responses, so a client has to request again after the outage.
          await sleep(outageEnd + 500);
          const controller2 = new AbortController();
          const pending2 = download(
            blob,
            "recovery",
            undefined,
            origin2,
            controller2.signal,
          );
          await sleep(to);
          controller2.abort();
          const d2 = await pending2;
          const check = rateCheck(
            meta,
            "single stream after recovery",
            from + "-" + to + " ms",
            averageTargetKbps(schedule, from, to),
            kbps(bytesAt(d2.samples, to) - bytesAt(d2.samples, from), to - from),
          );
          check.note = "new request started at " + (outageEnd + 500) + " ms";
          checks.push(check);
        }
      }
    }

    // 5. Range accuracy.
    {
      const res = await fetch(blob, { headers: { range: "bytes=12345-22344" } });
      const body = Buffer.from(await res.arrayBuffer());
      checks.push({
        script: "-",
        version: "-",
        seed: 0,
        check: "range request",
        window: "bytes=12345-22344",
        target_kbps: null,
        observed_kbps: null,
        ratio: null,
        pass:
          res.status === 206 &&
          res.headers.get("content-range") === "bytes 12345-22344/" + BLOB_BYTES &&
          body.length === 10000,
        note: "status " + res.status + ", " + body.length + " bytes",
      });
    }
  } finally {
    await lab.close();
    await rm(dir, { recursive: true, force: true });
  }
  return checks;
}

function printTable(checks: Check[]): void {
  const header = [
    "script",
    "seed",
    "check",
    "window",
    "target kbps",
    "observed kbps",
    "ratio",
    "result",
  ];
  const rows = checks.map((c) => [
    c.script,
    c.script === "-" ? "-" : String(c.seed),
    c.check,
    c.window,
    c.target_kbps === null ? "-" : String(c.target_kbps),
    c.observed_kbps === null ? "-" : String(c.observed_kbps),
    c.ratio === null ? "-" : c.ratio.toFixed(3),
    c.pass ? "pass" : "FAIL",
  ]);
  const widths = header.map((h, i) =>
    Math.max(h.length, ...rows.map((row) => row[i]!.length)),
  );
  const line = (cells: string[]) =>
    cells.map((cell, i) => cell.padEnd(widths[i]!)).join("  ");
  process.stdout.write(line(header) + "\n");
  for (const row of rows) {
    process.stdout.write(line(row) + "\n");
  }
  for (const c of checks) {
    if (c.note) {
      process.stdout.write("  " + c.script + " / " + c.check + ": " + c.note + "\n");
    }
  }
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      script: { type: "string" },
      seed: { type: "string" },
      json: { type: "string" },
    },
  });
  const checks = await verify({
    ...(values.script ? { script: values.script } : {}),
    ...(values.seed !== undefined ? { seed: Number(values.seed) } : {}),
  });
  printTable(checks);
  if (values.json) {
    await writeFile(
      values.json,
      JSON.stringify({ tolerance: TOLERANCE, checks }, null, 2) + "\n",
    );
  }
  const failed = checks.filter((c) => !c.pass).length;
  process.stdout.write(
    failed === 0
      ? "All " +
          checks.length +
          " checks within tolerance (+/- " +
          TOLERANCE * 100 +
          "%).\n"
      : failed + " of " + checks.length + " checks failed.\n",
  );
  process.exitCode = failed === 0 ? 0 : 1;
}

main().catch((error: unknown) => {
  process.stderr.write((error as Error).message + "\n");
  process.exitCode = 1;
});
