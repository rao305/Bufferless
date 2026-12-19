import "./styles.css";
import { CATALOG_CLIPS, joinMediaUrl, resolveMediaBaseUrl } from "./catalog.js";
import {
  bufferChartData,
  downloadChartData,
  qualityChartData,
  renderChart,
  type ChartHandle,
} from "./replay/charts.js";
import {
  armStateAt,
  clampClock,
  parseReplayIndex,
  parseReplayTrace,
  selectScenario,
  type ArmReplayState,
  type ReplayArmKey,
  type ReplayArmTrace,
  type ReplayIndex,
  type ReplayScenarioEntry,
  type ReplayTrace,
} from "./replay/trace.js";

function requireElement<T extends HTMLElement>(id: string): T {
  const element = document.getElementById(id);
  if (!element) {
    throw new Error("Missing element #" + id);
  }
  return element as T;
}

const REPLAY_BASE = "/replays/";
const ARM_KEYS: ReplayArmKey[] = ["stock", "bufferless"];
const mediaBaseUrl = resolveMediaBaseUrl(import.meta.env.VITE_MEDIA_BASE_URL);

const select = requireElement<HTMLSelectElement>("scenario");
const errorEl = requireElement<HTMLElement>("compare-error");
const unrunEl = requireElement<HTMLElement>("unrun");
const unrunText = requireElement<HTMLElement>("unrun-text");
const replayEl = requireElement<HTMLElement>("replay");
const metaEl = requireElement<HTMLElement>("scenario-meta");
const playButton = requireElement<HTMLButtonElement>("replay-play");
const restartButton = requireElement<HTMLButtonElement>("replay-restart");
const scrub = requireElement<HTMLInputElement>("replay-scrub");
const timeEl = requireElement<HTMLElement>("replay-time");
const speedButtons = Array.from(
  document.querySelectorAll<HTMLButtonElement>(".speed-button"),
);
const summaryEl = requireElement<HTMLElement>("summary");

interface Pane {
  key: ReplayArmKey;
  video: HTMLVideoElement;
  overlay: HTMLElement;
  badge: HTMLElement;
  status: HTMLElement;
}

const panes: Pane[] = ARM_KEYS.map((key) => ({
  key,
  video: requireElement<HTMLVideoElement>("video-" + key),
  overlay: requireElement<HTMLElement>("overlay-" + key),
  badge: requireElement<HTMLElement>("badge-" + key),
  status: requireElement<HTMLElement>("status-" + key),
}));

let index: ReplayIndex | null = null;
let trace: ReplayTrace | null = null;
let charts: ChartHandle[] = [];
let clockMs = 0;
let playing = false;
let speed = 1;
let lastFrame: number | null = null;
let frameHandle: number | null = null;
let loadToken = 0;

function showError(message: string): void {
  errorEl.textContent = message;
  errorEl.hidden = false;
}

function clearError(): void {
  errorEl.hidden = true;
  errorEl.textContent = "";
}

async function fetchJson(url: string): Promise<unknown> {
  const response = await fetch(url, { cache: "no-cache" });
  if (!response.ok) {
    throw new Error("Could not load " + url + " (HTTP " + response.status + ")");
  }
  return response.json();
}

function formatSeconds(ms: number, digits = 1): string {
  return (ms / 1000).toFixed(digits) + " s";
}

function statusLabel(status: string): string {
  switch (status) {
    case "completed":
      return "Completed";
    case "playback_failure":
      return "Playback failure";
    case "startup_failure":
      return "Startup failure";
    case "timeout":
      return "Timed out";
    default:
      return status;
  }
}

function renderScenarioOptions(entries: ReplayScenarioEntry[]): void {
  select.replaceChildren(
    ...entries.map((entry) => {
      const option = document.createElement("option");
      option.value = entry.id;
      option.textContent = entry.recorded
        ? entry.label
        : entry.label + " (not run yet)";
      return option;
    }),
  );
}

