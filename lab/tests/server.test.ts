import { randomBytes } from "node:crypto";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { createConnection } from "node:net";
import { networkInterfaces } from "node:os";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeAll, describe, expect, it } from "vitest";

import {
  LabServer,
  defaultScriptsDir,
  loadScripts,
  parseRange,
} from "../src/server.js";

const BLOB_SIZE = 8 * 1024 * 1024;

interface Sample {
  t: number;
  bytes: number;
}

interface Transfer {
  status: number;
  headers: Headers;
  bytes: number;
  body: Buffer;
  start: number;
  end: number;
  firstByte: number | null;
  samples: Sample[];
  error: unknown;
}

let blob: Buffer;
let tmp: string;
let fixtures: string;

beforeAll(async () => {
  blob = randomBytes(BLOB_SIZE);
  tmp = await mkdtemp(path.join(os.tmpdir(), "bufferless-lab-"));
  fixtures = path.join(tmp, "media");
  await mkdir(fixtures);
  await writeFile(path.join(fixtures, "blob.bin"), blob);
  await writeFile(path.join(fixtures, "small.bin"), blob.subarray(0, 65536));
});

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  while (cleanups.length > 0) {
    await cleanups.pop()!();
  }
});

async function writeScript(
  name: string,
  body: Record<string, unknown>,
): Promise<string> {
  const dir = await mkdtemp(path.join(tmp, "scripts-"));
  await writeFile(path.join(dir, name + ".json"), JSON.stringify(body));
  return dir;
}

function steadyScript(kbps: number, extra: Record<string, unknown> = {}) {
  return {
    schema_version: 1,
    name: "test-steady",
    version: "1.0.0",
    description: "Constant rate for tests.",
    default_seed: 1,
    latency_ms: 0,
    jitter: { amplitude: 0, step_ms: 500 },
    segments: [{ duration_ms: 60000, from_kbps: kbps, to_kbps: kbps }],
    ...extra,
  };
}

async function startLab(
  options: Parameters<typeof LabServer.create>[0],
): Promise<{ lab: LabServer; base: string }> {
  const lab = await LabServer.create(options);
  const port = await lab.listen(0);
  cleanups.push(() => lab.close());
  return { lab, base: `http://127.0.0.1:${port}` };
}

async function startRun(base: string, script: string, seed?: number): Promise<void> {
  const res = await fetch(base + "/__lab/run/start", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(seed === undefined ? { script } : { script, seed }),
  });
  expect(res.status).toBe(200);
}

async function download(
  url: string,
  options: { headers?: Record<string, string>; method?: string; origin?: number } = {},
): Promise<Transfer> {
  const origin = options.origin ?? performance.now();
  const start = performance.now();
  const result: Transfer = {
    status: 0,
    headers: new Headers(),
    bytes: 0,
    body: Buffer.alloc(0),
    start: start - origin,
    end: 0,
    firstByte: null,
    samples: [],
    error: null,
  };
  const chunks: Buffer[] = [];
  try {
    const res = await fetch(url, {
      method: options.method ?? "GET",
      headers: options.headers ?? {},
    });
    result.status = res.status;
    result.headers = res.headers;
    if (res.body) {
      const reader = res.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) {
          break;
        }
        if (result.firstByte === null) {
          result.firstByte = performance.now() - origin;
        }
        result.bytes += value.byteLength;
        chunks.push(Buffer.from(value));
        result.samples.push({ t: performance.now() - origin, bytes: result.bytes });
      }
    }
  } catch (error) {
    result.error = error;
  }
  result.end = performance.now() - origin;
  result.body = Buffer.concat(chunks);
  return result;
}

function kbps(bytes: number, ms: number): number {
  return (bytes * 8) / ms;
}

/** Bytes received by time t, from cumulative samples. */
function bytesAt(samples: Sample[], t: number): number {
  let bytes = 0;
  for (const sample of samples) {
    if (sample.t <= t) {
      bytes = sample.bytes;
    } else {
      break;
    }
  }
  return bytes;
}

