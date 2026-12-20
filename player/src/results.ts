import "./styles.css";
import {
  ARM_NAMES,
  compareLinkForRun,
  filterRuns,
  findExperiment,
  isFailedRun,
  parseExperimentsManifest,
  parseRecordedScenarioIds,
  parseRunFile,
  parseShadowReport,
  parsePilotReport,
  parseScorecard,
  type ArmName,
  type ArmSummary,
  type BootstrapCI,
  type ExperimentEntry,
  type ExperimentsManifest,
  type GateCheck,
  type RunFile,
  type RunFilter,
  type RunRecord,
  type Scorecard,
  type SplitName,
  type SubsetName,
} from "./results/data.js";
import {
  escapeHtml,
  renderExperimentState,
  renderShadowReport,
  renderPilotReport,
  renderUnrunState,
} from "./results/view.js";

const DATA_BASE = "/results-data/";
const DASH = "\u2014";

const ARM_LABELS: Record<ArmName, string> = {
  a: "A \u00b7 Stock dash.js",
  b: "B \u00b7 Throughput heuristic",
  c: "C \u00b7 Learned (mlp-v5)",
  lowest: "Lowest \u00b7 Fixed lowest tier",
};

const STATUS_LABELS: Record<string, string> = {
  completed: "Completed",
  playback_failure: "Playback failure",
  startup_failure: "Startup failure",
  timeout: "Timed out",
};

function requireElement<T extends HTMLElement>(id: string): T {
  const element = document.getElementById(id);
  if (!element) {
    throw new Error("Missing element #" + id);
  }
  return element as T;
}

const errorEl = requireElement<HTMLElement>("results-error");
const controlledBody = requireElement<HTMLElement>("controlled-body");
const shadowBody = requireElement<HTMLElement>("shadow-body");
const abBody = requireElement<HTMLElement>("ab-body");

interface ControlledData {
  entry: ExperimentEntry;
  scorecard: Scorecard;
  runs: Record<SplitName, RunFile>;
  recordedScenarioIds: Set<string>;
}

let controlled: ControlledData | null = null;
let split: SplitName = "holdout";
let subset: SubsetName = "all";
const runFilter: RunFilter = {
  status: "all",
  arm: "all",
  script: "all",
  clip: "all",
};

async function fetchJson(url: string): Promise<unknown> {
  const response = await fetch(url, { cache: "no-cache" });
  if (!response.ok) {
    throw new Error("Could not load " + url + " (HTTP " + response.status + ")");
  }
  return response.json();
}

function showError(message: string): void {
  errorEl.textContent = message;
  errorEl.hidden = false;
}

// Formatting helpers -------------------------------------------------------

function fixed(value: number | null, digits: number, suffix = ""): string {
  return value === null ? DASH : value.toFixed(digits) + suffix;
}

function int(value: number | null): string {
  return value === null ? DASH : Math.round(value).toLocaleString("en-US");
}

function percent(value: number | null, digits = 1): string {
  return value === null ? DASH : (value * 100).toFixed(digits) + "%";
}

function signed(value: number, digits: number, suffix = ""): string {
  const rounded = Number(value.toFixed(digits));
  const sign = rounded > 0 ? "+" : rounded < 0 ? "\u2212" : "";
  return sign + Math.abs(rounded).toFixed(digits) + suffix;
}

function ciText(ci: BootstrapCI, format: (value: number) => string, scale = 1): string {
  if (ci.estimate === null) {
    return DASH;
  }
  const estimate = format(ci.estimate * scale);
  if (ci.ciLow === null || ci.ciHigh === null) {
    return estimate;
  }
  return (
    estimate + " [" + format(ci.ciLow * scale) + ", " + format(ci.ciHigh * scale) + "]"
  );
}

function withUnit(text: string, unit: string): string {
  return text === DASH ? DASH : text + " " + unit;
}

function utc(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  return date.toISOString().replace("T", " ").slice(0, 16) + " UTC";
}

function statusLabel(status: string): string {
  return STATUS_LABELS[status] ?? status;
}

function cell(value: string, tag: "td" | "th" = "td"): string {
  const scope = tag === "th" ? ' scope="row"' : "";
  return "<" + tag + scope + ">" + escapeHtml(value) + "</" + tag + ">";
}

