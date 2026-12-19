import { existsSync } from "node:fs";
import path from "node:path";

import { expect, test, type Page } from "@playwright/test";

import type { LogRecord, SessionLog } from "../src/instrumentation/types.js";

const mediaDir = process.env.BUFFERLESS_MEDIA_DIR ?? "/workspace/bufferless-media-out";
const clipDir = path.join(mediaDir, "big-buck-bunny");

test.skip(
  !existsSync(path.join(clipDir, "manifest.mpd")),
  "Packaged Big Buck Bunny media is not available in " + clipDir,
);

async function currentTime(page: Page): Promise<number> {
  return page.$eval("#video", (video: HTMLVideoElement) => video.currentTime);
}

async function readLog(page: Page): Promise<SessionLog> {
  return page.evaluate(() => {
    const api = (window as unknown as { __bufferlessLog?: { getLog(): SessionLog } })
      .__bufferlessLog;
    if (!api) {
      throw new Error("window.__bufferlessLog is not available");
    }
    return api.getLog();
  });
}

async function seekTo(page: Page, seconds: number): Promise<void> {
  await page.$eval(
    "#seek",
    (seek: HTMLInputElement, value: number) => {
      seek.value = String(value);
      seek.dispatchEvent(new Event("input", { bubbles: true }));
      seek.dispatchEvent(new Event("change", { bubbles: true }));
    },
    seconds,
  );
}

function playbackEvents(records: LogRecord[], type: string, phase?: string) {
  return records.filter(
    (record) =>
      record.kind === "playback" &&
      record.type === type &&
      (phase === undefined || record.phase === phase),
  );
}

test("records startup, pause, seek, and downloads for a normal viewing session", async ({
  page,
}) => {
  await page.goto("/");
  await page.getByTestId("play-toggle").click();
  await expect.poll(() => currentTime(page), { timeout: 20_000 }).toBeGreaterThan(1.5);

  await page.getByTestId("play-toggle").click();
  await page.waitForTimeout(1500);
  await page.getByTestId("play-toggle").click();
  await expect.poll(() => currentTime(page), { timeout: 20_000 }).toBeGreaterThan(2.5);

  const beforeSeek = await currentTime(page);
  await seekTo(page, 120);
  await expect.poll(() => currentTime(page), { timeout: 20_000 }).toBeGreaterThan(121);
  await page.waitForTimeout(1000);

  const log = await readLog(page);
  expect(log.runId).toMatch(/\S+/);
  expect(log.policyVersion).toBe("stock-dashjs-5.3.0");
  expect(log.modelVersion).toBeNull();
  for (const record of log.records) {
    expect(record.runId).toBe(log.runId);
  }

  const startupEnds = playbackEvents(log.records, "startup", "end");
  expect(startupEnds).toHaveLength(1);
  const startup = startupEnds[0]!;
  expect(startup.kind === "playback" && startup.attemptToFirstFrameMs).toBeGreaterThan(
    0,
  );
  expect(log.summary.attemptToFirstFrameMs).toBeGreaterThan(0);

  expect(playbackEvents(log.records, "user_pause", "start")).toHaveLength(1);
  expect(playbackEvents(log.records, "user_pause", "end")).toHaveLength(1);
  const pause = playbackEvents(log.records, "user_pause", "end")[0]!;
  expect(pause.kind === "playback" && pause.durationMs).toBeGreaterThan(1000);

  const seekStarts = playbackEvents(log.records, "seek", "start");
  const seekEnds = playbackEvents(log.records, "seek", "end");
  expect(seekStarts).toHaveLength(1);
  expect(seekEnds).toHaveLength(1);
  const seekEnd = seekEnds[0]!;
  if (seekEnd.kind === "playback") {
    expect(seekEnd.fromMediaTimeS).toBeGreaterThan(beforeSeek - 1);
    expect(seekEnd.toMediaTimeS).toBeGreaterThanOrEqual(119);
  }

  // Pausing and seeking on a fast local connection must not show up as stalls.
  expect(playbackEvents(log.records, "rebuffer")).toHaveLength(0);
  expect(log.summary.playedDurationMs).toBeGreaterThan(2000);

  const downloads = log.records.filter((record) => record.kind === "download");
  expect(downloads.length).toBeGreaterThan(3);
  const completed = downloads.filter(
    (record) => record.kind === "download" && record.status === "completed",
  );
  expect(completed.length).toBeGreaterThan(3);
  for (const record of completed) {
    if (record.kind !== "download") continue;
    expect(record.policyVersion).toBe("stock-dashjs-5.3.0");
    expect(record.modelVersion).toBeNull();
    expect(record.predictedMs).toBeNull();
    expect(record.segmentId).toMatch(
      /^(chunk-(360p|480p|720p|audio)-\d{5}|init-\w+)\.m4s$/,
    );
    expect(record.representationId).toMatch(/^(360p|480p|720p|audio)$/);
    expect(["video", "audio", "init"]).toContain(record.mediaType);
    expect(record.requestedBytes).toBeGreaterThan(0);
    expect(record.requestedBytesSource).toBe("index");
    expect(record.durationMs).toBeGreaterThanOrEqual(0);
    expect(record.completionMs).toBeGreaterThanOrEqual(record.requestStartMs);
    expect(record.transferredBytes).toBe(record.requestedBytes);
  }
  expect(completed.some((r) => r.kind === "download" && r.mediaType === "init")).toBe(
    true,
  );
  expect(completed.some((r) => r.kind === "download" && r.mediaType === "audio")).toBe(
    true,
  );
  expect(
    completed.some(
      (r) =>
        r.kind === "download" &&
        r.segmentId.startsWith("chunk-") &&
        r.segmentNumber !== null,
    ),
  ).toBe(true);

  // Requests cancelled by the seek are aborted, never zero-duration completions.
  for (const record of downloads) {
    if (record.kind === "download" && record.status !== "completed") {
      expect(record.durationMs).toBeNull();
      expect(["failed", "aborted", "abandoned"]).toContain(record.status);
    }
  }
  const afterSeek = completed.filter(
    (r) =>
      r.kind === "download" && r.mediaType === "video" && (r.segmentNumber ?? 0) >= 60,
  );
  expect(afterSeek.length).toBeGreaterThan(0);

  const quality = log.records.filter(
    (record) => record.kind === "quality_change" || record.kind === "quality_sample",
  );
  expect(quality.length).toBeGreaterThan(0);
  expect(log.summary.currentQuality?.height).toBeGreaterThan(0);
});

