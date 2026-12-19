import { existsSync, mkdirSync } from "node:fs";
import path from "node:path";

import { expect, test, type Page } from "@playwright/test";

import type {
  DownloadRecord,
  QualityDecisionRecord,
  SessionLog,
} from "../src/instrumentation/types.js";
import { POLICY_B_VERSION, POLICY_C_VERSION } from "../src/policy/policies.js";
import { STOCK_POLICY_VERSION } from "../src/instrumentation/types.js";

const mediaDir = process.env.BUFFERLESS_MEDIA_DIR ?? "/workspace/bufferless-media-out";
const clipDir = path.join(mediaDir, "big-buck-bunny");
const shotsDir = "/workspace/bufferless-shots";

async function readLog(page: Page): Promise<SessionLog> {
  return page.evaluate(() => {
    const api = (window as unknown as { __bufferlessLog?: { getLog(): SessionLog } })
      .__bufferlessLog;
    if (!api) {
      throw new Error("missing __bufferlessLog");
    }
    return api.getLog();
  });
}

async function currentTime(page: Page): Promise<number> {
  return page.$eval("#video", (v: HTMLVideoElement) => v.currentTime);
}

test.describe("Policy C learned controller, kill switch, and decision inspector", () => {
  test.skip(
    !existsSync(path.join(clipDir, "manifest.mpd")),
    "Packaged Big Buck Bunny media is not available in " + clipDir,
  );

  test("default public visit and ?policy=c without ML enabled stay on Policy A and never fetch weights.json", async ({
    page,
  }) => {
    let weightsRequested = false;
    page.on("request", (req) => {
      if (req.url().includes("weights.json")) {
        weightsRequested = true;
      }
    });
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("console", (msg) => {
      if (msg.type() === "error") {
        errors.push(msg.text());
      }
    });

    await page.goto("/?policy=c");
    await expect(page.locator("#player")).toHaveAttribute("data-policy", "a");
    await expect(page.locator("#player")).toHaveAttribute("data-ml-active", "false");

    // Inspector is collapsed by default; opening it under Policy A explains stock playback.
    await expect(page.getByTestId("inspector-panel")).toBeHidden();
    await page.getByTestId("inspector-toggle").click();
    await expect(page.getByTestId("inspector-panel")).toBeVisible();
    await expect(page.getByTestId("inspector-status")).toContainText("Stock dash.js");

    await page.getByTestId("play-toggle").click();
    await expect.poll(() => currentTime(page), { timeout: 20_000 }).toBeGreaterThan(1);

    // Seek near the end and play to completion.
    await page.evaluate(() => {
      const video = document.getElementById("video") as HTMLVideoElement;
      video.currentTime = Math.max(0, video.duration - 1.5);
    });
    await expect
      .poll(() => page.$eval("#video", (v: HTMLVideoElement) => v.ended), {
        timeout: 20_000,
      })
      .toBe(true);

    const log = await readLog(page);
    expect(log.policyVersion).toBe(STOCK_POLICY_VERSION);
    expect(log.modelVersion).toBeNull();
    expect(weightsRequested).toBe(false);
    expect(errors).toEqual([]);
  });

  test("Policy C loads mlp-v3, makes learned decisions, matches Policy B rules, seeks, plays to end, and drives the inspector", async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("console", (msg) => {
      if (msg.type() === "error") {
        errors.push(msg.text());
      }
    });

    // Capture Policy B's dash.js rule config first for strict A/B/C parity check.
    await page.goto("/?policy=b");
    await expect(page.locator("#player")).toHaveAttribute("data-policy", "b");
    await page.getByTestId("play-toggle").click();
    await expect
      .poll(() => currentTime(page), { timeout: 20_000 })
      .toBeGreaterThan(0.5);
    const logB = await readLog(page);
    expect(logB.policyVersion).toBe(POLICY_B_VERSION);

    // Now run Policy C with ML enabled.
    await page.goto("/?policy=c&ml=1");
    await expect(page.locator("#player")).toHaveAttribute("data-policy", "c");
    await expect(page.locator("#player")).toHaveAttribute("data-ml-active", "true");
    await expect(page.getByTestId("inspector-panel")).toBeHidden();

    // Wait for worker model to be ready before playback so learned estimates fire cleanly.
    await page.waitForFunction(
      () =>
        (
          window as unknown as {
            __bufferlessInference?: { getStatus(): string };
          }
        ).__bufferlessInference?.getStatus() === "ready",
      null,
      { timeout: 15_000 },
    );

    await page.getByTestId("play-toggle").click();
    await expect.poll(() => currentTime(page), { timeout: 20_000 }).toBeGreaterThan(3);

    // Open the Decision Inspector and verify per-tier estimates and observed measurement rule.
    await page.getByTestId("inspector-toggle").click();
    await expect(page.getByTestId("inspector-panel")).toBeVisible();
    await expect(page.getByTestId("inspector-table")).toBeVisible();

    // Wait until a learned decision's requested tier has an observed measurement.
    await expect
      .poll(
        async () => {
          const states = await page.$$eval(
            '[data-testid="inspector-table"] tbody tr',
            (rows) =>
              rows.map((r) => ({
                requested: r.getAttribute("data-requested"),
                observedState: r.getAttribute("data-observed-state"),
                observedText:
                  r.querySelector('[data-testid="tier-observed"]')?.textContent ?? "",
              })),
          );
          const metaText =
            (await page.getByTestId("inspector-meta").textContent()) ?? "";
          if (!metaText.includes("mlp-v3")) {
            return false;
          }
          const requestedRow = states.find((s) => s.requested === "true");
          const unrequestedRows = states.filter((s) => s.requested === "false");
          return (
            requestedRow?.observedState === "measured" &&
            /\d+\s*ms/.test(requestedRow.observedText) &&
            unrequestedRows.length > 0 &&
            unrequestedRows.every(
              (u) =>
                u.observedState === "not_requested" &&
                u.observedText === "Not requested",
            )
          );
        },
        { timeout: 20_000 },
      )
      .toBe(true);

    // Capture screenshot of the watch page with the inspector open under Policy C.
    mkdirSync(shotsDir, { recursive: true });
    await page.screenshot({
      path: path.join(shotsDir, "watch-policy-c-inspector.png"),
      fullPage: true,
    });

    // Seek near the end and play to completion.
    await page.evaluate(() => {
      const video = document.getElementById("video") as HTMLVideoElement;
      video.currentTime = Math.max(0, video.duration - 1.5);
    });
    await expect
      .poll(() => page.$eval("#video", (v: HTMLVideoElement) => v.ended), {
        timeout: 20_000,
      })
      .toBe(true);

    const logC = await readLog(page);
    expect(logC.policyVersion).toBe(POLICY_C_VERSION);
    expect(logC.policyConfig?.abrRules).toEqual(logB.policyConfig?.abrRules);
    expect(logC.policyConfig?.disabledBuiltinRules).toEqual(
      logB.policyConfig?.disabledBuiltinRules,
    );

    const decisions = logC.records.filter(
      (r): r is QualityDecisionRecord => r.kind === "quality_decision",
    );
    expect(decisions.length).toBeGreaterThan(2);
    expect(decisions[0]?.reason).toBe("conservative_start");

    const learnedDecisions = decisions.filter(
      (d) => d.modelVersion === "mlp-v3" && d.predictedMs !== null,
    );
    expect(learnedDecisions.length).toBeGreaterThan(0);

    const learnedVideoDownloads = logC.records.filter(
      (r): r is DownloadRecord =>
        r.kind === "download" &&
        r.mediaType === "video" &&
        r.status === "completed" &&
        r.modelVersion === "mlp-v3" &&
        r.predictedMs !== null,
    );
    expect(learnedVideoDownloads.length).toBeGreaterThan(0);
    expect(errors).toEqual([]);
  });

  test("Policy C with weights.json blocked (404) falls back without blocking and plays to the end", async ({
    page,
  }) => {
    await page.route("**/models/mlp-v3/weights.json", (route) =>
      route.fulfill({ status: 404, body: "not found" }),
    );
    const pageErrors: string[] = [];
    page.on("pageerror", (e) => pageErrors.push(e.message));

    await page.goto("/?policy=c&ml=1");
    await page.getByTestId("play-toggle").click();
    await expect
      .poll(() => currentTime(page), { timeout: 20_000 })
      .toBeGreaterThan(1.5);

    // Seek near the end and play to completion.
    await page.evaluate(() => {
      const video = document.getElementById("video") as HTMLVideoElement;
      video.currentTime = Math.max(0, video.duration - 1.5);
    });
    await expect
      .poll(() => page.$eval("#video", (v: HTMLVideoElement) => v.ended), {
        timeout: 20_000,
      })
      .toBe(true);

    const log = await readLog(page);
    const videoDownloads = log.records.filter(
      (r): r is DownloadRecord =>
        r.kind === "download" && r.mediaType === "video" && r.status === "completed",
    );
    expect(videoDownloads.length).toBeGreaterThan(0);
    expect(videoDownloads.every((d) => d.modelVersion === null)).toBe(true);
    expect(pageErrors).toEqual([]);
  });
});