function table(
  className: string,
  testId: string,
  headers: string[],
  rows: string[],
): string {
  return (
    '<div class="table-scroll"><table class="summary-table ' +
    className +
    '" data-testid="' +
    testId +
    '"><thead><tr>' +
    headers.map((h) => '<th scope="col">' + escapeHtml(h) + "</th>").join("") +
    "</tr></thead><tbody>" +
    rows.join("") +
    "</tbody></table></div>"
  );
}

// Controlled replay rendering ----------------------------------------------

function renderVerdict(check: GateCheck): string {
  const passed = check.overallPassed;
  return (
    '<div class="verdict ' +
    (passed ? "verdict-pass" : "verdict-fail") +
    '" data-testid="holdout-verdict" data-verdict="' +
    (passed ? "pass" : "fail") +
    '">' +
    '<span class="verdict-badge">Holdout gate verdict: ' +
    (passed ? "PASS" : "FAIL") +
    "</span>" +
    '<p class="verdict-text">' +
    escapeHtml(check.recommendation) +
    "</p></div>"
  );
}

function renderProvenance(data: ControlledData): string {
  const sc = data.scorecard;
  const holdout = sc.splits.holdout;
  const dev = sc.splits.dev;
  const gates = sc.gateChecks.holdout;
  const benchmark = data.entry.benchmarkId ?? "benchmark-v5";
  const items: [string, string, string][] = [
    ["Benchmark", benchmark, "prov-benchmark"],
    ["Holdout commit", holdout.gitCommit.slice(0, 12), "prov-commit"],
    ["Dev commit", dev.gitCommit.slice(0, 12), "prov-dev-commit"],
    [
      "Model",
      holdout.modelVersion +
        " \u00b7 weights SHA-256 " +
        holdout.weightsSha256.slice(0, 16),
      "prov-model",
    ],
    ["Browser", "Chromium " + holdout.chromiumVersion, "prov-chromium"],
    ["Gates frozen", utc(gates.gatesFrozenAtIso), "prov-gates-frozen"],
    [
      "Holdout sample",
      holdout.traceCount +
        " traces / " +
        holdout.runCount +
        " runs (seeds " +
        holdout.seeds.join(", ") +
        ")",
      "prov-holdout-sample",
    ],
    [
      "Dev sample",
      dev.traceCount +
        " traces / " +
        dev.runCount +
        " runs (seed " +
        dev.seeds.join(", ") +
        ")",
      "prov-dev-sample",
    ],
  ];
  return (
    '<dl class="provenance" data-testid="provenance">' +
    items
      .map(
        ([label, value, id]) =>
          "<div><dt>" +
          escapeHtml(label) +
          '</dt><dd data-testid="' +
          id +
          '">' +
          escapeHtml(value) +
          "</dd></div>",
      )
      .join("") +
    "</dl>" +
    '<p class="results-note">Source artifacts: <code>reports/' +
    escapeHtml(benchmark) +
    "/scorecard.json</code>, <code>holdout-runs.json</code>, <code>dev-runs.json</code>, and <code>gates.json</code>, served at <code>/results-data/</code>. A trace is one clip, network script, and seed combination run once per arm.</p>"
  );
}

function option(value: string, label: string, selected: string): string {
  return (
    '<option value="' +
    escapeHtml(value) +
    '"' +
    (value === selected ? " selected" : "") +
    ">" +
    escapeHtml(label) +
    "</option>"
  );
}

function renderControls(data: ControlledData): string {
  const sc = data.scorecard;
  return (
    '<div class="results-controls" role="group" aria-label="Aggregate view options">' +
    '<label class="mode-select">Split <select id="split-select" data-testid="split-select">' +
    option(
      "holdout",
      "Holdout (primary, seeds " + sc.splits.holdout.seeds.join(", ") + ")",
      split,
    ) +
    option(
      "dev",
      "Development (secondary, seed " + sc.splits.dev.seeds.join(", ") + ")",
      split,
    ) +
    "</select></label>" +
    '<label class="mode-select">Scripts <select id="subset-select" data-testid="subset-select">' +
    option("all", "All scripts", subset) +
    option("unstable", "Unstable scripts only", subset) +
    "</select></label>" +
    "</div>"
  );
}