function showUnrun(
  entry: ReplayScenarioEntry | null,
  requestedId: string | null,
): void {
  pause();
  trace = null;
  replayEl.hidden = true;
  unrunEl.hidden = false;
  const name = entry ? entry.label : (requestedId ?? "This scenario");
  unrunText.textContent =
    name +
    " has no recorded runs yet. Nothing is shown for it until a recorded Stock and Bufferless run pair is published.";
  if (entry) {
    select.value = entry.id;
  } else {
    select.selectedIndex = -1;
  }
  for (const pane of panes) {
    pane.video.removeAttribute("src");
    pane.video.load();
  }
}

function describeMeta(t: ReplayTrace, entry: ReplayScenarioEntry): string {
  return (
    entry.clipTitle +
    " \u00b7 " +
    entry.scriptLabel +
    " network script v" +
    t.scriptVersion +
    " \u00b7 seed " +
    t.seed +
    " \u00b7 " +
    t.split +
    " split \u00b7 benchmark commit " +
    t.gitCommit.slice(0, 7)
  );
}

function summaryCell(text: string, tag: "td" | "th" = "td"): HTMLTableCellElement {
  const cell = document.createElement(tag);
  cell.textContent = text;
  return cell;
}

function renderSummary(t: ReplayTrace): void {
  const table = document.createElement("table");
  table.className = "summary-table";
  const head = document.createElement("tr");
  for (const label of [
    "Run",
    "Startup delay",
    "Rebuffering",
    "Time-weighted bitrate",
    "Quality switches",
    "Status",
  ]) {
    head.append(summaryCell(label, "th"));
  }
  const thead = document.createElement("thead");
  thead.append(head);
  table.append(thead);
  const body = document.createElement("tbody");
  for (const key of ARM_KEYS) {
    const arm = t.arms[key];
    const s = arm.summary;
    const row = document.createElement("tr");
    row.dataset["arm"] = key;
    row.append(
      summaryCell(
        key === "stock"
          ? "Stock (dash.js 5.3.0)"
          : "Bufferless (Policy C \u00b7 " +
              (t.arms.bufferless.modelVersion ?? "model unknown") +
              ")",
        "th",
      ),
      summaryCell(
        s.startupDelayMs === null ? "No first frame" : s.startupDelayMs + " ms",
      ),
      summaryCell(
        formatSeconds(s.rebufferDurationMs, 2) +
          " (" +
          s.rebufferCount +
          (s.rebufferCount === 1 ? " stall)" : " stalls)"),
      ),
      summaryCell(
        s.timeWeightedBitrateKbps === null
          ? "\u2014"
          : s.timeWeightedBitrateKbps + " kbps",
      ),
      summaryCell(String(s.qualitySwitchCount)),
      summaryCell(
        statusLabel(arm.status) + (arm.errorMessage ? ": " + arm.errorMessage : ""),
      ),
    );
    if (arm.status !== "completed") {
      row.classList.add("is-failure");
    }
    body.append(row);
  }
  table.append(body);
  summaryEl.replaceChildren(table);
}

function renderCharts(t: ReplayTrace): void {
  const buffer = bufferChartData(t);
  const quality = qualityChartData(t);
  const downloads = downloadChartData(t);
  charts = [
    renderChart(
      requireElement("chart-buffer"),
      { durationMs: t.durationMs, yMax: buffer.yMax, yLabel: "Playable buffer (s)" },
      buffer.series,
      [],
      buffer.bands,
    ),
    renderChart(
      requireElement("chart-quality"),
      {
        durationMs: t.durationMs,
        yMax: quality.yMax,
        yTicks: quality.ticks,
        yLabel: "Selected video quality (kbps)",
      },
      quality.series,
    ),
    renderChart(
      requireElement("chart-downloads"),
      {
        durationMs: t.durationMs,
        yMax: downloads.yMax,
        yLabel: "Download-time predictions vs observed (ms)",
        height: 210,
      },
      downloads.lines,
      downloads.markers,
    ),
  ];
}

