import { MediaPlayer } from "dashjs";

import "./styles.css";
import {
  isShadowModeRequested,
  SHADOW_DISCLAIMER,
  ShadowEvaluator,
  type ShadowPredictionRecord,
  type ShadowSummary,
} from "./abr/shadow.js";
import {
  BROWSER_SUPPORT_MATRIX,
  canLabelMlSupported,
  detectPlaybackCapability,
} from "./browser/support.js";
import {
  joinMediaUrl,
  pageTitleForClip,
  resolveMediaBaseUrl,
  selectClip,
} from "./catalog.js";
import { formatClock } from "./format.js";
import { isPlaybackMode } from "./modes.js";
import { PlaybackInstrumentation } from "./instrumentation/instrumentation.js";
import { schedulePageInference } from "./inference/page.js";
import type { InferenceClient } from "./inference/client.js";
import { DecisionInspectorStore, renderInspector } from "./inspector.js";
import {
  getOrCreatePilotId,
  PilotErrorGuardrail,
  resolvePilotAssignment,
  type PilotAssignment,
} from "./pilot/pilot.js";
import { PlaybackController, type PlaybackSnapshot } from "./playback.js";
import { PolicyAdapter, type PolicyDashPlayer } from "./policy/dash-adapter.js";
import { LearnedDownloadTimeEstimator } from "./policy/learned-estimator.js";
import { loadReleaseConfig, resolveEffectivePolicy } from "./release-config.js";

function requireElement<T extends HTMLElement>(id: string): T {
  const element = document.getElementById(id);
  if (!element) {
    throw new Error("Missing element #" + id);
  }
  return element as T;
}

const playerEl = requireElement<HTMLElement>("player");
const video = requireElement<HTMLVideoElement>("video");
const playToggle = requireElement<HTMLButtonElement>("play-toggle");
const seek = requireElement<HTMLInputElement>("seek");
const timeCurrent = requireElement<HTMLElement>("time-current");
const timeDuration = requireElement<HTMLElement>("time-duration");
const muteToggle = requireElement<HTMLButtonElement>("mute-toggle");
const volume = requireElement<HTMLInputElement>("volume");
const fullscreenToggle = requireElement<HTMLButtonElement>("fullscreen-toggle");
const modeSelect = requireElement<HTMLSelectElement>("mode");
const modeLabelEl = requireElement<HTMLElement>("mode-label");
const qualityEl = requireElement<HTMLElement>("quality");
const bufferedEl = requireElement<HTMLElement>("buffered");
const notice = requireElement<HTMLElement>("notice");
const errorEl = requireElement<HTMLElement>("error");
const inspectorToggle = requireElement<HTMLButtonElement>("inspector-toggle");
const inspectorPanel = requireElement<HTMLElement>("inspector-panel");
const shadowToggle = requireElement<HTMLButtonElement>("shadow-toggle");
const shadowPanel = requireElement<HTMLElement>("shadow-panel");
const supportToggle = requireElement<HTMLButtonElement>("support-toggle");
const supportPanel = requireElement<HTMLElement>("support-panel");

const clip = selectClip(window.location.search);
requireElement<HTMLElement>("clip-title").textContent = clip.title;
document.title = pageTitleForClip(clip);
const mediaBaseUrl = resolveMediaBaseUrl(import.meta.env.VITE_MEDIA_BASE_URL);
const capability = detectPlaybackCapability();
const adaptiveSupported = capability.adaptiveSupported;
const segmentsUrl = joinMediaUrl(mediaBaseUrl, clip.id + "/segments.json");

export interface BufferlessShadowApi {
  isEnabled(): boolean;
  getSummary(): ShadowSummary;
  getRecords(): readonly ShadowPredictionRecord[];
  flush(): Promise<ShadowSummary>;
}

declare global {
  interface Window {
    __bufferlessInference?: InferenceClient;
    __bufferlessShadow?: BufferlessShadowApi;
    __bufferlessPilot?: PilotAssignment;
  }
}

