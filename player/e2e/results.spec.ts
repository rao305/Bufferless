import { expect, test, type Page } from "@playwright/test";

async function openResults(page: Page): Promise<void> {
  await page.goto("/results.html");
  await expect(page.getByTestId("runs-table")).toBeVisible();
}

test.describe("Results page", () => {
  test("is reachable from the Watch and Compare navigation", async ({ page }) => {
    await page.goto("/");
    await page.getByTestId("nav-results").click();
    await expect(page).toHaveURL(/\/results\.html/);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(
      "Experiment results",
    );
    await expect(page.getByTestId("nav-results")).toHaveAttribute(
      "aria-current",
      "page",
    );

    await page.goto("/compare.html");
    await page.getByTestId("nav-results").click();
    await expect(page).toHaveURL(/\/results\.html/);
    await expect(page.getByTestId("runs-table")).toBeVisible();

    await page.getByTestId("nav-watch").click();
    await expect(page).toHaveURL(/\/$|\/index\.html$/);
  });

  test("loads its numbers from the published benchmark artifacts", async ({ page }) => {
    const requested: string[] = [];
    page.on("request", (request) => requested.push(new URL(request.url()).pathname));
    await openResults(page);
    for (const file of [
      "experiments.json",
      "scorecard.json",
      "holdout-runs.json",
      "dev-runs.json",
    ]) {
      expect(requested).toContain("/results-data/" + file);
    }

    const response = await page.request.get("/results-data/scorecard.json");
    expect(response.ok()).toBe(true);
    const scorecard = await response.json();
    await expect(page.getByTestId("prov-commit")).toHaveText(
      scorecard.holdout.gitCommit.slice(0, 12),
    );
    await expect(page.getByTestId("prov-model")).toContainText(
      scorecard.holdout.weightsSha256.slice(0, 16),
    );
  });

  test("separates controlled replay, shadow testing, and the live A/B pilot", async ({
    page,
  }) => {
    await openResults(page);
    const controlled = page.getByTestId("tier-controlled");
    const shadow = page.getByTestId("tier-shadow");
    const ab = page.getByTestId("tier-ab");

    await expect(controlled.getByRole("heading", { level: 2 })).toHaveText(
      "Controlled Network Replay",
    );
    await expect(shadow.getByRole("heading", { level: 2 })).toHaveText(
      "Real-Network Shadow Testing",
    );
    await expect(ab.getByRole("heading", { level: 2 })).toHaveText(
      "Live Viewer A/B Pilot",
    );
    await expect(controlled).toHaveAttribute(
      "data-evidence",
      "controlled-network-replay",
    );
    await expect(shadow).toHaveAttribute("data-evidence", "real-network-shadow");
    await expect(ab).toHaveAttribute("data-evidence", "live-ab-pilot");

    const boxes = await Promise.all(
      [controlled, shadow, ab].map((locator) => locator.boundingBox()),
    );
    expect(boxes[0]!.y + boxes[0]!.height).toBeLessThanOrEqual(boxes[1]!.y);
    expect(boxes[1]!.y + boxes[1]!.height).toBeLessThanOrEqual(boxes[2]!.y);

    await expect(page.getByTestId("holdout-verdict")).toHaveAttribute(
      "data-verdict",
      "pass",
    );
    await expect(page.getByTestId("holdout-verdict")).toContainText(
      "Holdout gate verdict: PASS",
    );
    await expect(page.getByTestId("prov-holdout-sample")).toContainText(
      "32 traces / 128 runs",
    );
    await expect(page.getByTestId("prov-dev-sample")).toContainText(
      "16 traces / 64 runs",
    );
    await expect(page.getByTestId("gates-table").locator("tbody tr")).toHaveCount(5);
    await expect(page.getByTestId("arms-table").locator("tbody tr")).toHaveCount(4);
    await expect(page.getByTestId("ci-note")).toContainText(
      "run/seed level, not individual chunks",
    );
  });

  test("shows explicit unrun states without placeholder metrics", async ({ page }) => {
    await openResults(page);
    for (const [tier, state] of [
      ["tier-shadow", "shadow-unrun"],
      ["tier-ab", "ab-unrun"],
    ] as const) {
      const section = page.getByTestId(tier);
      const unrun = page.getByTestId(state);
      await expect(unrun).toBeVisible();
      await expect(unrun).toContainText("Not run yet");
      await expect(section.locator("table")).toHaveCount(0);
      const text = (await section.innerText()).replace(/tier \d of \d/i, "");
      expect(text).not.toMatch(/\d/);
      expect(text).not.toMatch(/%/);
    }
  });

  test("switches between holdout and development splits and script subsets", async ({
    page,
  }) => {
    await openResults(page);
    await expect(page.getByTestId("aggregate-context")).toContainText("Holdout split");
    await page.getByTestId("subset-select").selectOption("unstable");
    await expect(page.getByTestId("aggregate-context")).toContainText(
      "unstable scripts",
    );
    await page.getByTestId("split-select").selectOption("dev");
    await expect(page.getByTestId("aggregate-context")).toContainText(
      "Development split",
    );
    await expect(page.getByTestId("gates-table")).toBeVisible();
    await expect(page.getByTestId("runs-split-summary")).toContainText("64 runs");
    await expect(page.getByTestId("runs-count")).toHaveText(
      "Showing 64 of 64 runs in this split.",
    );
    await expect(
      page.getByTestId("runs-table").getByTestId("run-compare-link"),
    ).toHaveCount(0);
  });

  test("reaches individual runs and failures from the aggregate view", async ({
    page,
  }) => {
    await openResults(page);
    await expect(page.getByTestId("runs-table").locator("tbody tr")).toHaveCount(128);

    await page.getByTestId("show-failures").click();
    await expect(page.getByTestId("run-filter-status")).toHaveValue("failures");
    const rows = page.getByTestId("runs-table").locator("tbody tr");
    // Every benchmark-v5 holdout run completed, so the failures filter is empty.
    // The empty state is rendered as a single placeholder row.
    await expect(page.getByTestId("runs-empty")).toBeVisible();
    await expect(rows).toHaveCount(1);
    await expect(page.getByTestId("runs-count")).toHaveText(
      "Showing 0 of 128 runs in this split.",
    );

    await page.getByTestId("run-filter-arm").selectOption("c");
    await page.getByTestId("run-filter-clip").selectOption("big-buck-bunny");
    await expect(page.getByTestId("runs-empty")).toBeVisible();
    await expect(rows).toHaveCount(1);

    await page.getByTestId("run-filter-status").selectOption("completed");
    await expect(rows).toHaveCount(16);

    await page.getByTestId("run-filter-script").selectOption("recovery");
    await expect(rows).toHaveCount(2);
    await page.getByTestId("run-filter-script").selectOption("all");

    await page.getByTestId("run-filter-status").selectOption("all");
    await page.getByTestId("run-filter-arm").selectOption("all");
    await page.getByTestId("run-filter-clip").selectOption("all");
    await page.getByTestId("run-filter-script").selectOption("steady-fast");
    await expect(rows).toHaveCount(16);
  });

  test("deep-links recorded runs to the Compare page", async ({ page }) => {
    await openResults(page);
    await page.getByTestId("run-filter-script").selectOption("recovery");
    const row = page.locator(
      'tr[data-run-key="big-buck-bunny__recovery__seed-209__c"]',
    );
    const link = row.getByTestId("run-compare-link");
    await expect(link).toHaveAttribute(
      "href",
      "/compare.html?scenario=big-buck-bunny__recovery__seed-209",
    );
    await expect(
      page
        .locator('tr[data-run-key="sintel__recovery__seed-209__c"]')
        .getByTestId("run-compare-link"),
    ).toHaveCount(0);

    await link.click();
    await expect(page).toHaveURL(
      /\/compare\.html\?scenario=big-buck-bunny__recovery__seed-209$/,
    );
    await expect(page.getByTestId("scenario-select")).toHaveValue(
      "big-buck-bunny__recovery__seed-209",
    );
    await expect(page.getByTestId("replay")).toBeVisible();
  });
});
