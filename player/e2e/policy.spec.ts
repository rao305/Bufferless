import { existsSync } from "node:fs";
import path from "node:path";

import { expect, test, type Page } from "@playwright/test";

import type {
  DownloadRecord,
  QualityDecisionRecord,
  SessionLog,
} from "../src/instrumentation/types.js";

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

function collectErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error" || message.type() === "warning") {
      errors.push(message.type() + ": " + message.text());
    }
  });
  return errors;
}

function downloads(log: SessionLog): DownloadRecord[] {
  return log.records.filter((r): r is DownloadRecord => r.kind === "download");
}

function decisions(log: SessionLog): QualityDecisionRecord[] {
  return log.records.filter(
    (r): r is QualityDecisionRecord => r.kind === "quality_decision",
  );
}

for (const query of ["", "?policy=a"]) {
  test(
    "policy A (" + (query || "default") + ") runs stock dash.js",
    async ({ page }) => {
      const errors = collectErrors(page);
      await page.goto("/" + query);
      await expect(page.locator("#player")).toHaveAttribute("data-policy", "a");
      await page.getByTestId("play-toggle").click();
      await expect
        .poll(() => currentTime(page), { timeout: 20_000 })
        .toBeGreaterThan(4);

      const log = await readLog(page);
      expect(log.policyVersion).toBe("stock-dashjs-5.3.0");
      expect(log.policyConfig?.policy).toBe("a");
      expect(log.policyConfig?.customQualityRule).toBeNull();
      expect(log.policyConfig?.disabledBuiltinRules).toEqual([]);
      expect(log.policyConfig?.abrRules?.throughputRule).toBe(true);
      expect(log.policyConfig?.abrRules?.bolaRule).toBe(true);
      expect(log.policyConfig?.abrRules?.abandonRequestsRule.active).toBe(true);
      expect(decisions(log)).toHaveLength(0);
      const video = downloads(log).filter((d) => d.mediaType === "video");
      expect(video.length).toBeGreaterThan(0);
      for (const record of downloads(log)) {
        expect(record.policyVersion).toBe("stock-dashjs-5.3.0");
        expect(record.predictedMs).toBeNull();
        expect(record.modelVersion).toBeNull();
      }
      expect(errors).toEqual([]);
    },
  );
}

test("policy B starts conservatively, seeks, and plays to the end", async ({
  page,
}) => {
  const errors = collectErrors(page);
  await page.goto("/?policy=b");
  await expect(page.locator("#player")).toHaveAttribute("data-policy", "b");
  // The policy selection is not part of the visible controls.
  await expect(page.locator("#mode option")).toHaveCount(2);

  await page.getByTestId("play-toggle").click();
  await expect.poll(() => currentTime(page), { timeout: 20_000 }).toBeGreaterThan(6);

  await seekTo(page, 120);
  await expect.poll(() => currentTime(page), { timeout: 20_000 }).toBeGreaterThan(122);
  await page.waitForTimeout(3000);

  const mid = await readLog(page);
  expect(mid.policyVersion).toBe("policy-b-throughput-v1");
  expect(mid.modelVersion).toBeNull();
  expect(mid.policyConfig?.policy).toBe("b");
  expect(mid.policyConfig?.policyVersion).toBe("policy-b-throughput-v1");
  expect(mid.policyConfig?.customQualityRule).toBe("BufferlessQualityRule");
  expect(mid.policyConfig?.estimatorSource).toBe("recent-throughput-harmonic");
  const rules = mid.policyConfig?.abrRules;
  expect(rules?.throughputRule).toBe(false);
  expect(rules?.bolaRule).toBe(false);
  expect(rules?.insufficientBufferRule).toBe(false);
  expect(rules?.switchHistoryRule).toBe(false);
  expect(rules?.abandonRequestsRule).toEqual({
    active: true,
    priority: 0.5,
    parameters: {
      abandonDurationMultiplier: 1.8,
      minSegmentDownloadTimeThresholdInMs: 500,
      minThroughputSamplesThreshold: 6,
    },
  });

  const videoDownloads = downloads(mid).filter(
    (d) => d.mediaType === "video" && d.status === "completed",
  );
  expect(videoDownloads.length).toBeGreaterThan(3);
  // Conservative start: the first video segment is the lowest tier.
  expect(videoDownloads[0]!.representationId).toBe("360p");
  for (const record of downloads(mid)) {
    expect(record.policyVersion).toBe("policy-b-throughput-v1");
    expect(record.modelVersion).toBeNull();
    if (record.mediaType !== "video") {
      expect(record.predictedMs).toBeNull();
    }
  }
  const predicted = videoDownloads.filter((d) => d.predictedMs !== null);
  expect(predicted.length).toBeGreaterThan(videoDownloads.length / 2);
  for (const record of predicted) {
    expect(record.predictedMs).toBeGreaterThan(0);
  }

  const made = decisions(mid);
  expect(made.length).toBeGreaterThan(3);
  expect(made[0]!.reason).toBe("conservative_start");
  expect(made[0]!.chosenRepresentationId).toBe("360p");
  for (const decision of made) {
    expect(decision.policyVersion).toBe("policy-b-throughput-v1");
    expect(["360p", "480p", "720p"]).toContain(decision.chosenRepresentationId);
  }
  // On a fast local connection the controller should move above the lowest tier.
  expect(made.some((d) => d.chosenRepresentationId !== "360p")).toBe(true);

  const seeks = mid.records.filter(
    (r) => r.kind === "playback" && r.type === "seek" && r.phase === "start",
  );
  expect(seeks.length).toBeGreaterThan(0);

  // Seek near the end and let playback finish.
  const duration = await page.$eval("#video", (v: HTMLVideoElement) => v.duration);
  await seekTo(page, duration - 6);
  await expect
    .poll(() => page.$eval("#video", (v: HTMLVideoElement) => v.ended), {
      timeout: 30_000,
    })
    .toBe(true);

  const end = await readLog(page);
  const ended = end.records.filter(
    (r) => r.kind === "playback" && r.type === "rebuffer",
  );
  expect(
    ended.filter((r) => r.kind === "playback" && r.phase === "start"),
  ).toHaveLength(0);
  expect(downloads(end).filter((d) => d.status === "failed")).toHaveLength(0);
  expect(errors).toEqual([]);
});