let controller: PlaybackController | null = null;
let instrumentation: PlaybackInstrumentation | null = null;
let inspectorStore: DecisionInspectorStore | null = null;
let shadowEvaluator: ShadowEvaluator | null = null;
let shadowInferenceStarted = false;
let releaseKillSwitch = false;

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function renderSupportMatrix(): void {
  const rows = BROWSER_SUPPORT_MATRIX.map((entry) => {
    const mlLabel = canLabelMlSupported(entry) ? "ML-supported" : "Not ML-supported";
    return (
      "<tr>" +
      "<td><strong>" +
      escapeHtml(entry.name) +
      "</strong></td>" +
      "<td>" +
      escapeHtml(entry.adaptiveStatus) +
      " &mdash; " +
      escapeHtml(entry.adaptiveNote) +
      "</td>" +
      "<td>" +
      escapeHtml(mlLabel) +
      " &mdash; " +
      escapeHtml(entry.mlNote) +
      "</td>" +
      "</tr>"
    );
  }).join("");

  supportPanel.innerHTML =
    '<p class="inspector-status">Detected capability: <strong>' +
    escapeHtml(capability.modeLabel) +
    "</strong> (" +
    escapeHtml(capability.reason) +
    ").</p>" +
    '<table class="inspector-table" data-testid="support-matrix-table">' +
    "<thead><tr><th>Browser / platform</th><th>Adaptive playback</th><th>ML support</th></tr></thead>" +
    "<tbody>" +
    rows +
    "</tbody></table>" +
    '<p class="inspector-footnote">No browser is labeled ML-supported without a recorded real-device check.</p>';
}

function formatMs(value: number | null): string {
  if (value === null || !Number.isFinite(value)) {
    return "&mdash;";
  }
  return value.toFixed(1) + " ms";
}

function formatPercent(value: number | null): string {
  if (value === null || !Number.isFinite(value)) {
    return "&mdash;";
  }
  return (value * 100).toFixed(1) + "%";
}

function renderShadowPanel(): void {
  if (!shadowEvaluator || shadowPanel.hidden) {
    return;
  }
  const summary = shadowEvaluator.getSummary();
  shadowPanel.innerHTML =
    '<p class="inspector-status" data-testid="shadow-disclaimer">' +
    escapeHtml(SHADOW_DISCLAIMER) +
    "</p>" +
    '<div class="inspector-meta">' +
    "<div><span>Mode</span><strong>Stock dash.js in charge (shadow only)</strong></div>" +
    "<div><span>Model</span><strong>" +
    escapeHtml(summary.modelVersion ?? "loading...") +
    "</strong></div>" +
    '<div><span>Matched stock chunks</span><strong data-testid="shadow-matched">' +
    String(summary.matchedChunks) +
    "</strong></div>" +
    "<div><span>p50 MAE / MedAE</span><strong>" +
    formatMs(summary.p50MaeMs) +
    " / " +
    formatMs(summary.p50MedAeMs) +
    "</strong></div>" +
    "<div><span>p90 coverage</span><strong>" +
    formatPercent(summary.p90Coverage) +
    "</strong></div>" +
    "<div><span>Inference overhead (p50 / p95 / max)</span><strong>" +
    formatMs(summary.inferenceMs.p50) +
    " / " +
    formatMs(summary.inferenceMs.p95) +
    " / " +
    formatMs(summary.inferenceMs.max) +
    "</strong></div>" +
    "</div>";
}

function startShadowInferenceIfNeeded(): void {
  if (shadowInferenceStarted || releaseKillSwitch || !shadowEvaluator) {
    return;
  }
  shadowInferenceStarted = true;
  if (window.__bufferlessInference) {
    shadowEvaluator.setClient(window.__bufferlessInference);
    renderShadowPanel();
    return;
  }
  schedulePageInference((client) => {
    window.__bufferlessInference = client;
    shadowEvaluator?.setClient(client);
    renderShadowPanel();
  });
}

function enableShadowMode(): void {
  if (releaseKillSwitch || !adaptiveSupported) {
    return;
  }
  if (!shadowEvaluator) {
    shadowEvaluator = new ShadowEvaluator({
      onUpdate: () => renderShadowPanel(),
    });
    window.__bufferlessShadow = {
      isEnabled: () => shadowEvaluator?.isEnabled() ?? false,
      getSummary: () => shadowEvaluator!.getSummary(),
      getRecords: () => shadowEvaluator!.getRecords(),
      flush: () => shadowEvaluator!.flush(),
    };
  } else {
    shadowEvaluator.setEnabled(true);
  }
  playerEl.dataset.shadow = "true";
  shadowToggle.setAttribute("aria-pressed", "true");
  shadowPanel.hidden = false;
  startShadowInferenceIfNeeded();
  renderShadowPanel();
}

function disableShadowMode(): void {
  shadowEvaluator?.setEnabled(false);
  playerEl.dataset.shadow = "false";
  shadowToggle.setAttribute("aria-pressed", "false");
  shadowPanel.hidden = true;
}

function refreshInspector(): void {
  if (!inspectorStore || inspectorPanel.hidden) {
    return;
  }
  renderInspector(inspectorPanel, inspectorStore.getSnapshot());
}