describe("pacing server", () => {
  it("serves files with no-store and CORS headers and answers HEAD", async () => {
    const { base } = await startLab({ mediaDir: fixtures });
    const res = await fetch(base + "/small.bin", { method: "HEAD" });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-length")).toBe("65536");
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("access-control-allow-origin")).toBe("*");
    expect(res.headers.get("accept-ranges")).toBe("bytes");
    expect((await res.arrayBuffer()).byteLength).toBe(0);

    const missing = await fetch(base + "/nope.bin");
    expect(missing.status).toBe(404);
    const escape = await fetch(base + "/..%2fpackage.json");
    expect(escape.status).toBe(404);
    const post = await fetch(base + "/small.bin", { method: "PUT" });
    expect(post.status).toBe(405);
  });

  it("serves accurate byte ranges", async () => {
    const { base } = await startLab({ mediaDir: fixtures });
    const cases: [string, number, number][] = [
      ["bytes=0-99", 0, 99],
      ["bytes=1000-1999", 1000, 1999],
      ["bytes=65500-", 65500, 65535],
      ["bytes=-500", 65036, 65535],
      ["bytes=65000-99999", 65000, 65535],
    ];
    for (const [header, start, end] of cases) {
      const res = await download(base + "/small.bin", { headers: { range: header } });
      expect(res.status, header).toBe(206);
      expect(res.headers.get("content-range"), header).toBe(
        `bytes ${start}-${end}/65536`,
      );
      expect(res.body.equals(blob.subarray(start, end + 1)), header).toBe(true);
    }
    const bad = await fetch(base + "/small.bin", {
      headers: { range: "bytes=70000-" },
    });
    expect(bad.status).toBe(416);
    expect(bad.headers.get("content-range")).toBe("bytes */65536");
  });

  it("starts the trace clock on request and reports status", async () => {
    const { base } = await startLab({ mediaDir: fixtures });
    const before = (await (await fetch(base + "/__lab/status")).json()) as Record<
      string,
      unknown
    >;
    expect(before.running).toBe(false);
    expect(before.script).toBeNull();

    await startRun(base, "steady-constrained", 7);
    await new Promise((resolve) => setTimeout(resolve, 200));
    const during = (await (await fetch(base + "/__lab/status")).json()) as {
      running: boolean;
      script: string;
      version: string;
      seed: number;
      elapsed_ms: number;
      run_id: number;
    };
    expect(during.running).toBe(true);
    expect(during.script).toBe("steady-constrained");
    expect(during.version).toBe("1.0.0");
    expect(during.seed).toBe(7);
    expect(during.run_id).toBe(1);
    expect(during.elapsed_ms).toBeGreaterThanOrEqual(190);

    const badSeed = await fetch(base + "/__lab/run/start", {
      method: "POST",
      body: JSON.stringify({ script: "steady-fast", seed: -1 }),
    });
    expect(badSeed.status).toBe(400);
    const unknown = await fetch(base + "/__lab/run/start", {
      method: "POST",
      body: JSON.stringify({ script: "nope" }),
    });
    expect(unknown.status).toBe(400);

    const stopped = (await (
      await fetch(base + "/__lab/run/stop", { method: "POST" })
    ).json()) as { running: boolean };
    expect(stopped.running).toBe(false);
  });

  it("matches the target rate for a single stream within 15%", async () => {
    const dir = await writeScript("test-steady", steadyScript(4000));
    const { base } = await startLab({ mediaDir: fixtures, scriptsDir: dir });
    await startRun(base, "test-steady");
    const size = 2_000_000;
    const res = await download(base + "/blob.bin", {
      headers: { range: `bytes=0-${size - 1}` },
    });
    expect(res.status).toBe(206);
    expect(res.bytes).toBe(size);
    const rate = kbps(res.bytes, res.end - res.start);
    const ratio = rate / 4000;
    console.log(`single stream: target 4000 kbps, observed ${rate.toFixed(0)} kbps`);
    expect(ratio).toBeGreaterThan(0.85);
    expect(ratio).toBeLessThan(1.15);
  });

  it("shares one budget between two simultaneous requests", async () => {
    const dir = await writeScript("test-steady", steadyScript(4000));
    const { base } = await startLab({ mediaDir: fixtures, scriptsDir: dir });
    await startRun(base, "test-steady");
    const size = 1_000_000;
    const origin = performance.now();
    const [a, b] = await Promise.all([
      download(base + "/blob.bin", {
        headers: { range: `bytes=0-${size - 1}` },
        origin,
      }),
      download(base + "/blob.bin", {
        headers: { range: `bytes=${size}-${2 * size - 1}` },
        origin,
      }),
    ]);
    expect(a.bytes).toBe(size);
    expect(b.bytes).toBe(size);
    const wall = Math.max(a.end, b.end) - Math.min(a.start, b.start);
    const combined = kbps(a.bytes + b.bytes, wall);
    const rateA = kbps(a.bytes, a.end - a.start);
    const rateB = kbps(b.bytes, b.end - b.start);
    console.log(
      `two streams: target 4000 kbps combined, observed ${combined.toFixed(0)} kbps ` +
        `(each ${rateA.toFixed(0)} and ${rateB.toFixed(0)} kbps)`,
    );
    expect(combined / 4000).toBeGreaterThan(0.85);
    expect(combined / 4000).toBeLessThan(1.15);
    // Fair sharing: compare bytes each stream received over the same window,
    // from the later start until the first stream finishes.
    const from = Math.max(a.start, b.start);
    const until = Math.min(a.end, b.end);
    const windowA = bytesAt(a.samples, until) - bytesAt(a.samples, from);
    const windowB = bytesAt(b.samples, until) - bytesAt(b.samples, from);
    const balance = Math.min(windowA, windowB) / Math.max(windowA, windowB);
    console.log(
      `two streams: ${windowA} and ${windowB} bytes over the shared window, balance ${balance.toFixed(3)}`,
    );
    expect(balance).toBeGreaterThan(0.7);
  });

  it("adds the configured latency before the first byte", async () => {
    const dir = await writeScript(
      "test-steady",
      steadyScript(20000, { latency_ms: 150 }),
    );
    const { base } = await startLab({ mediaDir: fixtures, scriptsDir: dir });
    await startRun(base, "test-steady");
    const res = await download(base + "/small.bin");
    expect(res.firstByte).not.toBeNull();
    expect(res.firstByte! - res.start).toBeGreaterThanOrEqual(140);
  });

  it("writes run and request records to the log", async () => {
    const logPath = path.join(tmp, `log-${Date.now()}.jsonl`);
    const { base } = await startLab({ mediaDir: fixtures, logPath });
    await startRun(base, "steady-fast", 3);
    await download(base + "/small.bin", { headers: { range: "bytes=0-999" } });
    await new Promise((resolve) => setTimeout(resolve, 100));
    const lines = (await readFile(logPath, "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(lines[0]).toMatchObject({
      type: "run_start",
      script: "steady-fast",
      seed: 3,
    });
    const request = lines.find((line) => line.type === "request");
    expect(request).toMatchObject({
      url: "/small.bin",
      status: 206,
      bytes: 1000,
      range: "bytes=0-999",
      script: "steady-fast",
      script_version: "1.0.0",
      seed: 3,
      outcome: "completed",
    });
  });
});