test("records cancelled segment requests after a seek as aborted", async ({ page }) => {
  // Slow segment responses so a seek interrupts downloads that are still in flight.
  await page.route(/\/media\/big-buck-bunny\/chunk-.*\.m4s$/, async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 1500));
    await route.continue();
  });
  await page.goto("/");
  await page.getByTestId("play-toggle").click();
  await expect.poll(() => currentTime(page), { timeout: 30_000 }).toBeGreaterThan(0.3);

  await seekTo(page, 200);
  await expect
    .poll(() => currentTime(page), { timeout: 30_000 })
    .toBeGreaterThan(200.3);
  await page.waitForTimeout(500);

  const log = await readLog(page);
  const downloads = log.records.filter((record) => record.kind === "download");
  const cancelled = downloads.filter(
    (record) => record.kind === "download" && record.status !== "completed",
  );
  expect(cancelled.length).toBeGreaterThan(0);
  for (const record of cancelled) {
    if (record.kind !== "download") continue;
    expect(record.status).toBe("aborted");
    expect(record.durationMs).toBeNull();
    expect(record.elapsedMs).toBeGreaterThanOrEqual(0);
  }
  expect(
    downloads.some(
      (record) =>
        record.kind === "download" &&
        record.status === "completed" &&
        record.durationMs === 0 &&
        record.transferredBytes === 0,
    ),
  ).toBe(false);
});

test("keeps playing when saving the log fails", async ({ page }) => {
  await page.addInitScript(() => {
    Storage.prototype.setItem = () => {
      throw new DOMException("quota exceeded", "QuotaExceededError");
    };
  });
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));

  await page.goto("/");
  await page.getByTestId("play-toggle").click();
  await expect.poll(() => currentTime(page), { timeout: 20_000 }).toBeGreaterThan(2);

  const sinkErrors = await page.evaluate(() => {
    const api = (
      window as unknown as { __bufferlessLog?: { getSinkErrorCount(): number } }
    ).__bufferlessLog;
    return api?.getSinkErrorCount() ?? -1;
  });
  expect(sinkErrors).toBeGreaterThan(0);
  const log = await readLog(page);
  expect(log.records.length).toBeGreaterThan(0);
  expect(errors).toEqual([]);
});

test("offers the session log as a JSONL download", async ({ page }) => {
  await page.goto("/");
  await page.getByTestId("play-toggle").click();
  await expect.poll(() => currentTime(page), { timeout: 20_000 }).toBeGreaterThan(1);

  const downloadPromise = page.waitForEvent("download");
  await page.getByTestId("download-log").click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toMatch(/^bufferless-log-.+\.jsonl$/);
  const stream = await download.createReadStream();
  const chunks: Buffer[] = [];
  for await (const chunk of stream) {
    chunks.push(chunk as Buffer);
  }
  const lines = Buffer.concat(chunks).toString("utf8").trim().split("\n");
  expect(JSON.parse(lines[0]!).kind).toBe("session");
  expect(lines.length).toBeGreaterThan(2);
});
