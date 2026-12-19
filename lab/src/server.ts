import { stat } from "node:fs/promises";
import {
  createServer,
  request as httpRequest,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import { request as httpsRequest } from "node:https";
import { appendFile, open, readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { SharedPacer, type PacedStream } from "./pacer.js";
import { RateSchedule, parseScript, type NetworkScript } from "./scripts.js";

export const LOOPBACK_HOST = "127.0.0.1";
export const LAB_PREFIX = "/__lab/";
/** Media is also reachable under this prefix, which matches the player's dev server. */
export const MEDIA_PREFIX = "/media/";
const TICK_MS = 2;
const READ_AHEAD_BYTES = 256 * 1024;

const CONTENT_TYPES: Record<string, string> = {
  ".mpd": "application/dash+xml",
  ".m4s": "video/iso.segment",
  ".mp4": "video/mp4",
  ".m4a": "audio/mp4",
  ".json": "application/json",
  ".vtt": "text/vtt",
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
};

export interface ByteRange {
  start: number;
  end: number;
}

/** Parses a single "bytes=" range. Returns null for no usable range, "invalid" if unsatisfiable. */
export function parseRange(
  header: string | undefined,
  size: number,
): ByteRange | null | "invalid" {
  if (!header) {
    return null;
  }
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!match) {
    // Multi-range and unknown units are ignored, as RFC 9110 allows.
    return null;
  }
  const [, startText = "", endText = ""] = match;
  if (startText === "" && endText === "") {
    return null;
  }
  if (startText === "") {
    const suffix = Number(endText);
    if (suffix === 0) {
      return "invalid";
    }
    return { start: Math.max(0, size - suffix), end: size - 1 };
  }
  const start = Number(startText);
  const end = endText === "" ? size - 1 : Math.min(Number(endText), size - 1);
  if (start >= size || start > end) {
    return "invalid";
  }
  return { start, end };
}

/** Maps a URL path to a file inside root, or null if it escapes root. */
export function resolveStaticFile(root: string, urlPath: string): string | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(urlPath);
  } catch {
    return null;
  }
  if (decoded.includes("\0")) {
    return null;
  }
  const base = path.resolve(root);
  const resolved = path.resolve(base, "." + path.posix.normalize("/" + decoded));
  if (resolved !== base && !resolved.startsWith(base + path.sep)) {
    return null;
  }
  return resolved;
}

export interface LabServerOptions {
  /** Directory of packaged media to serve. Exactly one of mediaDir or upstream is required. */
  mediaDir?: string;
  /** Local upstream origin to proxy to, for example http://127.0.0.1:4173. */
  upstream?: string;
  /** Directory holding the script JSON files. Defaults to lab/scripts. */
  scriptsDir?: string;
  /** Script selected at startup. The run clock still waits for POST /__lab/run/start. */
  script?: string;
  seed?: number;
  port?: number;
  /** JSONL file that receives run and request records. */
  logPath?: string;
  /** Directory served without pacing under /__lab/static/, for the player app. */
  staticDir?: string;
  /**
   * Directory served without pacing at the server root (everything except
   * /__lab/ and /media/), so a built SPA and its assets share the same origin
   * as paced /media/ requests.
   */
  appDir?: string;
}

export interface RunStatus {
  running: boolean;
  script: string | null;
  version: string | null;
  schema_version: number | null;
  seed: number | null;
  run_id: number;
  elapsed_ms: number;
  bytes_served: number;
  active_requests: number;
  target_kbps: number | null;
  outage: "stall" | "drop" | null;
}

interface ActiveRun {
  id: number;
  schedule: RateSchedule;
  startedAt: number;
  bytesAtStart: number;
}

interface BodySource {
  status: number;
  headers: Record<string, string>;
  length: number;
  read(maxBytes: number): Promise<Buffer | null>;
  close(): void;
}

let nextStreamId = 1;