describe("named scripts over HTTP", () => {
  it("ships the v1 and v2 network scripts", async () => {
    const scripts = await loadScripts(defaultScriptsDir());
    expect(scripts.map((s) => s.name).sort()).toEqual(
      [
        "bursty-mobile",
        "deep-congestion",
        "gradual-slowdown",
        "outage",
        "recovery",
        "repeated-dips",
        "sharp-cliff",
        "steady-constrained",
        "steady-fast",
        "volatile-cellular",
      ].sort(),
    );
  });

  it("paces steady-constrained near 1.5 Mbps", async () => {
    const { base } = await startLab({ mediaDir: fixtures });
    await startRun(base, "steady-constrained");
    const size = 750_000;
    const res = await download(base + "/blob.bin", {
      headers: { range: `bytes=0-${size - 1}` },
    });
    const rate = kbps(res.bytes, res.end - res.start);
    console.log(
      `steady-constrained: target 1500 kbps, observed ${rate.toFixed(0)} kbps`,
    );
    expect(rate / 1500).toBeGreaterThan(0.85);
    expect(rate / 1500).toBeLessThan(1.15);
  });

  it("stalls during the outage window and resumes after it", async () => {
    const dir = await writeScript("test-outage", {
      ...steadyScript(4000),
      name: "test-outage",
      outages: [{ start_ms: 1000, duration_ms: 1500, mode: "stall" }],
    });
    const { base } = await startLab({ mediaDir: fixtures, scriptsDir: dir });
    await startRun(base, "test-outage");
    const origin = performance.now();
    const res = await download(base + "/blob.bin", {
      headers: { range: "bytes=0-2499999" },
      origin,
    });
    expect(res.error).toBeNull();
    expect(res.bytes).toBe(2_500_000);
    const beforeOutage = bytesAt(res.samples, 950);
    const duringOutage = bytesAt(res.samples, 2450) - bytesAt(res.samples, 1100);
    const afterOutage = bytesAt(res.samples, 3400) - bytesAt(res.samples, 2600);
    console.log(
      `outage: ${beforeOutage} bytes before, ${duringOutage} bytes during, ` +
        `${afterOutage} bytes in the 0.8 s after; finished at ${res.end.toFixed(0)} ms`,
    );
    expect(beforeOutage).toBeGreaterThan(300_000);
    expect(duringOutage).toBe(0);
    expect(afterOutage).toBeGreaterThan(200_000);
    // 2.5 MB at 4 Mbps takes 5 s, plus the 1.5 s stall.
    expect(res.end).toBeGreaterThan(6000);
  });

  it("drops open responses when an outage uses drop mode", async () => {
    const dir = await writeScript("test-drop", {
      ...steadyScript(4000),
      name: "test-drop",
      outages: [{ start_ms: 800, duration_ms: 500, mode: "drop" }],
    });
    const { base } = await startLab({ mediaDir: fixtures, scriptsDir: dir });
    await startRun(base, "test-drop");
    const res = await download(base + "/blob.bin");
    expect(res.error).not.toBeNull();
    expect(res.bytes).toBeLessThan(BLOB_SIZE);
    expect(res.bytes).toBeGreaterThan(0);
  });

  it("returns 503 for requests arriving during a drop outage window", async () => {
    const dir = await writeScript("test-drop-503", {
      ...steadyScript(4000),
      name: "test-drop-503",
      outages: [{ start_ms: 0, duration_ms: 1500, mode: "drop" }],
    });
    const { base } = await startLab({ mediaDir: fixtures, scriptsDir: dir });
    await startRun(base, "test-drop-503");
    const res = await download(base + "/small.bin");
    expect(res.error).toBeNull();
    expect(res.status).toBe(503);
    expect(res.bytes).toBe(0);
    expect(res.headers.get("retry-after")).toBe("1");
  });
});