function renderSnapshot(snapshot: PlaybackSnapshot): void {
  modeLabelEl.textContent = snapshot.modeLabel;
  modeSelect.value = snapshot.mode;
  qualityEl.textContent = snapshot.quality;
  bufferedEl.textContent = snapshot.bufferedLabel;
  playerEl.dataset.mode = snapshot.mode;
  playerEl.dataset.source = snapshot.source;
  inspectorStore?.setPlaybackState(snapshot.mode, snapshot.source);
  refreshInspector();
}

function showError(message: string): void {
  errorEl.textContent = message;
  errorEl.hidden = false;
}

if (!adaptiveSupported) {
  modeSelect.disabled = true;
  shadowToggle.disabled = true;
  notice.textContent =
    capability.notice ??
    "This browser cannot play adaptive streams, so the video uses standard playback.";
  notice.hidden = false;
}

const ready = (async () => {
  const releaseConfig = await loadReleaseConfig();
  releaseKillSwitch = releaseConfig.killSwitch;
  const resolved = resolveEffectivePolicy(window.location.search, releaseConfig);

  let storage: Storage | null = null;
  try {
    storage = window.localStorage;
  } catch {
    // Storage unavailable in restricted contexts.
  }
  const pilotId = getOrCreatePilotId(storage);
  const pilotGuardrail = new PilotErrorGuardrail(
    releaseConfig.pilot.errorGuardrailMaxRate,
  );
  pilotGuardrail.recordAttempt();
  const pilotAssignment = resolvePilotAssignment({
    pilotId,
    config: releaseConfig,
    gates: { benchmarkPassed: false, shadowPassed: false },
    userStandardOverride: !adaptiveSupported,
    guardrailTripped: pilotGuardrail.isTripped(),
  });
  window.__bufferlessPilot = pilotAssignment;

  inspectorStore = new DecisionInspectorStore({
    policy: resolved.effectivePolicy,
    mlActive: resolved.mlActive,
    disabledReason: resolved.disabledReason,
  });

  let segmentsJsonPromise: Promise<unknown> | null = null;
  const fetchSegmentsIndex = (url: string): Promise<unknown> => {
    if (!segmentsJsonPromise) {
      segmentsJsonPromise = fetch(url).then((response) => {
        if (!response.ok) {
          throw new Error("segments.json request failed: " + response.status);
        }
        return response.json() as Promise<unknown>;
      });
    }
    return segmentsJsonPromise;
  };

  instrumentation = new PlaybackInstrumentation({
    video,
    segmentIndexUrl: segmentsUrl,
    fetchIndex: fetchSegmentsIndex,
    onQualityDecision: (decision) => {
      inspectorStore?.recordDecision(decision);
      refreshInspector();
    },
    onDownloadRecord: (record) => {
      inspectorStore?.recordDownload(record);
      shadowEvaluator?.observeDownload(record);
      refreshInspector();
    },
  });

  const learnedEstimator =
    resolved.effectivePolicy === "c" && resolved.mlActive
      ? new LearnedDownloadTimeEstimator()
      : undefined;

  const policyAdapter = new PolicyAdapter({
    policy: resolved.effectivePolicy,
    video,
    log: instrumentation,
    segmentIndexUrl: segmentsUrl,
    fetchIndex: fetchSegmentsIndex,
    ...(learnedEstimator ? { estimator: learnedEstimator } : {}),
  });

  playerEl.dataset.policy = resolved.effectivePolicy;
  playerEl.dataset.mlActive = resolved.mlActive ? "true" : "false";
  playerEl.dataset.shadow = "false";

  controller = new PlaybackController({
    video,
    clip,
    mediaBaseUrl,
    adaptiveSupported,
    ...(adaptiveSupported ? {} : { fallbackModeLabel: capability.modeLabel }),
    // The adapter configures the policy before PlaybackController calls initialize.
    createDashPlayer: () => {
      const player = MediaPlayer().create() as unknown as PolicyDashPlayer;
      policyAdapter.configure(player);
      return player as unknown as ReturnType<ReturnType<typeof MediaPlayer>["create"]>;
    },
    onChange: renderSnapshot,
    onError: (msg) => {
      pilotGuardrail.recordPlaybackError();
      showError(msg);
    },
    onDashPlayerCreated: (player) => instrumentation?.attachDashPlayer(player),
    onSourceChanging: () => instrumentation?.onSourceChanging(),
    onSourceLoaded: (source) => instrumentation?.onSourceLoaded(source),
  });

  controller.start("auto");
  refreshInspector();

  // Only load the inference worker and weights when Policy C is active and ML
  // is enabled. Default Policy A and Policy B visits never fetch weights.json.
  if (resolved.effectivePolicy === "c" && resolved.mlActive && learnedEstimator) {
    schedulePageInference((client) => {
      window.__bufferlessInference = client;
      learnedEstimator.setClient(client);
      void client.whenLoaded().then((status) => {
        if (status === "ready") {
          policyAdapter.prewarm();
        }
      });
    });
  } else if (
    adaptiveSupported &&
    resolved.effectivePolicy === "a" &&
    isShadowModeRequested(window.location.search, releaseConfig.killSwitch)
  ) {
    enableShadowMode();
  }
})();

