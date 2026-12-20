import type {
  ExperimentEntry,
  ExperimentId,
  ShadowMetrics,
  ShadowReport,
  PilotArmSummary,
  PilotReport,
} from "./data.js";

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

const UNRUN_TEXT: Record<ExperimentId, string> = {
  controlledReplay:
    "The controlled network replay benchmark has not been run yet, so there are no results to show.",
  shadowTesting:
    "Shadow mode runs the model on real viewer connections and logs its download-time predictions without changing what the player does. It validates forecast accuracy and runtime overhead, but it cannot show whether the model prevents stalls. No shadow runs have been executed yet, so there are no results to show.",
  liveAbPilot:
    "The live A/B pilot assigns opted-in viewers to stock playback or Bufferless. It only starts after the controlled benchmark and shadow-mode checks pass, and it reports its sample size and uncertainty rather than treating a few testers as a production win. No pilot has been run yet, so there are no results to show.",
};

const UNRUN_TESTID: Record<ExperimentId, string> = {
  controlledReplay: "controlled-unrun",
  shadowTesting: "shadow-unrun",
  liveAbPilot: "ab-unrun",
};

/**
 * Markup for an experiment that has not been run. It intentionally contains no
 * metrics, sample numbers, or placeholders.
 */
export function renderUnrunState(id: ExperimentId): string {
  return (
    '<div class="unrun results-unrun" data-testid="' +
    UNRUN_TESTID[id] +
    '">' +
    '<p class="unrun-label">Not run yet</p>' +
    "<p>" +
    escapeHtml(UNRUN_TEXT[id]) +
    "</p>" +
    "</div>"
  );
}

/**
 * Markup for an experiment section body based on the manifest status. A
 * completed experiment without a renderer falls back to an error message
 * rather than invented numbers.
 */
export function renderExperimentState(
  entry: ExperimentEntry,
  renderCompleted: (entry: ExperimentEntry) => string | null,
): string {
  if (entry.status === "unrun") {
    return renderUnrunState(entry.id);
  }
  const html = renderCompleted(entry);
  if (html === null) {
    return '<p class="error" role="alert">The published artifacts for this experiment could not be loaded.</p>';
  }
  return html;
}

// Real-network shadow testing ----------------------------------------------

const CLIP_LABELS: Record<string, string> = {
  "big-buck-bunny": "Big Buck Bunny",
  sintel: "Sintel",
};

function ms(value: number | null): string {
  return value === null ? "\u2014" : value.toFixed(1) + " ms";
}

function pct(value: number | null): string {
  return value === null ? "\u2014" : (value * 100).toFixed(1) + "%";
}

function shadowRow(label: string, m: ShadowMetrics, testId: string): string {
  return (
    '<tr data-testid="' +
    testId +
    '"><th scope="row">' +
    escapeHtml(label) +
    "</th><td>" +
    String(m.matchedChunks) +
    "</td><td>" +
    ms(m.p50MaeMs) +
    "</td><td>" +
    ms(m.p50MedAeMs) +
    "</td><td>" +
    pct(m.p90Coverage) +
    "</td><td>" +
    ms(m.inferenceMs.p50) +
    " / " +
    ms(m.inferenceMs.p95) +
    " / " +
    ms(m.inferenceMs.max) +
    "</td></tr>"
  );
}

/**
 * Markup for the published real-network shadow evaluation. Shadow mode only
 * measures forecast accuracy and inference overhead, so the section repeats
 * that limit and never reports stall or quality numbers.
 */
export function renderShadowReport(report: ShadowReport): string {
  const rows = report.sessions.map((s, i) =>
    shadowRow(CLIP_LABELS[s.clip] ?? s.clip, s.metrics, "shadow-session-" + i),
  );
  rows.push(shadowRow("Combined", report.combined, "shadow-combined"));
  const stockInCharge = report.sessions.every(
    (s) => s.policy === "a" && s.customQualityRule === null,
  );
  const totalSeconds = report.sessions.reduce((sum, s) => sum + s.playbackSeconds, 0);
  return (
    '<div class="shadow-results" data-testid="shadow-results">' +
    "<p>" +
    escapeHtml(
      "Shadow mode (" +
        report.id +
        ", model " +
        report.modelVersion +
        ") ran on the live deployment at bufferless.pages.dev. " +
        report.sessions.length +
        " sessions of about " +
        Math.round(totalSeconds / report.sessions.length) +
        " s of playback each were recorded on " +
        (report.executedOnLocalDate ?? report.executedAtIso.slice(0, 10)) +
        ", with two seeks per session.",
    ) +
    "</p>" +
    '<div class="table-scroll"><table class="summary-table shadow-table" data-testid="shadow-table">' +
    '<thead><tr><th scope="col">Session</th><th scope="col">Matched chunks</th>' +
    '<th scope="col">p50 MAE</th><th scope="col">p50 median AE</th>' +
    '<th scope="col">p90 coverage</th>' +
    '<th scope="col">Inference p50 / p95 / max</th></tr></thead><tbody>' +
    rows.join("") +
    "</tbody></table></div>" +
    '<dl class="shadow-meta">' +
    '<dt>Playback control</dt><dd data-testid="shadow-control">' +
    escapeHtml(
      stockInCharge
        ? "Stock dash.js (Policy A) stayed in charge in every session; shadow mode only logged predictions."
        : "Playback control could not be confirmed as stock dash.js for every session.",
    ) +
    "</dd>" +
    "<dt>Network environment</dt><dd>" +
    escapeHtml(report.network) +
    "</dd>" +
    "<dt>Limit</dt><dd>" +
    escapeHtml(report.disclaimer) +
    "</dd>" +
    "</dl>" +
    "</div>"
  );
}