/** A response body that is released through the shared pacer. */
class PacedResponse implements PacedStream {
  readonly id = nextStreamId++;
  private buffer: Buffer = Buffer.alloc(0);
  private reading = false;
  private sourceEnded = false;
  private blocked = false;
  private finished = false;
  bytesSent = 0;
  counted = 0;

  constructor(
    private readonly res: ServerResponse,
    private readonly source: BodySource,
    private readonly pacer: SharedPacer,
    private readonly onDone: (stream: PacedResponse, outcome: string) => void,
  ) {}

  start(): void {
    this.pacer.add(this);
    this.fill();
  }

  write(maxBytes: number): number {
    if (this.finished) {
      return 0;
    }
    if (this.buffer.length === 0) {
      if (this.sourceEnded) {
        this.finish("completed");
        return 0;
      }
      this.fill();
      return 0;
    }
    if (this.blocked) {
      return 0;
    }
    const size = Math.min(maxBytes, this.buffer.length);
    const chunk = this.buffer.subarray(0, size);
    this.buffer = this.buffer.subarray(size);
    this.bytesSent += size;
    const ok = this.res.write(chunk);
    if (!ok) {
      this.blocked = true;
      this.res.once("drain", () => {
        this.blocked = false;
        this.pacer.resume(this.id);
      });
    }
    if (this.buffer.length < READ_AHEAD_BYTES / 2) {
      this.fill();
    }
    if (this.buffer.length === 0 && this.sourceEnded) {
      this.finish("completed");
    }
    return size;
  }

  drop(): void {
    if (this.finished) {
      return;
    }
    this.finished = true;
    this.pacer.remove(this.id);
    this.source.close();
    this.res.destroy();
    this.onDone(this, "dropped");
  }

  abort(): void {
    if (this.finished) {
      return;
    }
    this.finished = true;
    this.pacer.remove(this.id);
    this.source.close();
    this.onDone(this, "aborted");
  }

  private finish(outcome: string): void {
    if (this.finished) {
      return;
    }
    this.finished = true;
    this.pacer.remove(this.id);
    this.source.close();
    this.res.end();
    this.onDone(this, outcome);
  }

  private fill(): void {
    if (this.reading || this.sourceEnded || this.finished) {
      return;
    }
    if (this.buffer.length >= READ_AHEAD_BYTES) {
      return;
    }
    this.reading = true;
    this.source
      .read(64 * 1024)
      .then((chunk) => {
        this.reading = false;
        if (this.finished) {
          return;
        }
        if (chunk === null || chunk.length === 0) {
          this.sourceEnded = true;
        } else {
          this.buffer =
            this.buffer.length === 0 ? chunk : Buffer.concat([this.buffer, chunk]);
        }
        if (this.buffer.length === 0 && this.sourceEnded && this.bytesSent === 0) {
          this.finish("completed");
          return;
        }
        this.pacer.resume(this.id);
        this.fill();
      })
      .catch(() => {
        this.reading = false;
        this.sourceEnded = true;
        if (!this.finished && this.buffer.length === 0) {
          this.finish("read_error");
        }
      });
  }
}

async function fileSource(
  file: string,
  start: number,
  length: number,
  status: number,
  headers: Record<string, string>,
): Promise<BodySource> {
  const handle = await open(file, "r");
  let position = start;
  let remaining = length;
  let closed = false;
  return {
    status,
    headers,
    length,
    async read(maxBytes) {
      if (closed || remaining <= 0) {
        return null;
      }
      const size = Math.min(maxBytes, remaining);
      const buffer = Buffer.allocUnsafe(size);
      const { bytesRead } = await handle.read(buffer, 0, size, position);
      if (bytesRead === 0) {
        return null;
      }
      position += bytesRead;
      remaining -= bytesRead;
      return buffer.subarray(0, bytesRead);
    },
    close() {
      if (!closed) {
        closed = true;
        void handle.close().catch(() => undefined);
      }
    },
  };
}