describe("upstream proxy", () => {
  let upstream: Server;
  let upstreamUrl: string;

  beforeAll(async () => {
    upstream = createServer((req, res) => {
      const range = parseRange(req.headers.range, blob.length);
      res.setHeader("Content-Type", "application/octet-stream");
      res.setHeader("Accept-Ranges", "bytes");
      if (range === "invalid") {
        res.statusCode = 416;
        res.end();
        return;
      }
      const body = range ? blob.subarray(range.start, range.end + 1) : blob;
      if (range) {
        res.statusCode = 206;
        res.setHeader(
          "Content-Range",
          `bytes ${range.start}-${range.end}/${blob.length}`,
        );
      }
      res.setHeader("Content-Length", String(body.length));
      res.end(req.method === "HEAD" ? undefined : body);
    });
    await new Promise<void>((resolve) => upstream.listen(0, "127.0.0.1", resolve));
    const address = upstream.address();
    upstreamUrl = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
  });

  afterEach(async () => {
    void 0;
  });

  it("paces proxied responses and keeps range replies", async () => {
    const dir = await writeScript("test-steady", steadyScript(4000));
    const { base } = await startLab({ upstream: upstreamUrl, scriptsDir: dir });
    await startRun(base, "test-steady");
    const size = 1_500_000;
    const res = await download(base + "/anything.bin", {
      headers: { range: `bytes=100-${size + 99}` },
    });
    expect(res.status).toBe(206);
    expect(res.headers.get("content-range")).toBe(
      `bytes 100-${size + 99}/${BLOB_SIZE}`,
    );
    expect(res.body.equals(blob.subarray(100, size + 100))).toBe(true);
    const rate = kbps(res.bytes, res.end - res.start);
    console.log(`upstream proxy: target 4000 kbps, observed ${rate.toFixed(0)} kbps`);
    expect(rate / 4000).toBeGreaterThan(0.85);
    expect(rate / 4000).toBeLessThan(1.15);
    await new Promise<void>((resolve) => upstream.close(() => resolve()));
  });

  it("refuses an upstream that is not on localhost", async () => {
    await expect(LabServer.create({ upstream: "http://example.com" })).rejects.toThrow(
      /localhost/,
    );
  });
});

