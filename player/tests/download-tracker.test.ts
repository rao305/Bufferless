import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { DownloadTracker } from "../src/instrumentation/download-tracker.js";
import { SegmentIndex } from "../src/instrumentation/segment-index.js";
import { STOCK_POLICY_VERSION } from "../src/instrumentation/types.js";

const base = "/media/big-buck-bunny/";

const indexJson = {
  representations: [
    {
      id: "480p",
      content_type: "video",
      init: { path: "init-480p.m4s", bytes: 857 },
      segments: [
        { number: 1, path: "chunk-480p-00001.m4s", bytes: 387199 },
        { number: 2, path: "chunk-480p-00002.m4s", bytes: 326527 },
      ],
    },
    {
      id: "audio",
      content_type: "audio",
      init: { path: "init-audio.m4s", bytes: 764 },
      segments: [{ number: 1, path: "chunk-audio-00001.m4s", bytes: 34004 }],
    },
  ],
};

function tracker(withIndex = true): DownloadTracker {
  const t = new DownloadTracker({
    runId: "run-1",
    policyVersion: STOCK_POLICY_VERSION,
  });
  if (withIndex) {
    t.setSegmentIndex(SegmentIndex.fromJson(indexJson));
  }
  return t;
}

describe("segment index", () => {
  it("maps init and media segments to their byte sizes", () => {
    const index = SegmentIndex.fromJson(indexJson);
    expect(index.size).toBe(5);
    expect(index.lookup(base + "chunk-480p-00002.m4s")).toMatchObject({
      representationId: "480p",
      mediaType: "video",
      segmentNumber: 2,
      bytes: 326527,
    });
    expect(index.lookup(base + "init-audio.m4s?x=1")).toMatchObject({
      mediaType: "init",
      bytes: 764,
    });
    expect(index.lookup(base + "missing.m4s")).toBeNull();
  });

  it("ignores malformed input", () => {
    expect(SegmentIndex.fromJson(null).size).toBe(0);
    expect(SegmentIndex.fromJson({ representations: "nope" }).size).toBe(0);
  });

  const realIndex = "/workspace/bufferless-media-out/big-buck-bunny/segments.json";
  it("reads the packaged Big Buck Bunny index", () => {
    let raw: string;
    try {
      raw = readFileSync(path.resolve(realIndex), "utf8");
    } catch {
      return;
    }
    const index = SegmentIndex.fromJson(JSON.parse(raw));
    expect(index.size).toBe(299 * 3 + 298 + 4);
    expect(index.lookup(base + "chunk-720p-00001.m4s")?.bytes).toBe(778225);
  });
});