export class LabServer {
  private readonly server: Server;
  private readonly scripts = new Map<string, NetworkScript>();
  private readonly pacer: SharedPacer;
  private readonly streams = new Set<PacedResponse>();
  private run: ActiveRun | null = null;
  private selected: RateSchedule | null = null;
  private runCounter = 0;
  private bytesServed = 0;
  private bytesAtRunStart = 0;
  private timer: NodeJS.Timeout | null = null;
  private logQueue: Promise<void> = Promise.resolve();
  private requestCounter = 0;

  private constructor(
    private readonly options: LabServerOptions,
    scripts: NetworkScript[],
  ) {
    for (const script of scripts) {
      this.scripts.set(script.name, script);
    }
    this.pacer = new SharedPacer(null, () => performance.now());
    if (options.script) {
      this.selected = this.scheduleFor(options.script, options.seed);
    }
    this.server = createServer((req, res) => {
      this.handle(req, res).catch(() => {
        if (!res.headersSent) {
          res.statusCode = 500;
          res.end("Internal error");
        } else {
          res.destroy();
        }
      });
    });
  }

  static async create(options: LabServerOptions): Promise<LabServer> {
    if (!options.mediaDir && !options.upstream) {
      throw new Error("Set a media directory or an upstream origin.");
    }
    if (options.mediaDir && options.upstream) {
      throw new Error("Set either a media directory or an upstream origin, not both.");
    }
    if (options.upstream) {
      const url = new URL(options.upstream);
      if (!isLoopbackName(url.hostname)) {
        throw new Error("The upstream origin must be on localhost.");
      }
    }
    if (options.mediaDir) {
      const info = await stat(options.mediaDir).catch(() => null);
      if (!info || !info.isDirectory()) {
        throw new Error(`Media directory not found: ${options.mediaDir}`);
      }
    }
    const scripts = await loadScripts(options.scriptsDir ?? defaultScriptsDir());
    return new LabServer(options, scripts);
  }

  listScripts(): NetworkScript[] {
    return [...this.scripts.values()];
  }

  private scheduleFor(name: string, seed?: number): RateSchedule {
    const script = this.scripts.get(name);
    if (!script) {
      throw new Error(
        `Unknown script "${name}". Known scripts: ${[...this.scripts.keys()].join(", ")}`,
      );
    }
    return new RateSchedule(script, seed ?? script.default_seed);
  }

  async listen(port = this.options.port ?? 0): Promise<number> {
    await new Promise<void>((resolve, reject) => {
      this.server.once("error", reject);
      this.server.listen(port, LOOPBACK_HOST, () => {
        this.server.off("error", reject);
        resolve();
      });
    });
    this.timer = setInterval(() => this.tick(), TICK_MS);
    const address = this.server.address();
    return typeof address === "object" && address ? address.port : port;
  }

  async close(): Promise<void> {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    for (const stream of this.streams) {
      stream.abort();
    }
    this.server.closeAllConnections();
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
    await this.logQueue;
  }

  private elapsedMs(): number {
    return this.run ? performance.now() - this.run.startedAt : 0;
  }

  private tick(): void {
    this.pacer.tick(this.elapsedMs(), this.run !== null);
  }

  /** Bytes written to paced responses so far, including responses still in flight. */
  private liveBytes(): number {
    let total = this.bytesServed;
    for (const stream of this.streams) {
      total += stream.bytesSent - stream.counted;
    }
    return total;
  }

  status(): RunStatus {
    const schedule = this.run?.schedule ?? this.selected;
    const elapsed = this.elapsedMs();
    return {
      running: this.run !== null,
      script: schedule?.script.name ?? null,
      version: schedule?.script.version ?? null,
      schema_version: schedule?.script.schema_version ?? null,
      seed: schedule?.seed ?? null,
      run_id: this.run?.id ?? 0,
      elapsed_ms: Math.round(elapsed),
      bytes_served: this.run ? this.liveBytes() - this.bytesAtRunStart : 0,
      active_requests: this.streams.size,
      target_kbps: schedule && this.run ? schedule.rateKbpsAt(elapsed) : null,
      outage: schedule && this.run ? (schedule.outageAt(elapsed)?.mode ?? null) : null,
    };
  }

