import { MediaPlayer } from "dashjs";

import "./styles.css";
import { joinMediaUrl, resolveMediaBaseUrl, selectClip } from "./catalog.js";
import { supportsAdaptivePlayback } from "./capabilities.js";
import { formatClock } from "./format.js";
import { isPlaybackMode } from "./modes.js";
import { PlaybackInstrumentation } from "./instrumentation/instrumentation.js";
import { schedulePageInference } from "./inference/page.js";
import type { InferenceClient } from "./inference/client.js";
import { DecisionInspectorStore, renderInspector } from "./inspector.js";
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

const clip = selectClip(window.location.search);
const mediaBaseUrl = resolveMediaBaseUrl(import.meta.env.VITE_MEDIA_BASE_URL);
const adaptiveSupported = supportsAdaptivePlayback();
const segmentsUrl = joinMediaUrl(mediaBaseUrl, clip.id + "/segments.json");

declare global {
  interface Window {
    __bufferlessInference?: InferenceClient;
  }
}

let controller: PlaybackController | null = null;
let instrumentation: PlaybackInstrumentation | null = null;
let inspectorStore: DecisionInspectorStore | null = null;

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
  notice.textContent =
    "This browser cannot play adaptive streams, so the video uses standard playback.";
  notice.hidden = false;
}

const ready = (async () => {
  const releaseConfig = await loadReleaseConfig();
  const resolved = resolveEffectivePolicy(window.location.search, releaseConfig);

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

  controller = new PlaybackController({
    video,
    clip,
    mediaBaseUrl,
    adaptiveSupported,
    // The adapter configures the policy before PlaybackController calls initialize.
    createDashPlayer: () => {
      const player = MediaPlayer().create() as unknown as PolicyDashPlayer;
      policyAdapter.configure(player);
      return player as unknown as ReturnType<ReturnType<typeof MediaPlayer>["create"]>;
    },
    onChange: renderSnapshot,
    onError: showError,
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
      showError("Playback could not start.");
    }
  } else {
    video.pause();
  }
}

playToggle.addEventListener("click", () => void togglePlay());
video.addEventListener("click", () => void togglePlay());

seek.addEventListener("input", () => {
  timeCurrent.textContent = formatClock(Number(seek.value));
});
seek.addEventListener("change", () => {
  video.currentTime = Number(seek.value);
});

muteToggle.addEventListener("click", () => {
  video.muted = !video.muted;
  if (!video.muted && video.volume === 0) {
    video.volume = 1;
  }
  updateMuteState();
});

volume.addEventListener("input", () => {
  video.volume = Number(volume.value);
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