// Small opt-in A/B pilot -----------------------------------------------------

function seconds(msValue: number): string {
  return (msValue / 1000).toFixed(2) + " s";
}

function pilotArmRow(a: PilotArmSummary, testId: string): string {
  return (
    '<tr data-testid="' +
    testId +
    '"><th scope="row">' +
    escapeHtml(a.label) +
    "</th><td>" +
    a.completedSessions +
    " / " +
    a.sessions +
    "</td><td>" +
    seconds(a.totalStallMs) +
    " (" +
    a.stallCount +
    ")</td><td>" +
    ms(a.startupMedianMs) +
    " / " +
    ms(a.startupMaxMs) +
    "</td><td>" +
    a.totalPlayedSeconds.toFixed(1) +
    " s</td><td>" +
    a.qualitySwitches +
    "</td><td>" +
    a.failedDownloads +
    " / " +
    a.consoleErrors +
    "</td></tr>"
  );
}

/**
 * Markup for the small maintainer-run opt-in A/B pilot. The section leads with
 * the sample size and states plainly that the sample is too small to compare
 * the arms.
 */
export function renderPilotReport(report: PilotReport): string {
  const sessionRows = report.sessions
    .map(
      (s) =>
        '<tr data-testid="pilot-session-' +
        s.index +
        '"><td>' +
        s.index +
        "</td><td>" +
        escapeHtml(CLIP_LABELS[s.clip] ?? s.clip) +
        "</td><td>" +
        (s.assignedArm === "c" ? "C (mlp-v5)" : "A (stock)") +
        "</td><td>" +
        escapeHtml(s.effectivePolicy.toUpperCase()) +
        "</td><td>" +
        ms(s.startupDelayMs) +
        "</td><td>" +
        s.playedSeconds.toFixed(1) +
        " s</td><td>" +
        seconds(s.stallMs) +
        "</td><td>" +
        escapeHtml(s.finalQuality ?? "\u2014") +
        "</td><td>" +
        (s.completed ? "Yes" : "No") +
        "</td></tr>",
    )
    .join("");
  return (
    '<div class="shadow-results pilot-results" data-testid="pilot-results">' +
    "<p>" +
    escapeHtml(
      "Pilot " +
        report.id +
        " ran " +
        report.sessions.length +
        " maintainer-started sessions (" +
        report.arms.a.sessions +
        " on Policy A, " +
        report.arms.c.sessions +
        " on Policy C with " +
        report.modelVersion +
        ") against the live deployment at bufferless.pages.dev on " +
        (report.executedOnLocalDate ?? report.executedAtIso.slice(0, 10)) +
        ". " +
        report.playback,
    ) +
    "</p>" +
    '<div class="table-scroll"><table class="summary-table shadow-table" data-testid="pilot-table">' +
    '<thead><tr><th scope="col">Arm</th><th scope="col">Completed</th>' +
    '<th scope="col">Total stall (count)</th>' +
    '<th scope="col">Startup median / max</th>' +
    '<th scope="col">Played</th><th scope="col">Quality switches</th>' +
    '<th scope="col">Failed downloads / console errors</th></tr></thead><tbody>' +
    pilotArmRow(report.arms.a, "pilot-arm-a") +
    pilotArmRow(report.arms.c, "pilot-arm-c") +
    "</tbody></table></div>" +
    '<details class="pilot-sessions"><summary>Per-session results</summary>' +
    '<div class="table-scroll"><table class="summary-table" data-testid="pilot-sessions">' +
    '<thead><tr><th scope="col">#</th><th scope="col">Clip</th><th scope="col">Assigned arm</th>' +
    '<th scope="col">Effective policy</th><th scope="col">Startup</th><th scope="col">Played</th>' +
    '<th scope="col">Stall</th><th scope="col">Final quality</th><th scope="col">Completed</th></tr></thead><tbody>' +
    sessionRows +
    "</tbody></table></div></details>" +
    '<dl class="shadow-meta">' +
    '<dt>Sample size and uncertainty</dt><dd data-testid="pilot-disclaimer">' +
    escapeHtml(report.disclaimer) +
    "</dd>" +
    "<dt>Assignment</dt><dd>" +
    escapeHtml(report.assignmentMethod + " " + report.pageAssignmentNote) +
    "</dd>" +
    "<dt>Network environment</dt><dd>" +
    escapeHtml(report.network) +
    "</dd>" +
    (report.observations.length > 0
      ? "<dt>Observations</dt><dd><ul>" +
        report.observations.map((o) => "<li>" + escapeHtml(o) + "</li>").join("") +
        "</ul></dd>"
      : "") +
    "</dl>" +
    "</div>"
  );
}