  startRun(scriptName?: string, seed?: number): RunStatus {
    const name = scriptName ?? this.selected?.script.name;
    if (!name) {
      throw new Error(
        'No script selected. Pass "script" or start the lab with --script.',
      );
    }
    const schedule =
      scriptName === undefined && seed === undefined && this.selected
        ? this.selected
        : this.scheduleFor(
            name,
            seed ?? (scriptName === undefined ? this.selected?.seed : undefined),
          );
    this.selected = schedule;
    this.runCounter += 1;
    this.run = {
      id: this.runCounter,
      schedule,
      startedAt: performance.now(),
      bytesAtStart: 0,
    };
    this.bytesAtRunStart = this.liveBytes();
    this.pacer.reset(schedule);
    this.log({
      type: "run_start",
      run_id: this.run.id,
      script: schedule.script.name,
      script_version: schedule.script.version,
      schema_version: schedule.script.schema_version,
      seed: schedule.seed,
      time: new Date().toISOString(),
    });
    return this.status();
  }

  stopRun(): RunStatus {
    if (this.run) {
      const status = this.status();
      this.log({
        type: "run_stop",
        run_id: this.run.id,
        script: status.script,
        script_version: status.version,
        seed: status.seed,
        elapsed_ms: status.elapsed_ms,
        bytes_served: status.bytes_served,
        time: new Date().toISOString(),
      });
      this.run = null;
      this.pacer.reset(null);
    }
    return this.status();
  }

  private log(record: Record<string, unknown>): void {
    const logPath = this.options.logPath;
    if (!logPath) {
      return;
    }
    const line = JSON.stringify(record) + "\n";
    this.logQueue = this.logQueue
      .then(() => appendFile(logPath, line))
      .catch(() => undefined);
  }

  private cors(res: ServerResponse): void {
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Methods", "GET, HEAD, POST, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Range, Content-Type");
    res.setHeader(
      "Access-Control-Expose-Headers",
      "Content-Length, Content-Range, Accept-Ranges",
    );
    res.setHeader("Cache-Control", "no-store");
  }

