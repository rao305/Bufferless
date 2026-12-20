import { expect, test, type Page } from "@playwright/test";

const SHARP_CLIFF = "big-buck-bunny__sharp-cliff__seed-207";
const DEEP_CONGESTION = "big-buck-bunny__deep-congestion__seed-207";
const UNRUN = "big-buck-bunny__oscillating-bandwidth__seed-207";

async function clockMs(page: Page): Promise<number> {
  return Number(await page.locator("#replay").getAttribute("data-clock-ms"));
}

async function videoTime(page: Page, arm: "stock" | "bufferless"): Promise<number> {
  return page.$eval("#video-" + arm, (v: HTMLVideoElement) => v.currentTime);
}

test.describe("Compare page", () => {
  test("loads from the Watch page navigation and picks a recorded scenario", async ({
    page,
  }) => {
    await page.goto("/");
    await page.getByTestId("nav-compare").click();
    await expect(page).toHaveURL(/\/compare\.html/);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(
      "Compare recorded runs",
    );
    await expect(page.getByTestId("nav-compare")).toHaveAttribute(
      "aria-current",
      "page",
    );

    await page.getByTestId("scenario-select").selectOption(SHARP_CLIFF);
    await expect(page.getByTestId("replay")).toBeVisible();
    await expect(page).toHaveURL(new RegExp("scenario=" + SHARP_CLIFF));
    await expect(page.getByTestId("scenario-meta")).toContainText("holdout split");
    await expect(page.getByTestId("evidence-banner")).toContainText(
      "Recorded controlled network replay runs",
    );

    await page
      .getByTestId("scenario-select")
      .selectOption("sintel__sharp-cliff__seed-207");
    await expect(page.getByTestId("scenario-meta")).toContainText("Sintel");
    await expect(page.getByTestId("pane-stock")).toBeVisible();
  });

  test("labels both panes and keeps them in sync on play and scrub", async ({
    page,
  }) => {
    const requests: string[] = [];
    page.on("request", (request) => requests.push(request.url()));

    await page.goto("/compare.html?scenario=" + SHARP_CLIFF);
    await expect(page.getByTestId("replay")).toBeVisible();

    await expect(page.getByTestId("pane-stock").locator("figcaption")).toContainText(
      "Stock",
    );
    await expect(page.getByTestId("pane-stock").locator("figcaption")).toContainText(
      "dash.js 5.3.0",
    );
    await expect(
      page.getByTestId("pane-bufferless").locator("figcaption"),
    ).toContainText("Bufferless");
    await expect(
      page.getByTestId("pane-bufferless").locator("figcaption"),
    ).toContainText("Policy C");

    // Charts are drawn from the recorded trace.
    await expect(page.getByTestId("chart-buffer").locator("svg")).toBeVisible();
    expect(await page.getByTestId("chart-buffer").locator(".chart-line").count()).toBe(
      2,
    );
    expect(await page.getByTestId("chart-quality").locator(".chart-line").count()).toBe(
      2,
    );
    expect(
      await page.getByTestId("chart-downloads").locator(".chart-marker").count(),
    ).toBeGreaterThan(20);
    await expect(page.getByTestId("summary").locator("tbody tr")).toHaveCount(2);

    const playheadX = () =>
      page.getByTestId("chart-buffer").locator(".chart-playhead").getAttribute("x1");
    const before = await playheadX();

    // Scrub to 30 s: both panes show the recorded frame at their media time.
    await page.getByTestId("replay-scrub").fill("30000");
    await expect.poll(() => clockMs(page)).toBe(30000);
    await expect(page.getByTestId("status-stock")).toContainText("media 22.9 s");
    await expect(page.getByTestId("status-bufferless")).toContainText("media 29.1 s");
    await expect.poll(() => videoTime(page, "stock")).toBeGreaterThan(22.7);
    expect(await videoTime(page, "stock")).toBeLessThan(23.1);
    await expect.poll(() => videoTime(page, "bufferless")).toBeGreaterThan(28.9);
    expect(await videoTime(page, "bufferless")).toBeLessThan(29.3);
    expect(await playheadX()).not.toBe(before);
    await expect(page.getByTestId("badge-stock")).toHaveText("360p \u00b7 783 kbps");
    await expect(page.getByTestId("badge-bufferless")).toHaveText(
      "360p \u00b7 783 kbps",
    );

    // Play advances the shared clock and both panes together.
    await page.getByTestId("replay-play").click();
    await expect(page.getByTestId("replay-play")).toHaveText("Pause");
    await expect.poll(() => clockMs(page)).toBeGreaterThan(31000);
    await page.getByTestId("replay-play").click();
    await expect(page.getByTestId("replay-play")).toHaveText("Play");
    const paused = await clockMs(page);
    await page.waitForTimeout(400);
    expect(await clockMs(page)).toBe(paused);
    const stockMedia = Number(
      (await page.getByTestId("status-stock").textContent())!.match(
        /media ([\d.]+) s/,
      )![1],
    );
    const bufferlessMedia = Number(
      (await page.getByTestId("status-bufferless").textContent())!.match(
        /media ([\d.]+) s/,
      )![1],
    );
    expect(stockMedia - bufferlessMedia).toBeCloseTo(-6.2, 0);
    expect(Math.abs((await videoTime(page, "stock")) - stockMedia)).toBeLessThan(0.35);
    expect(
      Math.abs((await videoTime(page, "bufferless")) - bufferlessMedia),
    ).toBeLessThan(0.35);

    await page.getByTestId("speed-2").click();
    await expect(page.getByTestId("speed-2")).toHaveAttribute("aria-pressed", "true");
    await page.getByTestId("replay-restart").click();
    await expect.poll(() => clockMs(page)).toBe(0);
    await expect(page.getByTestId("overlay-stock")).toHaveText("Starting up");

    // Recorded replays never start live adaptive streams.
    expect(
      requests.filter((url) => url.includes(".mpd") || url.includes(".m4s")),
    ).toEqual([]);
    expect(requests.some((url) => url.includes("/replays/" + SHARP_CLIFF))).toBe(true);
  });

  test("shows recorded stalls on a stall-inducing v4 scenario", async ({ page }) => {
    await page.goto("/compare.html?scenario=" + DEEP_CONGESTION);
    await expect(page.getByTestId("replay")).toBeVisible();
    await expect(page.getByTestId("scenario-meta")).toContainText("Deep congestion");
    await expect(page.getByTestId("summary").locator("tbody tr")).toHaveCount(2);
    // Scrub into the first recorded stall of the Bufferless run.
    await page.getByTestId("replay-scrub").fill("18000");
    await expect(page.getByTestId("overlay-bufferless")).toContainText("Stalled");
    const max = await page.getByTestId("replay-scrub").getAttribute("max");
    await page.getByTestId("replay-scrub").fill(max!);
    await expect(page.getByTestId("summary")).not.toContainText("Playback failure");
  });

  test("shows an explicit not-run state without placeholder metrics", async ({
    page,
  }) => {
    await page.goto("/compare.html?scenario=" + UNRUN);
    const unrun = page.getByTestId("unrun-state");
    await expect(unrun).toBeVisible();
    await expect(unrun).toContainText("Not run yet");
    await expect(page.getByTestId("replay")).toBeHidden();
    await expect(page.locator(".chart-svg")).toHaveCount(0);
    await expect(page.locator("video")).toHaveCount(2);
    expect(await unrun.textContent()).not.toMatch(/\d+(\.\d+)?\s*(ms|kbps|s)\b/);

    await page.goto("/compare.html?scenario=unknown-scenario");
    await expect(page.getByTestId("unrun-state")).toBeVisible();
    await expect(page.getByTestId("unrun-text")).toContainText("unknown-scenario");
    await expect(page.getByTestId("replay")).toBeHidden();
  });
});
