import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";

import { describe, expect, it } from "vitest";

import {
  parseRange,
  resolveMediaDir,
  resolveMediaFile,
  serveMediaFile,
} from "../media-server.js";

describe("media directory resolution", () => {
  it("prefers BUFFERLESS_MEDIA_DIR", () => {
    expect(resolveMediaDir({ BUFFERLESS_MEDIA_DIR: "/data/media" }, [])).toBe(
      "/data/media",
    );
  });

  it("falls back to the first existing default", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "bufferless-media-"));
    expect(resolveMediaDir({}, ["/nonexistent/bufferless", dir])).toBe(dir);
  });

  it("returns null when nothing is configured or present", () => {
    expect(resolveMediaDir({}, ["/nonexistent/bufferless"])).toBeNull();
  });
});

describe("range parsing", () => {
  it("returns null without a range header", () => {
    expect(parseRange(undefined, 100)).toBeNull();
  });

  it("parses open and closed ranges", () => {
    expect(parseRange("bytes=10-", 100)).toEqual({ start: 10, end: 99 });
    expect(parseRange("bytes=10-19", 100)).toEqual({ start: 10, end: 19 });
    expect(parseRange("bytes=10-500", 100)).toEqual({ start: 10, end: 99 });
  });

  it("parses suffix ranges", () => {
    expect(parseRange("bytes=-10", 100)).toEqual({ start: 90, end: 99 });
  });

  it("rejects unsatisfiable ranges", () => {
    expect(parseRange("bytes=100-", 100)).toBe("invalid");
    expect(parseRange("bytes=20-10", 100)).toBe("invalid");
  });
});

describe("path handling", () => {
  it("keeps requests inside the media directory", () => {
    expect(resolveMediaFile("/srv/media", "big-buck-bunny/manifest.mpd")).toBe(
      "/srv/media/big-buck-bunny/manifest.mpd",
    );
    expect(resolveMediaFile("/srv/media", "../secret")).toBeNull();
    expect(resolveMediaFile("/srv/media", "%2e%2e/secret")).toBeNull();
  });
});

interface Recorded {
  statusCode: number;
  headers: Record<string, string>;
  body: Buffer[];
}

function fakeResponse(recorded: Recorded): ServerResponse {
  return {
    set statusCode(value: number) {
      recorded.statusCode = value;
    },
    get statusCode() {
      return recorded.statusCode;
    },
    setHeader(name: string, value: string) {
      recorded.headers[name.toLowerCase()] = value;
    },
    end(chunk?: string) {
      if (chunk) recorded.body.push(Buffer.from(chunk));
    },
    destroy() {},
  } as unknown as ServerResponse;
}

describe("serving media files", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "bufferless-media-"));
  mkdirSync(path.join(dir, "clip"));
  writeFileSync(path.join(dir, "clip", "manifest.mpd"), "<MPD/>");
  writeFileSync(path.join(dir, "clip", "progressive.mp4"), "0123456789");

  it("serves the manifest with the DASH content type", async () => {
    const recorded: Recorded = { statusCode: 200, headers: {}, body: [] };
    serveMediaFile(
      dir,
      { method: "HEAD", headers: {} } as IncomingMessage,
      fakeResponse(recorded),
      "clip/manifest.mpd",
    );
    expect(recorded.statusCode).toBe(200);
    expect(recorded.headers["content-type"]).toBe("application/dash+xml");
    expect(recorded.headers["content-length"]).toBe("6");
  });

  it("answers range requests with 206 for seeking in the MP4", async () => {
    const recorded: Recorded = { statusCode: 200, headers: {}, body: [] };
    serveMediaFile(
      dir,
      { method: "HEAD", headers: { range: "bytes=2-5" } } as unknown as IncomingMessage,
      fakeResponse(recorded),
      "clip/progressive.mp4",
    );
    expect(recorded.statusCode).toBe(206);
    expect(recorded.headers["content-range"]).toBe("bytes 2-5/10");
    expect(recorded.headers["content-length"]).toBe("4");
    expect(recorded.headers["content-type"]).toBe("video/mp4");
  });

  it("returns 404 for missing files", () => {
    const recorded: Recorded = { statusCode: 200, headers: {}, body: [] };
    serveMediaFile(
      dir,
      { method: "GET", headers: {} } as IncomingMessage,
      fakeResponse(recorded),
      "clip/missing.m4s",
    );
    expect(recorded.statusCode).toBe(404);
  });
});