  private json(res: ServerResponse, status: number, body: unknown): void {
    res.statusCode = status;
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify(body));
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? "/", "http://localhost");
    const pathname = url.pathname;
    this.cors(res);

    if (req.method === "OPTIONS") {
      res.statusCode = 204;
      res.end();
      return;
    }

    if (pathname.startsWith(LAB_PREFIX)) {
      await this.handleControl(req, res, pathname);
      return;
    }

    if (req.method !== "GET" && req.method !== "HEAD") {
      res.statusCode = 405;
      res.setHeader("Allow", "GET, HEAD, OPTIONS");
      res.end();
      return;
    }

    if (this.options.appDir && !pathname.startsWith(MEDIA_PREFIX)) {
      const appPath = pathname.endsWith("/") ? pathname + "index.html" : pathname;
      await this.serveFile(req, res, appPath, this.options.appDir, false);
      return;
    }

    if (this.options.mediaDir) {
      const mediaPath = pathname.startsWith(MEDIA_PREFIX)
        ? pathname.slice(MEDIA_PREFIX.length - 1)
        : pathname;
      await this.serveFile(req, res, mediaPath, this.options.mediaDir, true);
    } else {
      await this.proxyUpstream(req, res, pathname + url.search);
    }
  }

  private async readJson(req: IncomingMessage): Promise<unknown> {
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of req) {
      size += (chunk as Buffer).length;
      if (size > 64 * 1024) {
        throw new Error("Request body too large");
      }
      chunks.push(chunk as Buffer);
    }
    const text = Buffer.concat(chunks).toString("utf8").trim();
    return text === "" ? {} : JSON.parse(text);
  }

  private async handleControl(
    req: IncomingMessage,
    res: ServerResponse,
    pathname: string,
  ): Promise<void> {
    if (pathname.startsWith("/__lab/static/")) {
      if (!this.options.staticDir) {
        this.json(res, 404, { error: "No static directory configured" });
        return;
      }
      if (req.method !== "GET" && req.method !== "HEAD") {
        res.statusCode = 405;
        res.end();
        return;
      }
      let relative = pathname.slice("/__lab/static".length);
      if (relative.endsWith("/")) {
        relative += "index.html";
      }
      await this.serveFile(req, res, relative, this.options.staticDir, false);
      return;
    }

    if (pathname === "/__lab/status" && req.method === "GET") {
      this.json(res, 200, this.status());
      return;
    }
    if (pathname === "/__lab/scripts" && req.method === "GET") {
      this.json(
        res,
        200,
        this.listScripts().map((script) => ({
          name: script.name,
          version: script.version,
          schema_version: script.schema_version,
          default_seed: script.default_seed,
          description: script.description,
        })),
      );
      return;
    }
    if (pathname === "/__lab/run/start" && req.method === "POST") {
      let body: unknown;
      try {
        body = await this.readJson(req);
      } catch {
        this.json(res, 400, { error: "Body must be JSON" });
        return;
      }
      const fields = (body ?? {}) as { script?: unknown; seed?: unknown };
      if (fields.script !== undefined && typeof fields.script !== "string") {
        this.json(res, 400, { error: '"script" must be a string' });
        return;
      }
      if (
        fields.seed !== undefined &&
        (typeof fields.seed !== "number" ||
          !Number.isInteger(fields.seed) ||
          fields.seed < 0 ||
          fields.seed > 0xffffffff)
      ) {
        this.json(res, 400, { error: '"seed" must be an integer from 0 to 2^32 - 1' });
        return;
      }
      try {
        this.json(res, 200, this.startRun(fields.script, fields.seed));
      } catch (error) {
        this.json(res, 400, { error: (error as Error).message });
      }
      return;
    }
    if (pathname === "/__lab/run/stop" && req.method === "POST") {
      this.json(res, 200, this.stopRun());
      return;
    }
    this.json(res, 404, { error: "Unknown lab endpoint" });
  }

  private sendPaced(
    req: IncomingMessage,
    res: ServerResponse,
    source: BodySource,
    pathname: string,
    paced: boolean,
    rangeHeader: string | undefined,
  ): void {
    const startedAt = new Date();
    const startedTrace = this.elapsedMs();
    const runAtStart = this.run;
    const requestId = ++this.requestCounter;
    const record = (
      stream: PacedResponse | null,
      outcome: string,
      statusOverride?: number,
    ) => {
      if (stream) {
        this.streams.delete(stream);
      }
      const schedule = runAtStart?.schedule ?? this.selected;
      this.log({
        type: "request",
        request_id: requestId,
        run_id: runAtStart?.id ?? 0,
        method: req.method,
        url: pathname,
        range: rangeHeader ?? null,
        status: statusOverride ?? source.status,
        bytes: stream?.bytesSent ?? 0,
        started_at: startedAt.toISOString(),
        ended_at: new Date().toISOString(),
        trace_start_ms: Math.round(startedTrace),
        trace_end_ms: Math.round(
          runAtStart ? performance.now() - runAtStart.startedAt : 0,
        ),
        duration_ms: Math.round(Date.now() - startedAt.getTime()),
        outcome,
        paced: paced && runAtStart !== null,
        script: schedule?.script.name ?? null,
        script_version: schedule?.script.version ?? null,
        seed: schedule?.seed ?? null,
      });
    };

    const latency = paced && this.run ? this.run.schedule.nextLatencyMs() : 0;

    const begin = () => {
      if (res.destroyed) {
        source.close();
        record(null, "aborted");
        return;
      }
      if (
        paced &&
        this.run &&
        this.run.schedule.outageAt(this.elapsedMs())?.mode === "drop"
      ) {
        source.close();
        res.statusCode = 503;
        res.setHeader("Content-Type", "text/plain; charset=utf-8");
        res.setHeader("Content-Length", "0");
        res.setHeader("Retry-After", "1");
        res.end();
        record(null, "dropped", 503);
        return;
      }
      res.statusCode = source.status;
      for (const [key, value] of Object.entries(source.headers)) {
        res.setHeader(key, value);
      }
      res.setHeader("Content-Length", String(source.length));
      if (req.method === "HEAD" || source.length === 0) {
        source.close();
        res.end();
        record(null, "completed");
        return;
      }
      res.flushHeaders();
      const stream = new PacedResponse(res, source, this.pacer, (done, outcome) => {
        this.bytesServed += done.bytesSent - done.counted;
        done.counted = done.bytesSent;
        record(done, outcome);
      });
      this.streams.add(stream);
      res.on("close", () => {
        if (!res.writableFinished) {
          stream.abort();
        }
      });
      stream.start();
    };

    if (latency > 0) {
      setTimeout(begin, latency);
    } else {
      begin();
    }
  }

  private async serveFile(
    req: IncomingMessage,
    res: ServerResponse,
    pathname: string,
    root: string,
    paced: boolean,
  ): Promise<void> {
    const file = resolveStaticFile(root, pathname);
    const info = file ? await stat(file).catch(() => null) : null;
    if (!file || !info || !info.isFile()) {
      res.statusCode = 404;
      res.setHeader("Content-Type", "text/plain; charset=utf-8");
      res.end("Not found");
      return;
    }
    const size = info.size;
    res.setHeader(
      "Content-Type",
      CONTENT_TYPES[path.extname(file).toLowerCase()] ?? "application/octet-stream",
    );
    res.setHeader("Accept-Ranges", "bytes");

    const range = parseRange(req.headers.range, size);
    if (range === "invalid") {
      res.statusCode = 416;
      res.setHeader("Content-Range", `bytes */${size}`);
      res.setHeader("Content-Length", "0");
      res.end();
      return;
    }
    const start = range ? range.start : 0;
    const end = range ? range.end : size - 1;
    const length = Math.max(0, end - start + 1);
    const headers: Record<string, string> = {};
    if (range) {
      headers["Content-Range"] = `bytes ${start}-${end}/${size}`;
    }
    const source = await fileSource(
      file,
      start,
      req.method === "HEAD" ? 0 : length,
      range ? 206 : 200,
      headers,
    );
    if (req.method === "HEAD") {
      res.statusCode = range ? 206 : 200;
      for (const [key, value] of Object.entries(headers)) {
        res.setHeader(key, value);
      }
      res.setHeader("Content-Length", String(length));
      source.close();
      res.end();
      return;
    }
    if (!paced) {
      await this.sendUnpaced(res, source);
      return;
    }
    this.sendPaced(req, res, source, pathname, paced, req.headers.range);
  }

  /** Writes a body straight through, for player files that should not use the run budget. */
  private async sendUnpaced(res: ServerResponse, source: BodySource): Promise<void> {
    res.statusCode = source.status;
    for (const [key, value] of Object.entries(source.headers)) {
      res.setHeader(key, value);
    }
    res.setHeader("Content-Length", String(source.length));
    try {
      for (;;) {
        const chunk = await source.read(64 * 1024);
        if (!chunk) {
          break;
        }
        if (!res.write(chunk)) {
          await new Promise<void>((resolve) => res.once("drain", () => resolve()));
        }
        if (res.destroyed) {
          break;
        }
      }
      res.end();
    } finally {
      source.close();
    }
  }

  private async proxyUpstream(
    req: IncomingMessage,
    res: ServerResponse,
    target: string,
  ): Promise<void> {
    const upstream = new URL(this.options.upstream!);
    const headers: Record<string, string> = {};
    if (req.headers.range) {
      headers.range = req.headers.range;
    }
    const send = upstream.protocol === "https:" ? httpsRequest : httpRequest;
    const upstreamRes = await new Promise<IncomingMessage | null>((resolve) => {
      const outgoing = send(
        {
          protocol: upstream.protocol,
          hostname: upstream.hostname,
          port: upstream.port,
          method: req.method,
          path: upstream.pathname.replace(/\/$/, "") + target || "/",
          headers,
        },
        (incoming) => resolve(incoming),
      );
      outgoing.on("error", () => resolve(null));
      outgoing.end();
    });
    if (!upstreamRes) {
      res.statusCode = 502;
      res.end("Upstream unavailable");
      return;
    }
    for (const key of [
      "content-type",
      "content-range",
      "accept-ranges",
      "etag",
      "last-modified",
    ]) {
      const value = upstreamRes.headers[key];
      if (typeof value === "string") {
        res.setHeader(key, value);
      }
    }
    const status = upstreamRes.statusCode ?? 502;
    if (req.method === "HEAD" || status === 304 || status === 204) {
      res.statusCode = status;
      const length = upstreamRes.headers["content-length"];
      if (typeof length === "string") {
        res.setHeader("Content-Length", length);
      }
      upstreamRes.resume();
      res.end();
      return;
    }
    const declared = upstreamRes.headers["content-length"];
    if (typeof declared === "string" && /^\d+$/.test(declared)) {
      // Stream from upstream as the pacer asks for bytes, so large files are not buffered.
      const source = streamSource(upstreamRes, status, Number(declared));
      this.sendPaced(req, res, source, target, true, req.headers.range);
      return;
    }
    // Chunked upstream response: read it fully so Content-Length is known.
    const chunks: Buffer[] = [];
    for await (const chunk of upstreamRes) {
      chunks.push(chunk as Buffer);
    }
    const body = Buffer.concat(chunks);
    this.sendPaced(
      req,
      res,
      memorySource(body, status),
      target,
      true,
      req.headers.range,
    );
  }
}