function renderGates(check: GateCheck, splitName: SplitName): string {
  const rows = check.gates.map(
    (gate) =>
      '<tr data-gate="' +
      escapeHtml(gate.id) +
      '" data-passed="' +
      String(gate.passed) +
      '">' +
      cell(gate.description, "th") +
      cell(gate.threshold) +
      cell(gate.actual) +
      '<td><span class="gate-result ' +
      (gate.passed ? "gate-pass" : "gate-fail") +
      '">' +
      (gate.passed ? "Pass" : "Fail") +
      "</span></td></tr>",
  );
  const passedCount = check.gates.filter((g) => g.passed).length;
  return (
    '<section class="results-block" aria-labelledby="gates-title">' +
    '<div class="block-head"><h3 id="gates-title">Frozen gate results (' +
    (splitName === "holdout" ? "holdout" : "development") +
    ')</h3><span class="block-meta" data-testid="gates-summary">' +
    passedCount +
    " of " +
    check.gates.length +
    " passed \u00b7 overall " +
    (check.overallPassed ? "PASS" : "FAIL") +
    "</span></div>" +
    '<p class="results-note">Thresholds were frozen from the development split on ' +
    escapeHtml(utc(check.gatesFrozenAtIso)) +
    ", before the holdout ran.</p>" +
    table(
      "gates-table",
      "gates-table",
      ["Gate", "Threshold", "Actual", "Result"],
      rows,
    ) +
    "</section>"
  );
}

function renderArms(arms: Record<ArmName, ArmSummary>): string {
  const rows = ARM_NAMES.map((arm) => {
    const a = arms[arm];
    return (
      '<tr data-arm="' +
      arm +
      '">' +
      cell(ARM_LABELS[arm], "th") +
      cell(a.completedCount + " / " + a.failedCount) +
      cell(percent(a.completionRate)) +
      cell(fixed(a.totalRebufferMs / 1000, 2)) +
      cell(fixed(a.stalledSecondsPerPlayedMinute, 2)) +
      cell(int(a.timeWeightedBitrateKbps)) +
      cell(String(a.totalQualitySwitches)) +
      cell(int(a.startupMedianMs) + " / " + int(a.startupP95Ms)) +
      cell(
        ["360p", "480p", "720p"]
          .map((tier) => fixed(a.minutesPerTier[tier] ?? 0, 2))
          .join(" / "),
      ) +
      "</tr>"
    );
  });
  return (
    '<section class="results-block" aria-labelledby="arms-title">' +
    '<div class="block-head"><h3 id="arms-title">Aggregate results by arm</h3></div>' +
    table(
      "arms-table",
      "arms-table",
      [
        "Arm",
        "Runs (done / failed)",
        "Completion",
        "Total stall (s)",
        "Stall s / min played",
        "Time-weighted bitrate (kbps)",
        "Switches",
        "Startup p50 / p95 (ms)",
        "Minutes 360p / 480p / 720p",
      ],
      rows,
    ) +
    '<p class="results-note">Failed runs are counted in the completion column and excluded from stall, bitrate, and startup statistics, which use completed runs only.</p>' +
    "</section>"
  );
}

function renderComparisons(
  comparisons: Scorecard["splits"]["holdout"]["subsets"]["all"]["comparisons"],
): string {
  const entries: [string, (typeof comparisons)["aVsC"]][] = [
    ["A vs C (product)", comparisons.aVsC],
    ["B vs C (ML added)", comparisons.bVsC],
    ["A vs lowest (sanity check)", comparisons.aVsLowest],
  ];
  const rows = entries.map(([label, c]) => {
    return (
      "<tr>" +
      cell(label + " \u00b7 n = " + c.nTraces, "th") +
      cell(
        withUnit(
          ciText(c.stallDeltaMs, (v) => signed(v / 1000, 2)),
          "s",
        ),
      ) +
      cell(ciText(c.stallReductionFraction, (v) => signed(v, 1, "%"), 100)) +
      cell(
        withUnit(
          ciText(c.bitrateDeltaKbps, (v) => signed(v, 0)),
          "kbps",
        ),
      ) +
      cell(ciText(c.bitrateRelativeChange, (v) => signed(v, 1, "%"), 100)) +
      cell(
        withUnit(
          ciText(c.startupDeltaMs, (v) => signed(v, 0)),
          "ms",
        ),
      ) +
      "</tr>"
    );
  });
  return (
    '<section class="results-block" aria-labelledby="paired-title">' +
    '<div class="block-head"><h3 id="paired-title">Paired differences, candidate minus baseline (95% CI)</h3></div>' +
    table(
      "paired-table",
      "paired-table",
      [
        "Comparison",
        "Stall difference (s)",
        "Stall reduction",
        "Bitrate difference (kbps)",
        "Bitrate change",
        "Startup difference (ms)",
      ],
      rows,
    ) +
    '<p class="results-note" data-testid="ci-note">Each value is the paired difference between the two arms on the same trace. The 95% confidence intervals come from a paired bootstrap that resamples whole traces (clip, script, and seed) at the run/seed level, not individual chunks. ' +
    DASH +
    " means the statistic is undefined, for example a stall reduction when the baseline had no stall time.</p>" +
    "</section>"
  );
}