function phaseText(arm: ReplayArmTrace, state: ArmReplayState): string {
  switch (state.phase) {
    case "loading":
      return "Loading";
    case "startup":
      return "Starting up";
    case "stalled":
      return "Stalled (rebuffering)";
    case "failed":
      return "Playback failed" + (arm.errorMessage ? ": " + arm.errorMessage : "");
    case "ended":
      return "Run ended";
    default:
      return "Playing";
  }
}

function syncVideo(pane: Pane, state: ArmReplayState): void {
  const video = pane.video;
  if (video.readyState < 1) {
    return;
  }
  const moving = playing && state.phase === "playing";
  const target = state.mediaTimeS;
  if (moving) {
    if (video.playbackRate !== speed) {
      video.playbackRate = speed;
    }
    if (video.paused) {
      video.currentTime = target;
      void video.play().catch(() => undefined);
    } else if (Math.abs(video.currentTime - target) > 0.3) {
      video.currentTime = target;
    }
  } else {
    if (!video.paused) {
      video.pause();
    }
    if (Math.abs(video.currentTime - target) > 0.04) {
      video.currentTime = target;
    }
  }
}

function renderPane(pane: Pane, arm: ReplayArmTrace): void {
  const state = armStateAt(arm, clockMs);
  pane.status.textContent =
    phaseText(arm, state) +
    " \u00b7 media " +
    state.mediaTimeS.toFixed(1) +
    " s" +
    (state.bufferS === null ? "" : " \u00b7 buffer " + state.bufferS.toFixed(1) + " s");
  pane.status.dataset["phase"] = state.phase;

  if (state.quality) {
    pane.badge.textContent =
      state.quality.height + "p \u00b7 " + state.quality.kbps + " kbps";
    pane.badge.hidden = false;
  } else {
    pane.badge.hidden = true;
  }

  if (state.phase === "failed") {
    pane.overlay.textContent =
      "Playback failed" + (arm.errorMessage ? ": " + arm.errorMessage : "");
    pane.overlay.className = "pane-overlay is-failed";
    pane.overlay.hidden = false;
  } else if (state.phase === "startup" || state.phase === "loading") {
    pane.overlay.textContent = "Starting up";
    pane.overlay.className = "pane-overlay is-startup";
    pane.overlay.hidden = false;
  } else if (state.phase === "stalled") {
    pane.overlay.textContent = "Stalled";
    pane.overlay.className = "pane-overlay is-stalled";
    pane.overlay.hidden = false;
  } else {
    pane.overlay.hidden = true;
  }
  pane.video.parentElement?.setAttribute("data-phase", state.phase);
  syncVideo(pane, state);
}

function render(): void {
  if (!trace) {
    return;
  }
  timeEl.textContent = formatSeconds(clockMs) + " / " + formatSeconds(trace.durationMs);
  scrub.value = String(Math.round(clockMs));
  scrub.setAttribute("aria-valuetext", formatSeconds(clockMs));
  for (const pane of panes) {
    renderPane(pane, trace.arms[pane.key]);
  }
  for (const chart of charts) {
    chart.setPlayhead(clockMs);
  }
  replayEl.dataset["clockMs"] = String(Math.round(clockMs));
  replayEl.dataset["playing"] = String(playing);
}

function tick(now: number): void {
  frameHandle = null;
  if (!playing || !trace) {
    return;
  }
  if (lastFrame !== null) {
    clockMs = clampClock(clockMs + (now - lastFrame) * speed, trace.durationMs);
  }
  lastFrame = now;
  if (clockMs >= trace.durationMs) {
    pause();
  }
  render();
  if (playing) {
    frameHandle = requestAnimationFrame(tick);
  }
}

function play(): void {
  if (!trace) {
    return;
  }
  if (clockMs >= trace.durationMs) {
    clockMs = 0;
  }
  playing = true;
  lastFrame = null;
  playButton.textContent = "Pause";
  if (frameHandle === null) {
    frameHandle = requestAnimationFrame(tick);
  }
  render();
}