function streamSource(
  upstreamRes: IncomingMessage,
  status: number,
  length: number,
): BodySource {
  const iterator = upstreamRes[Symbol.asyncIterator]();
  let pending: Buffer = Buffer.alloc(0);
  let ended = false;
  let delivered = 0;
  return {
    status,
    headers: {},
    length,
    async read(maxBytes) {
      while (pending.length === 0 && !ended) {
        const next = await iterator.next();
        if (next.done) {
          ended = true;
          break;
        }
        pending = next.value as Buffer;
      }
      if (pending.length === 0 || delivered >= length) {
        return null;
      }
      const size = Math.min(maxBytes, pending.length, length - delivered);
      const chunk = pending.subarray(0, size);
      pending = pending.subarray(size);
      delivered += size;
      return chunk;
    },
    close() {
      upstreamRes.destroy();
    },
  };
}

function memorySource(body: Buffer, status: number): BodySource {
  let offset = 0;
  return {
    status,
    headers: {},
    length: body.length,
    async read(maxBytes) {
      if (offset >= body.length) {
        return null;
      }
      const chunk = body.subarray(offset, offset + maxBytes);
      offset += chunk.length;
      return chunk;
    },
    close() {
      // Nothing to release.
    },
  };
}

function isLoopbackName(hostname: string): boolean {
  return hostname === "127.0.0.1" || hostname === "localhost" || hostname === "[::1]";
}

export function defaultScriptsDir(): string {
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "scripts");
}

export async function loadScripts(dir: string): Promise<NetworkScript[]> {
  const files = (await readdir(dir)).filter((file) => file.endsWith(".json")).sort();
  const scripts: NetworkScript[] = [];
  for (const file of files) {
    const full = path.join(dir, file);
    const text = await readFile(full, "utf8");
    scripts.push(parseScript(JSON.parse(text), file));
  }
  return scripts;
}

export async function loadScriptFile(file: string): Promise<NetworkScript> {
  return parseScript(JSON.parse(await readFile(file, "utf8")), path.basename(file));
}
