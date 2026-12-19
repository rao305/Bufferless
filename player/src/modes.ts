export type PlaybackMode = "auto" | "standard";

export const MODE_LABELS: Record<PlaybackMode, string> = {
  auto: "Auto quality",
  standard: "Standard playback",
};

export function isPlaybackMode(value: unknown): value is PlaybackMode {
  return value === "auto" || value === "standard";
}

export function modeLabel(mode: PlaybackMode): string {
  return MODE_LABELS[mode];
}

export interface ModeDecision {
  mode: PlaybackMode;
  forcedStandard: boolean;
}

/**
 * Browsers without adaptive playback always get the progressive MP4,
 * labeled as standard playback, whatever the viewer asked for.
 */
export function decideMode(
  requested: PlaybackMode,
  adaptiveSupported: boolean,
): ModeDecision {
  if (!adaptiveSupported) {
    return { mode: "standard", forcedStandard: true };
  }
  return { mode: requested, forcedStandard: false };
}

export function sourceForMode(mode: PlaybackMode): "dash" | "progressive" {
  return mode === "auto" ? "dash" : "progressive";
}