function pause(): void {
  playing = false;
  lastFrame = null;
  if (frameHandle !== null) {
    cancelAnimationFrame(frameHandle);
    frameHandle = null;
  }
  playButton.textContent = "Play";
  for (const pane of panes) {
    pane.video.pause();
  }
  render();
}

function seek(tMs: number): void {
  if (!trace) {
    return;
  }
  clockMs = clampClock(tMs, trace.durationMs);
  lastFrame = null;
  render();
}

function loadPaneMedia(t: ReplayTrace): void {
  const clip = CATALOG_CLIPS[t.clip];
  for (const pane of panes) {
    if (!clip) {
      pane.video.removeAttribute("src");
      continue;
    }
    const url = joinMediaUrl(mediaBaseUrl, clip.progressivePath);
    if (pane.video.getAttribute("src") !== url) {
      pane.video.src = url;
      pane.video.load();
    }
  }
}

function showTrace(t: ReplayTrace, entry: ReplayScenarioEntry): void {
  trace = t;
  unrunEl.hidden = true;
  replayEl.hidden = false;
  select.value = entry.id;
  metaEl.textContent = describeMeta(t, entry);
  scrub.max = String(Math.round(t.durationMs));
  loadPaneMedia(t);
  renderCharts(t);
  renderSummary(t);
  pause();
  seek(0);
}

async function loadScenario(
  requestedId: string | null,
  updateUrl: boolean,
): Promise<void> {
  if (!index) {
    return;
  }
  const token = ++loadToken;
  clearError();
  const selection = selectScenario(index, requestedId);
  if (updateUrl) {
    const url = new URL(window.location.href);
    if (selection.kind === "recorded") {
      url.searchParams.set("scenario", selection.entry.id);
    } else if (selection.requestedId) {
      url.searchParams.set("scenario", selection.requestedId);
    }
    window.history.replaceState(null, "", url);
  }
  if (selection.kind === "unrun" || !selection.entry.file) {
    showUnrun(
      selection.entry,
      selection.kind === "unrun" ? selection.requestedId : null,
    );
    return;
  }
  try {
    const loaded = parseReplayTrace(
      await fetchJson(REPLAY_BASE + selection.entry.file),
    );
    if (token !== loadToken) {
      return;
    }
    showTrace(loaded, selection.entry);
  } catch (error) {
    if (token !== loadToken) {
      return;
    }
    pause();
    trace = null;
    replayEl.hidden = true;
    unrunEl.hidden = true;
    showError(
      "The recorded replay for this scenario could not be loaded. " +
        (error instanceof Error ? error.message : String(error)),
    );
  }
}

playButton.addEventListener("click", () => {
  if (playing) {
    pause();
  } else {
    play();
  }
});
restartButton.addEventListener("click", () => {
  pause();
  seek(0);
});
scrub.addEventListener("input", () => {
  seek(Number(scrub.value));
});
for (const button of speedButtons) {
  button.addEventListener("click", () => {
    speed = Number(button.dataset["speed"]) === 2 ? 2 : 1;
    for (const b of speedButtons) {
      const active = b === button;
      b.classList.toggle("is-active", active);
      b.setAttribute("aria-pressed", String(active));
    }
  });
}
select.addEventListener("change", () => {
  void loadScenario(select.value, true);
});
for (const pane of panes) {
  pane.video.addEventListener("loadedmetadata", () => render());
  pane.video.addEventListener("seeked", () => {
    if (!playing) {
      render();
    }
  });
}

async function init(): Promise<void> {
  try {
    index = parseReplayIndex(await fetchJson(REPLAY_BASE + "index.json"));
  } catch (error) {
    renderScenarioOptions([]);
    select.disabled = true;
    showError(
      "The replay index could not be loaded. " +
        (error instanceof Error ? error.message : String(error)),
    );
    return;
  }
  renderScenarioOptions(index.scenarios);
  const requested = new URLSearchParams(window.location.search).get("scenario");
  await loadScenario(requested, false);
}

void init();