function renderModel(arms: Record<ArmName, ArmSummary>): string {
  const rows = ARM_NAMES.filter((arm) => arms[arm].model.predictionCount > 0).map(
    (arm) => {
      const m = arms[arm].model;
      return (
        '<tr data-arm="' +
        arm +
        '">' +
        cell(ARM_LABELS[arm], "th") +
        cell(int(m.predictionCount)) +
        cell(fixed(m.p50MedAeMs, 1)) +
        cell(fixed(m.p50MaeMs, 1)) +
        cell(fixed(m.p90PinballLossMs, 1)) +
        cell(percent(m.p90EmpiricalCoverage)) +
        cell(
          percent(m.fallbackRate) +
            " (" +
            m.fallbackCount +
            " / " +
            m.decisionCount +
            ")",
        ) +
        cell(fixed(m.inferenceP50Ms, 2) + " / " + fixed(m.inferenceP95Ms, 2)) +
        "</tr>"
      );
    },
  );
  const body =
    rows.length > 0
      ? table(
          "model-table",
          "model-table",
          [
            "Arm",
            "Predictions",
            "p50 median abs. error (ms)",
            "p50 mean abs. error (ms)",
            "p90 pinball loss (ms)",
            "p90 coverage",
            "Fallback rate",
            "Worker latency p50 / p95 (ms)",
          ],
          rows,
        )
      : '<p class="results-note">No arm logged download-time predictions in this subset.</p>';
  return (
    '<section class="results-block" aria-labelledby="model-title">' +
    '<div class="block-head"><h3 id="model-title">Model accuracy and runtime</h3></div>' +
    body +
    '<p class="results-note">Errors compare each logged prediction with the observed download time of the requested tier. Policy C logs its model predictions, and Policy B logs its throughput-based estimates. The gap between median and mean absolute error shows a small number of large misses.</p>' +
    "</section>"
  );
}

function uniqueSorted(values: string[]): string[] {
  return Array.from(new Set(values)).sort();
}

function renderRunFilters(runs: RunRecord[]): string {
  const scripts = uniqueSorted(runs.map((r) => r.script));
  const clips = uniqueSorted(runs.map((r) => r.clip));
  return (
    '<div class="results-controls run-filters" role="group" aria-label="Individual run filters">' +
    '<label class="mode-select">Status <select id="run-status" data-testid="run-filter-status">' +
    option("all", "All", runFilter.status) +
    option("failures", "Failures only", runFilter.status) +
    option("completed", "Completed", runFilter.status) +
    "</select></label>" +
    '<label class="mode-select">Arm <select id="run-arm" data-testid="run-filter-arm">' +
    option("all", "All arms", runFilter.arm) +
    ARM_NAMES.map((arm) => option(arm, ARM_LABELS[arm], runFilter.arm)).join("") +
    "</select></label>" +
    '<label class="mode-select">Script <select id="run-script" data-testid="run-filter-script">' +
    option("all", "All scripts", runFilter.script) +
    scripts.map((s) => option(s, s, runFilter.script)).join("") +
    "</select></label>" +
    '<label class="mode-select">Clip <select id="run-clip" data-testid="run-filter-clip">' +
    option("all", "All clips", runFilter.clip) +
    clips.map((c) => option(c, c, runFilter.clip)).join("") +
    "</select></label>" +
    "</div>"
  );
}

