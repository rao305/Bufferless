import { existsSync } from "node:fs";
import path from "node:path";

import { expect, test, type Page } from "@playwright/test";

const mediaDir = process.env.BUFFERLESS_MEDIA_DIR ?? "/workspace/bufferless-media-out";
const clipDir = path.join(mediaDir, "big-buck-bunny");

test.skip(
  !existsSync(path.join(clipDir, "manifest.mpd")),
  "Packaged Big Buck Bunny media is not available in " + clipDir,
);

function collectErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") {
      errors.push("console: " + message.text());
    }
  });
  page.on("pageerror", (error) => {
    errors.push("pageerror: " + error.message);
  });
  return errors;
}

async function currentTime(page: Page): Promise<number> {
  return page.$eval("#video", (video: HTMLVideoElement) => video.currentTime);
}

async function bufferedSeconds(page: Page): Promise<number> {
  const text = (await page.getByTestId("buffered").textContent()) ?? "";
  return Number.parseFloat(text);
}

test("loads the watch page without errors or a consent wall", async ({ page }) => {
  const errors = collectErrors(page);
  const response = await page.goto("/");
  expect(response?.ok()).toBe(true);

  await expect(page.getByRole("heading", { name: "Big Buck Bunny" })).toBeVisible();
  await expect(page.getByTestId("play-toggle")).toBeVisible();
  await expect(page.getByTestId("seek")).toBeVisible();
  await expect(page.getByTestId("mute-toggle")).toBeVisible();
  await expect(page.getByTestId("volume")).toBeVisible();
  await expect(page.getByTestId("fullscreen-toggle")).toBeVisible();
  await expect(page.getByTestId("mode")).toHaveValue("auto");
  await expect(page.getByTestId("mode-label")).toHaveText("Auto quality");

  const credit = page.getByTestId("credit");
  await expect(credit).toContainText(
    "(c) copyright 2008, Blender Foundation / www.bigbuckbunny.org",
  );
  await expect(credit).toContainText("CC BY 3.0");

  await expect(page.getByText(/consent/i)).toHaveCount(0);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("plays adaptive video with stock dash.js and shows quality and buffer", async ({
  page,
}) => {
  const errors = collectErrors(page);
  const manifestRequests: string[] = [];
  page.on("request", (request) => {
    if (request.url().includes("/media/")) {
      manifestRequests.push(request.url());
    }
  });

  await page.goto("/");
  await page.getByTestId("play-toggle").click();

  await expect.poll(() => currentTime(page), { timeout: 20_000 }).toBeGreaterThan(0.5);
  await expect(page.getByTestId("play-toggle")).toHaveAttribute("aria-label", "Pause");

  expect(
    manifestRequests.some((url) => url.endsWith("/media/big-buck-bunny/manifest.mpd")),
  ).toBe(true);
  expect(
    manifestRequests.some((url) =>
      /\/media\/big-buck-bunny\/chunk-(360|480|720)p-\d+\.m4s$/.test(url),
    ),
  ).toBe(true);

  const quality = page.getByTestId("quality");
  await expect(quality).toHaveText(/^(360|480|720)p \u00b7 [\d.]+ (kbps|Mbps)$/);
  const firstQuality = await quality.textContent();

  await expect.poll(() => bufferedSeconds(page)).toBeGreaterThan(0);
  const bufferedBefore = await bufferedSeconds(page);
  await page.waitForTimeout(1500);
  const bufferedAfter = await bufferedSeconds(page);
  expect(await currentTime(page)).toBeGreaterThan(1);
  // The readout keeps updating as playback and downloads progress.
  expect(bufferedAfter).not.toBe(bufferedBefore);
  expect(firstQuality).toBeTruthy();

  const paused = await page.$eval("#video", (video: HTMLVideoElement) => video.paused);
  expect(paused).toBe(false);
  expect(errors).toEqual([]);
});

test("seeks to a later timestamp and keeps playing", async ({ page }) => {
  const errors = collectErrors(page);
  await page.goto("/");
  await page.getByTestId("play-toggle").click();
  await expect.poll(() => currentTime(page), { timeout: 20_000 }).toBeGreaterThan(0.5);

  await page.$eval("#seek", (seek: HTMLInputElement) => {
    seek.value = "120";
    seek.dispatchEvent(new Event("input", { bubbles: true }));
    seek.dispatchEvent(new Event("change", { bubbles: true }));
  });

  await expect.poll(() => currentTime(page), { timeout: 20_000 }).toBeGreaterThan(120);
  const afterSeek = await currentTime(page);
  expect(afterSeek).toBeLessThan(140);
  await expect
    .poll(() => currentTime(page), { timeout: 20_000 })
    .toBeGreaterThan(afterSeek + 1);
  await expect(page.getByTestId("time-current")).not.toHaveText("0:00");
  expect(errors).toEqual([]);
});

test("switches to standard playback using the progressive MP4", async ({ page }) => {
  const errors = collectErrors(page);
  const mediaRequests: string[] = [];
  page.on("request", (request) => {
    if (request.url().includes("/media/")) {
      mediaRequests.push(request.url());
    }
  });

  await page.goto("/");
  await page.getByTestId("play-toggle").click();
  await expect.poll(() => currentTime(page), { timeout: 20_000 }).toBeGreaterThan(0.5);

  await page.getByTestId("mode").selectOption("standard");
  await expect(page.getByTestId("mode-label")).toHaveText("Standard playback");
  await expect
    .poll(() => page.$eval("#video", (video: HTMLVideoElement) => video.currentSrc))
    .toContain("/media/big-buck-bunny/progressive.mp4");

  await expect
    .poll(() => page.$eval("#video", (video: HTMLVideoElement) => video.paused))
    .toBe(false);
  const start = await currentTime(page);
  await expect
    .poll(() => currentTime(page), { timeout: 20_000 })
    .toBeGreaterThan(start + 1);
  expect(
    mediaRequests.some((url) => url.endsWith("/media/big-buck-bunny/progressive.mp4")),
  ).toBe(true);
  await expect(page.getByTestId("quality")).toHaveText("720p");
  await expect.poll(() => bufferedSeconds(page)).toBeGreaterThan(0);
  await expect(page.getByText(/ML/)).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("falls back to standard playback when adaptive playback is unsupported", async ({
  page,
}) => {
  await page.addInitScript(() => {
    for (const name of ["MediaSource", "ManagedMediaSource", "WebKitMediaSource"]) {
      Object.defineProperty(window, name, {
        value: undefined,
        configurable: true,
        writable: true,
      });
      Reflect.deleteProperty(window, name);
    }
  });
  const errors = collectErrors(page);
  const mediaRequests: string[] = [];
  page.on("request", (request) => {
    if (request.url().includes("/media/")) {
      mediaRequests.push(request.url());
    }
  });

  await page.goto("/");
  expect(await page.evaluate(() => "MediaSource" in window)).toBe(false);

  await expect(page.getByTestId("mode-label")).toHaveText(
    "Standard playback (progressive MP4 fallback)",
  );
  await expect(page.getByTestId("mode")).toBeDisabled();
  await expect(page.getByTestId("notice")).toContainText(/standard playback/i);

  await page.getByTestId("play-toggle").click();
  await expect
    .poll(() => page.$eval("#video", (video: HTMLVideoElement) => video.currentSrc))
    .toContain("/media/big-buck-bunny/progressive.mp4");
  await expect.poll(() => currentTime(page), { timeout: 20_000 }).toBeGreaterThan(0.5);

  expect(
    mediaRequests.some((url) => url.endsWith(".mpd") || url.endsWith(".m4s")),
  ).toBe(false);
  await expect(page.getByTestId("mode-label")).toHaveText(
    "Standard playback (progressive MP4 fallback)",
  );
  expect(errors).toEqual([]);
});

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

for (const mode of ["auto", "standard"] as const) {
  test("plays to the end in " + mode + " mode", async ({ page }) => {
    const errors = collectErrors(page);
    await page.goto("/");
    if (mode === "standard") {
      await page.getByTestId("mode").selectOption("standard");
      await expect(page.getByTestId("mode-label")).toHaveText("Standard playback");
    }
    await page.getByTestId("play-toggle").click();
    await expect
      .poll(() => currentTime(page), { timeout: 20_000 })
      .toBeGreaterThan(0.5);

    const duration = await page.$eval(
      "#video",
      (video: HTMLVideoElement) => video.duration,
    );
    expect(duration).toBeGreaterThan(590);
    await seekTo(page, duration - 4);

    await expect
      .poll(() => page.$eval("#video", (video: HTMLVideoElement) => video.ended), {
        timeout: 30_000,
      })
      .toBe(true);
    await expect(page.getByTestId("play-toggle")).toHaveAttribute("aria-label", "Play");
    expect(errors).toEqual([]);
  });
}