describe("binding and routes", () => {
  it("listens on 127.0.0.1 only", async () => {
    const lab = await LabServer.create({ mediaDir: fixtures });
    const port = await lab.listen(0);
    cleanups.push(() => lab.close());
    const address = await new Promise<string>((resolve) => {
      const socket = createConnection({ port, host: "127.0.0.1" }, () => {
        resolve("connected");
        socket.end();
      });
      socket.on("error", () => resolve("refused"));
    });
    expect(address).toBe("connected");
    const external = Object.values(networkInterfaces())
      .flat()
      .find((info) => info && info.family === "IPv4" && !info.internal);
    if (external) {
      const reachable = await new Promise<string>((resolve) => {
        const socket = createConnection({ port, host: external.address }, () => {
          resolve("connected");
          socket.end();
        });
        socket.on("error", () => resolve("refused"));
      });
      expect(reachable).toBe("refused");
    }
  });

  it("serves media under /media/ and player files unpaced under /__lab/static/", async () => {
    const { base } = await startLab({
      mediaDir: fixtures,
      staticDir: fixtures,
      script: "steady-constrained",
    });
    await startRun(base, "steady-constrained");
    const media = await download(base + "/media/small.bin");
    expect(media.status).toBe(200);
    expect(media.bytes).toBe(65536);
    // 64 KiB at 1.5 Mbps takes about 350 ms when paced.
    expect(media.end - media.start).toBeGreaterThan(250);

    const stat = await download(base + "/__lab/static/small.bin");
    expect(stat.status).toBe(200);
    expect(stat.bytes).toBe(65536);
    expect(stat.end - stat.start).toBeLessThan(200);
  });

  it("counts bytes served while a response is still in flight", async () => {
    const { base } = await startLab({ mediaDir: fixtures });
    await startRun(base, "steady-constrained");
    const controller = new AbortController();
    const pending = fetch(base + "/blob.bin", { signal: controller.signal })
      .then((res) => res.arrayBuffer())
      .catch(() => undefined);
    await new Promise((resolve) => setTimeout(resolve, 1000));
    const status = (await (await fetch(base + "/__lab/status")).json()) as {
      bytes_served: number;
    };
    controller.abort();
    await pending;
    expect(status.bytes_served).toBeGreaterThan(100_000);
  });
});