function renderRunRows(data: ControlledData, runs: RunRecord[]): string {
  if (runs.length === 0) {
    return '<tr><td colspan="9" class="empty-row" data-testid="runs-empty">No runs match these filters.</td></tr>';
  }
  return runs
    .map((run) => {
      const failed = isFailedRun(run);
      const link = compareLinkForRun(run, data.recordedScenarioIds);
      return (
        '<tr data-run-key="' +
        escapeHtml(run.runKey) +
        '" data-status="' +
        escapeHtml(run.status) +
        '" data-arm="' +
        run.arm +
        '"' +
        (failed ? ' class="is-failure"' : "") +
        ">" +
        cell(run.clip, "th") +
        cell(run.script) +
        cell(String(run.seed)) +
        cell(run.arm) +
        "<td>" +
        escapeHtml(statusLabel(run.status)) +
        "</td>" +
        '<td class="run-error">' +
        escapeHtml(run.errorMessage ?? "") +
        "</td>" +
        cell(fixed(run.rebufferDurationMs / 1000, 2)) +
        cell(int(run.timeWeightedBitrateKbps)) +
        cell(int(run.startupDelayMs)) +
        "<td>" +
        (link
          ? '<a class="run-link" href="' +
            escapeHtml(link) +
            '" data-testid="run-compare-link">Open in Compare</a>'
          : '<span class="run-nolink">No replay</span>') +
        "</td></tr>"
      );
    })
    .join("");
}

function renderRunsExplorer(data: ControlledData): string {
  const runs = data.runs[split].runs;
  const failed = runs.filter(isFailedRun).length;
  return (
    '<section class="results-block" id="runs" aria-labelledby="runs-title" data-testid="runs-explorer">' +
    '<div class="block-head"><h3 id="runs-title">Individual runs and failures (' +
    (split === "holdout" ? "holdout" : "development") +
    ')</h3><span class="block-meta" data-testid="runs-split-summary">' +
    runs.length +
    " runs \u00b7 " +
    failed +
    " failed</span></div>" +
    '<p class="results-note">Every run in the selected split, read from <code>' +
    (split === "holdout" ? "holdout-runs.json" : "dev-runs.json") +
    '</code>. <button type="button" class="link-button" id="show-failures" data-testid="show-failures">Show failures only</button></p>' +
    renderRunFilters(runs) +
    '<p class="results-note" data-testid="runs-count" aria-live="polite"></p>' +
    '<div class="table-scroll"><table class="summary-table runs-table" data-testid="runs-table"><thead><tr>' +
    [
      "Clip",
      "Script",
      "Seed",
      "Arm",
      "Status",
      "Error",
      "Stall (s)",
      "Bitrate (kbps)",
      "Startup (ms)",
      "Replay",
    ]
      .map((h) => '<th scope="col">' + h + "</th>")
      .join("") +
    '</tr></thead><tbody id="runs-body"></tbody></table></div>' +
    '<p class="results-note">"Open in Compare" appears when that scenario has a recorded side-by-side replay. Compare shows Stock (A) and Bufferless (C) for the scenario.</p>' +
    "</section>"
  );
}

function updateRunRows(): void {
  if (!controlled) {
    return;
  }
  const all = controlled.runs[split].runs;
  const filtered = filterRuns(all, runFilter);
  const body = document.getElementById("runs-body");
  if (body) {
    body.innerHTML = renderRunRows(controlled, filtered);
  }
  const count = document.querySelector<HTMLElement>('[data-testid="runs-count"]');
  if (count) {
    count.textContent =
      "Showing " + filtered.length + " of " + all.length + " runs in this split.";
  }
}

function renderAggregate(data: ControlledData): string {
  const splitSummary = data.scorecard.splits[split];
  const subsetSummary = splitSummary.subsets[subset];
  return (
    '<p class="results-note" data-testid="aggregate-context">' +
    (split === "holdout" ? "Holdout" : "Development") +
    " split \u00b7 " +
    (subset === "all" ? "all scripts" : "unstable scripts: ") +
    (subset === "all" ? "" : escapeHtml(subsetSummary.scripts.join(", "))) +
    " \u00b7 " +
    subsetSummary.traceCount +
    " traces</p>" +
    renderGates(data.scorecard.gateChecks[split], split) +
    renderArms(subsetSummary.arms) +
    renderComparisons(subsetSummary.comparisons) +
    renderModel(subsetSummary.arms)
  );
}

