import { createReadStream, existsSync, statSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

import type { Connect, Plugin } from "vite";

export const MEDIA_ROUTE = "/media/";

const CONTENT_TYPES: Record<string, string> = {
  ".mpd": "application/dash+xml",
  ".m4s": "video/iso.segment",
  ".mp4": "video/mp4",
  ".m4a": "audio/mp4",
  ".json": "application/json",
  ".vtt": "text/vtt",
};

const here = path.dirname(fileURLToPath(import.meta.url));

/**
 * Picks the directory served under /media. BUFFERLESS_MEDIA_DIR wins; otherwise
 * the first existing default is used.
 */
export function resolveMediaDir(
  env: NodeJS.ProcessEnv = process.env,
  candidates: string[] = [
    "/workspace/bufferless-media-out",
    path.resolve(here, "..", "media", "out"),
  ],
): string | null {
  const configured = env.BUFFERLESS_MEDIA_DIR?.trim();
  if (configured) {
    return path.resolve(configured);
  }
  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return candidate;
    }
  }
  return null;
}

export interface ByteRange {
  start: number;
  end: number;
}

/** Parses a single "bytes=" range. Returns null for no range, "invalid" if unsatisfiable. */
export function parseRange(
  header: string | undefined,
  size: number,
): ByteRange | null | "invalid" {
  if (!header) {
    return null;
  }
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!match) {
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

export function resolveMediaFile(mediaDir: string, urlPath: string): string | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(urlPath);
  } catch {
    return null;
  }
  const relative = decoded.replace(/^\/+/, "");
  const resolved = path.resolve(mediaDir, relative);
  const root = path.resolve(mediaDir);
  if (resolved !== root && !resolved.startsWith(root + path.sep)) {
    return null;
  }
  return resolved;
}

export function serveMediaFile(
  mediaDir: string,
  req: IncomingMessage,
  res: ServerResponse,
  urlPath: string,
): void {
  const file = resolveMediaFile(mediaDir, urlPath);
  if (!file || !existsSync(file) || !statSync(file).isFile()) {
    res.statusCode = 404;
    res.end("Not found");
    return;
  }
  const size = statSync(file).size;
  const type =
    CONTENT_TYPES[path.extname(file).toLowerCase()] ?? "application/octet-stream";
  res.setHeader("Content-Type", type);
  res.setHeader("Accept-Ranges", "bytes");
  res.setHeader("Cache-Control", "no-cache");

  const range = parseRange(req.headers.range, size);
  if (range === "invalid") {
    res.statusCode = 416;
    res.setHeader("Content-Range", "bytes */" + size);
    res.end();
    return;
  }

  const start = range ? range.start : 0;
  const end = range ? range.end : size - 1;
  if (range) {
    res.statusCode = 206;
    res.setHeader("Content-Range", "bytes " + start + "-" + end + "/" + size);
  }
  res.setHeader("Content-Length", String(Math.max(0, end - start + 1)));

  if (req.method === "HEAD" || size === 0) {
    res.end();
    return;
  }
  const stream = createReadStream(file, { start, end });
  stream.on("error", () => {
    res.destroy();
  });
  stream.pipe(res);
}

export function createMediaMiddleware(
  mediaDir: string | null,
): Connect.NextHandleFunction {
  return (req, res, next) => {
    const url = req.url ?? "";
    const pathname = url.split("?")[0] ?? "";
    if (!pathname.startsWith(MEDIA_ROUTE)) {
      next();
      return;
    }
    if (req.method !== "GET" && req.method !== "HEAD") {
      res.statusCode = 405;
      res.end();
      return;
    }
    if (!mediaDir) {
      res.statusCode = 404;
      res.end("No media directory configured. Set BUFFERLESS_MEDIA_DIR.");
      return;
    }
    serveMediaFile(mediaDir, req, res, pathname.slice(MEDIA_ROUTE.length));
  };
}

/** Serves packaged media from BUFFERLESS_MEDIA_DIR under /media in dev and preview. */
export function mediaServerPlugin(mediaDir: string | null = resolveMediaDir()): Plugin {
  return {
    name: "bufferless-media-server",
    configureServer(server) {
      server.middlewares.use(createMediaMiddleware(mediaDir));
    },
    configurePreviewServer(server) {
      server.middlewares.use(createMediaMiddleware(mediaDir));
    },
  };
}