function updatePlayState(): void {
  const playing = !video.paused && !video.ended;
  playerEl.classList.toggle("is-playing", playing);
  playToggle.setAttribute("aria-label", playing ? "Pause" : "Play");
}

function updateMuteState(): void {
  const muted = video.muted || video.volume === 0;
  playerEl.classList.toggle("is-muted", muted);
  muteToggle.setAttribute("aria-label", muted ? "Unmute" : "Mute");
  volume.value = String(video.muted ? 0 : video.volume);
}

function updateTimeline(): void {
  const duration = Number.isFinite(video.duration) ? video.duration : 0;
  seek.max = String(duration);
  if (!seek.matches(":active")) {
    seek.value = String(video.currentTime);
  }
  timeCurrent.textContent = formatClock(video.currentTime);
  timeDuration.textContent = formatClock(duration);
  if (controller) {
    bufferedEl.textContent = controller.snapshot().bufferedLabel;
    qualityEl.textContent = controller.snapshot().quality;
  }
}

async function togglePlay(): Promise<void> {
  await ready;
  if (video.paused || video.ended) {
    try {
      await video.play();
    } catch {
      showError("Playback could not start. Click play to try again.");
    }
  } else {
    video.pause();
  }
}

playToggle.addEventListener("click", () => {
  void togglePlay();
});

video.addEventListener("click", () => {
  void togglePlay();
});

seek.addEventListener("input", () => {
  const target = Number.parseFloat(seek.value);
  if (Number.isFinite(target)) {
    video.currentTime = target;
  }
});

muteToggle.addEventListener("click", () => {
  video.muted = !video.muted;
  updateMuteState();
});

volume.addEventListener("input", () => {
  const level = Number.parseFloat(volume.value);
  if (!Number.isFinite(level)) {
    return;
  }
  video.volume = Math.min(1, Math.max(0, level));
  video.muted = video.volume === 0;
  updateMuteState();
});

fullscreenToggle.addEventListener("click", () => {
  if (document.fullscreenElement) {
    void document.exitFullscreen().catch(() => undefined);
  } else if (playerEl.requestFullscreen) {
    void playerEl.requestFullscreen().catch(() => undefined);
  } else {
    const iosVideo = video as HTMLVideoElement & {
      webkitEnterFullscreen?: () => void;
    };
    iosVideo.webkitEnterFullscreen?.();
  }
});

inspectorToggle.addEventListener("click", () => {
  const opening = inspectorPanel.hidden;
  inspectorPanel.hidden = !opening;
  inspectorToggle.setAttribute("aria-expanded", opening ? "true" : "false");
  if (opening) {
    refreshInspector();
  }
});

shadowToggle.addEventListener("click", () => {
  if (shadowEvaluator?.isEnabled()) {
    disableShadowMode();
  } else {
    enableShadowMode();
  }
});

supportToggle.addEventListener("click", () => {
  const opening = supportPanel.hidden;
  supportPanel.hidden = !opening;
  supportToggle.setAttribute("aria-expanded", opening ? "true" : "false");
  if (opening) {
    renderSupportMatrix();
  } else {
    supportPanel.innerHTML = "";
  }
});

const downloadLog = document.getElementById("download-log");
downloadLog?.addEventListener("click", () => {
  if (!instrumentation) {
    return;
  }
  try {
    const blob = new Blob([instrumentation.recorder.toJSONL()], {
      type: "application/x-ndjson",
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "bufferless-log-" + instrumentation.runId + ".jsonl";
    link.click();
    URL.revokeObjectURL(url);
  } catch {
    // Saving the log is optional and must not affect playback.
  }
});

modeSelect.addEventListener("change", () => {
  const requested = modeSelect.value;
  if (isPlaybackMode(requested) && controller) {
    errorEl.hidden = true;
    controller.setMode(requested);
  }
});

for (const eventName of ["play", "pause", "ended"]) {
  video.addEventListener(eventName, updatePlayState);
}
for (const eventName of ["volumechange"]) {
  video.addEventListener(eventName, updateMuteState);
}
for (const eventName of [
  "timeupdate",
  "durationchange",
  "loadedmetadata",
  "progress",
  "seeked",
]) {
  video.addEventListener(eventName, updateTimeline);
}

window.setInterval(updateTimeline, 500);

updatePlayState();
updateMuteState();
updateTimeline();
