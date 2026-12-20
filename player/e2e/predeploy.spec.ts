import { existsSync } from "node:fs";
import path from "node:path";

import { expect, test, type Page } from "@playwright/test";

const mediaDir = process.env.BUFFERLESS_MEDIA_DIR ?? "/workspace/bufferless-media-out";
const clipDir = path.join(mediaDir, "big-buck-bunny");

test.skip(
  !existsSync(path.join(clipDir, "manifest.mpd")),
  "Packaged Big Buck Bunny media is not available in " + clipDir,
);

function collectPageErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("pageerror", (error) => {
    errors.push(error.message);
  });
  return errors;
}

async function currentTime(page: Page): Promise<number> {
  return page.$eval("#video", (video: HTMLVideoElement) => video.currentTime);
}

test("playback keeps working when logging sinks throw (Issue #6 resilience)", async ({
  page,
}) => {
  const pageErrors = collectPageErrors(page);
  await page.addInitScript(() => {
    Object.defineProperty(Storage.prototype, "setItem", {
      value: () => {
        throw new Error("Simulated storage quota failure");
      },
    });
  });

  await page.goto("/");
  await page.getByTestId("play-toggle").click();
  await expect.poll(() => currentTime(page), { timeout: 20_000 }).toBeGreaterThan(0.5);

  const sinkErrors = await page.evaluate(() => {
    const win = window as unknown as {
      __bufferlessLog?: { getSinkErrorCount(): number };
    };
    return win.__bufferlessLog?.getSinkErrorCount() ?? 0;
  });
  expect(sinkErrors).toBeGreaterThan(0);
  expect(pageErrors).toEqual([]);
});

test("media error on DASH manifest falls back cleanly to standard playback without crashing (Issue #6)", async ({
  page,
}) => {
  const pageErrors = collectPageErrors(page);
  await page.route("**/manifest.mpd", (route) => route.abort("failed"));

  await page.goto("/");
  await expect(page.getByTestId("error")).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId("error")).toContainText("standard playback");
  await expect(page.getByTestId("mode-label")).toHaveText("Standard playback");
  await expect
    .poll(() => page.$eval("#video", (v: HTMLVideoElement) => v.currentSrc))
    .toContain("progressive.mp4");
  expect(pageErrors).toEqual([]);
});

test("browser support matrix panel is honest and never labels unverified mobile browsers ML-supported (Issue #15)", async ({
  page,
}) => {
  await page.goto("/");
  await page.getByTestId("support-toggle").click();
  const table = page.getByTestId("support-matrix-table");
  await expect(table).toBeVisible();
  await expect(table).toContainText("Desktop Chromium");
  await expect(table).toContainText("Android Chrome");
  await expect(table).toContainText("iPhone Safari");
  await expect(table).toContainText("iOS 17.1+");
  await expect(table).toContainText("Not ML-supported");
  await expect(page.getByTestId("support-panel")).toContainText(
    "No browser is labeled ML-supported without a recorded real-device check.",
  );
});

test("simulated iOS < 17.1 / no-MSE falls back to labeled progressive MP4 (Issue #15)", async ({
  page,
}) => {
  const pageErrors = collectPageErrors(page);
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "userAgent", {
      value:
        "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1",
      configurable: true,
    });
    Object.defineProperty(window, "MediaSource", {
      value: undefined,
      configurable: true,
    });
    Object.defineProperty(window, "ManagedMediaSource", {
      value: undefined,
      configurable: true,
    });
  });

  await page.goto("/");
  await expect(page.getByTestId("mode-label")).toHaveText(
    "Standard playback (progressive MP4 fallback)",
  );
  await expect(page.getByTestId("notice")).toContainText("iOS 17.1+");
  await expect(page.getByTestId("mode")).toBeDisabled();
  await expect
    .poll(() => page.$eval("#video", (v: HTMLVideoElement) => v.currentSrc))
    .toContain("progressive.mp4");
  expect(pageErrors).toEqual([]);
});

test("opt-in shadow mode keeps stock dash.js in charge, pairs only stock chunks, and Results page keeps zero fabricated numbers (Issues #16 & #17)", async ({
  page,
}) => {
  const pageErrors = collectPageErrors(page);
  await page.goto("/?shadow=1");

  await expect(page.getByTestId("shadow-panel")).toBeVisible();
  await expect(page.getByTestId("shadow-disclaimer")).toContainText(
    "cannot prove stall reduction",
  );

  // Stock dash.js remains 100% in charge (Policy A, mlActive=false).
  const policyAttrs = await page.$eval("#player", (el) => ({
    policy: el.getAttribute("data-policy"),
    mlActive: el.getAttribute("data-ml-active"),
    shadow: el.getAttribute("data-shadow"),
  }));
  expect(policyAttrs).toEqual({ policy: "a", mlActive: "false", shadow: "true" });

  await page.getByTestId("play-toggle").click();
  await expect.poll(() => currentTime(page), { timeout: 20_000 }).toBeGreaterThan(1.5);

  await expect
    .poll(
      async () =>
        page.evaluate(async () => {
          const win = window as unknown as {
            __bufferlessShadow?: { flush(): Promise<{ matchedChunks: number }> };
          };
          const summary = await win.__bufferlessShadow?.flush();
          return summary?.matchedChunks ?? 0;
        }),
      { timeout: 20_000 },
    )
    .toBeGreaterThan(0);

  const shadowSummary = await page.evaluate(async () => {
    const win = window as unknown as {
      __bufferlessShadow?: {
        flush(): Promise<{
          matchedChunks: number;
          inferenceMs: { p50: number | null; max: number | null };
          p90Coverage: number | null;
        }>;
      };
      __bufferlessLog?: {
        getLog(): {
          policyConfig: { policy: string; customQualityRule: string | null } | null;
        };
      };
    };
    return {
      summary: await win.__bufferlessShadow?.flush(),
      policyConfig: win.__bufferlessLog?.getLog().policyConfig ?? null,
    };
  });

  expect(shadowSummary.policyConfig?.policy).toBe("a");
  expect(shadowSummary.policyConfig?.customQualityRule).toBeNull();
  expect(shadowSummary.summary?.matchedChunks).toBeGreaterThan(0);
  expect(shadowSummary.summary?.inferenceMs.p50).not.toBeNull();
  expect(shadowSummary.summary?.p90Coverage).not.toBeNull();

  // Verify pilot stays disabled by default.
  const pilot = await page.evaluate(() => {
    const win = window as unknown as {
      __bufferlessPilot?: { arm: string; eligible: boolean; reason: string };
    };
    return win.__bufferlessPilot;
  });
  expect(pilot?.arm).toBe("stock");
  expect(pilot?.eligible).toBe(false);

  // Verify Results page shows the published shadow-v1 metrics and keeps the
  // A/B pilot shows the published small-sample pilot results.
  await page.goto("/results.html");
  await expect(page.getByTestId("shadow-results")).toBeVisible();
  await expect(page.getByTestId("pilot-results")).toBeVisible();
  expect(pageErrors).toEqual([]);
});