function renderControlled(data: ControlledData): void {
  controlledBody.innerHTML =
    renderVerdict(data.scorecard.gateChecks.holdout) +
    renderProvenance(data) +
    renderControls(data) +
    '<div id="aggregate" data-testid="aggregate">' +
    renderAggregate(data) +
    "</div>" +
    renderRunsExplorer(data);

  const splitSelect = requireElement<HTMLSelectElement>("split-select");
  const subsetSelect = requireElement<HTMLSelectElement>("subset-select");
  splitSelect.addEventListener("change", () => {
    split = splitSelect.value === "dev" ? "dev" : "holdout";
    runFilter.script = "all";
    runFilter.clip = "all";
    renderControlled(data);
  });
  subsetSelect.addEventListener("change", () => {
    subset = subsetSelect.value === "unstable" ? "unstable" : "all";
    const aggregate = requireElement<HTMLElement>("aggregate");
    aggregate.innerHTML = renderAggregate(data);
  });

  const bind = (id: string, apply: (value: string) => void): void => {
    const select = requireElement<HTMLSelectElement>(id);
    select.addEventListener("change", () => {
      apply(select.value);
      updateRunRows();
    });
  };
  bind("run-status", (value) => {
    runFilter.status = value === "failures" || value === "completed" ? value : "all";
  });
  bind("run-arm", (value) => {
    runFilter.arm = (ARM_NAMES as string[]).includes(value)
      ? (value as ArmName)
      : "all";
  });
  bind("run-script", (value) => {
    runFilter.script = value;
  });
  bind("run-clip", (value) => {
    runFilter.clip = value;
  });
  requireElement<HTMLButtonElement>("show-failures").addEventListener("click", () => {
    runFilter.status = "failures";
    requireElement<HTMLSelectElement>("run-status").value = "failures";
    updateRunRows();
    document.getElementById("runs")?.scrollIntoView({ block: "start" });
  });
  updateRunRows();
}

// Loading ------------------------------------------------------------------

async function loadControlled(entry: ExperimentEntry): Promise<ControlledData> {
  const artifact = (key: string, fallback: string): string =>
    DATA_BASE + (entry.artifacts[key] ?? fallback);
  const [scorecardRaw, holdoutRaw, devRaw] = await Promise.all([
    fetchJson(artifact("scorecard", "scorecard.json")),
    fetchJson(artifact("holdoutRuns", "holdout-runs.json")),
    fetchJson(artifact("devRuns", "dev-runs.json")),
  ]);
  let recordedScenarioIds = new Set<string>();
  try {
    recordedScenarioIds = parseRecordedScenarioIds(
      await fetchJson("/replays/index.json"),
    );
  } catch {
    // Without the replay index, runs simply show no Compare link.
  }
  return {
    entry,
    scorecard: parseScorecard(scorecardRaw),
    runs: { holdout: parseRunFile(holdoutRaw), dev: parseRunFile(devRaw) },
    recordedScenarioIds,
  };
}

async function init(): Promise<void> {
  let manifest: ExperimentsManifest;
  try {
    manifest = parseExperimentsManifest(
      await fetchJson(DATA_BASE + "experiments.json"),
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    showError("The experiment manifest could not be loaded. " + message);
    controlledBody.innerHTML =
      '<p class="error">No published experiment artifacts are available.</p>';
    return;
  }

  const shadow = findExperiment(manifest, "shadowTesting");
  const ab = findExperiment(manifest, "liveAbPilot");
  shadowBody.innerHTML = renderExperimentState(shadow, () => null);
  if (shadow.status === "completed") {
    try {
      const summaryFile = shadow.artifacts.summary ?? "shadow-summary.json";
      const report = parseShadowReport(await fetchJson(DATA_BASE + summaryFile));
      shadowBody.innerHTML = renderExperimentState(shadow, () =>
        renderShadowReport(report),
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      showError("The shadow-mode artifacts could not be loaded. " + message);
    }
  }
  abBody.innerHTML = renderExperimentState(ab, () => null);
  if (ab.status === "completed") {
    try {
      const summaryFile = ab.artifacts.summary ?? "pilot-summary.json";
      const report = parsePilotReport(await fetchJson(DATA_BASE + summaryFile));
      abBody.innerHTML = renderExperimentState(ab, () => renderPilotReport(report));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      showError("The A/B pilot artifacts could not be loaded. " + message);
    }
  }

  const replay = findExperiment(manifest, "controlledReplay");
  if (replay.status === "unrun") {
    controlledBody.innerHTML = renderUnrunState("controlledReplay");
    return;
  }
  try {
    controlled = await loadControlled(replay);
    renderControlled(controlled);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    showError("The controlled replay artifacts could not be loaded. " + message);
    controlledBody.innerHTML = renderExperimentState(replay, () => null);
  }
}

void init();
