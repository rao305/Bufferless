import type { ExperimentEntry, ExperimentId } from "./data.js";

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