describe("download records", () => {
  it("records a completed segment with identifiers, sizes, and timing", () => {
    const t = tracker();
    const request = {
      url: base + "chunk-480p-00001.m4s",
      mediaType: "video",
      type: "MediaSegment",
      representationId: "480p",
      index: 1,
    };
    t.onRequestStarted(request, 100);
    const record = t.onRequestCompleted(
      { request, response: new ArrayBuffer(387199) },
      350,
    );
    expect(record).toMatchObject({
      runId: "run-1",
      segmentId: "chunk-480p-00001.m4s",
      segmentNumber: 1,
      representationId: "480p",
      mediaType: "video",
      policyVersion: "stock-dashjs-5.3.0",
      modelVersion: null,
      requestedBytes: 387199,
      requestedBytesSource: "index",
      predictedMs: null,
      requestStartMs: 100,
      completionMs: 350,
      durationMs: 250,
      elapsedMs: null,
      transferredBytes: 387199,
      status: "completed",
    });
  });

  it("labels init segments and audio segments", () => {
    const t = tracker();
    const init = {
      url: base + "init-480p.m4s",
      mediaType: "video",
      type: "InitializationSegment",
      representationId: "480p",
    };
    t.onRequestStarted(init, 0);
    expect(
      t.onRequestCompleted({ request: init, response: new ArrayBuffer(857) }, 10),
    ).toMatchObject({ mediaType: "init", segmentNumber: null, requestedBytes: 857 });

    const audio = {
      url: base + "chunk-audio-00001.m4s",
      mediaType: "audio",
      type: "MediaSegment",
      representationId: "audio",
      index: 1,
    };
    t.onRequestStarted(audio, 20);
    expect(
      t.onRequestCompleted({ request: audio, response: new ArrayBuffer(34004) }, 40),
    ).toMatchObject({ mediaType: "audio", representationId: "audio" });
  });

  it("falls back to the response size when the index is missing", () => {
    const t = tracker(false);
    const request = {
      url: base + "chunk-480p-00002.m4s",
      mediaType: "video",
      index: 2,
    };
    t.onRequestStarted(request, 0);
    expect(
      t.onRequestCompleted({ request, response: new ArrayBuffer(326527) }, 50),
    ).toMatchObject({
      requestedBytes: 326527,
      requestedBytesSource: "response",
      status: "completed",
    });
  });

  it("records a failed request as failed", () => {
    const t = tracker();
    const request = { url: base + "chunk-480p-00001.m4s", mediaType: "video" };
    t.onRequestStarted(request, 0);
    const record = t.onRequestCompleted(
      { request, response: null, error: { message: "download error", code: 27 } },
      3000,
    );
    expect(record).toMatchObject({
      status: "failed",
      durationMs: null,
      elapsedMs: 3000,
      reason: "download error",
    });
  });

  it("records a request cancelled by a seek as aborted, not as a zero-duration completion", () => {
    const t = tracker();
    const request = {
      url: base + "chunk-480p-00001.m4s",
      mediaType: "video",
      bytesLoaded: 12000,
    };
    t.onRequestStarted(request, 1000);
    t.onSeek(1300);
    const record = t.onRequestAbandoned({ request, mediaType: "video" }, 1310);
    expect(record).toMatchObject({
      status: "aborted",
      reason: "seek",
      durationMs: null,
      elapsedMs: 310,
      transferredBytes: 12000,
    });
  });

  it("records an ABR abandon as abandoned", () => {
    const t = tracker();
    const request = { url: base + "chunk-480p-00002.m4s", mediaType: "video" };
    t.onRequestStarted(request, 0);
    t.onQualityChangeRequested({ forceAbandon: true, message: "abandon" });
    const record = t.onRequestAbandoned({ request }, 800);
    expect(record).toMatchObject({
      status: "abandoned",
      reason: "abr_abandon",
      durationMs: null,
      elapsedMs: 800,
    });
  });

  it("treats a cancellation with no seek or teardown as an ABR abandon", () => {
    const t = tracker();
    const request = { url: base + "chunk-480p-00002.m4s", mediaType: "video" };
    t.onRequestStarted(request, 0);
    t.onQualityChangeRequested({ message: "normal switch" });
    expect(t.onRequestAbandoned({ request }, 500)?.status).toBe("abandoned");
  });

  it("does not store a completion without data as a completed download", () => {
    const t = tracker();
    const request = { url: base + "chunk-480p-00002.m4s", mediaType: "video" };
    t.onRequestStarted(request, 0);
    const record = t.onRequestCompleted({ request, response: null }, 0);
    expect(record?.status).not.toBe("completed");
    expect(record?.durationMs).toBeNull();
  });

  it("closes requests still open on a source change or page unload as aborted", () => {
    const t = tracker();
    const a = { url: base + "chunk-480p-00001.m4s", mediaType: "video" };
    const b = { url: base + "chunk-audio-00001.m4s", mediaType: "audio" };
    t.onRequestStarted(a, 0);
    t.onRequestStarted(b, 10);
    const closed = t.closeOpenRequests(100, "source_change");
    expect(closed.map((record) => record.status)).toEqual(["aborted", "aborted"]);
    expect(closed.every((record) => record.durationMs === null)).toBe(true);
    expect(closed[0]!.reason).toBe("source_change");
    expect(t.openCount).toBe(0);
  });

  it("matches completions to the right request when several are open", () => {
    const t = tracker();
    const video = { url: base + "chunk-480p-00001.m4s", mediaType: "video" };
    const audio = { url: base + "chunk-audio-00001.m4s", mediaType: "audio" };
    t.onRequestStarted(video, 0);
    t.onRequestStarted(audio, 5);
    expect(
      t.onRequestCompleted({ request: audio, response: new ArrayBuffer(34004) }, 50)
        ?.segmentId,
    ).toBe("chunk-audio-00001.m4s");
    expect(
      t.onRequestCompleted({ request: video, response: new ArrayBuffer(387199) }, 90)
        ?.segmentId,
    ).toBe("chunk-480p-00001.m4s");
  });
});
