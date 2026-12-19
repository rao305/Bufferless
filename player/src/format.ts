export interface QualityInfo {
  height?: number | null | undefined;
  bandwidth?: number | null | undefined;
}

export const UNKNOWN_QUALITY = "\u2014";

export function formatBitrate(bitsPerSecond: number): string {
  const kbps = bitsPerSecond / 1000;
  if (kbps >= 1000) {
    return (kbps / 1000).toFixed(1) + " Mbps";
  }
  return Math.round(kbps) + " kbps";
}

export function formatQuality(quality: QualityInfo | null | undefined): string {
  if (!quality) {
    return UNKNOWN_QUALITY;
  }
  const parts: string[] = [];
  if (typeof quality.height === "number" && quality.height > 0) {
    parts.push(quality.height + "p");
  }
  if (typeof quality.bandwidth === "number" && quality.bandwidth > 0) {
    parts.push(formatBitrate(quality.bandwidth));
  }
  return parts.length > 0 ? parts.join(" \u00b7 ") : UNKNOWN_QUALITY;
}

export interface TimeRangesLike {
  length: number;
  start(index: number): number;
  end(index: number): number;
}

/**
 * Seconds of media buffered ahead of the current position, within the
 * buffered range that contains it. Returns 0 when the position is not buffered.
 */
export function bufferedAhead(ranges: TimeRangesLike, currentTime: number): number {
  for (let i = 0; i < ranges.length; i += 1) {
    const start = ranges.start(i);
    const end = ranges.end(i);
    if (currentTime >= start - 0.1 && currentTime <= end) {
      return Math.max(0, end - currentTime);
    }
  }
  return 0;
}

export function formatBufferedSeconds(seconds: number): string {
  const value = Number.isFinite(seconds) && seconds > 0 ? seconds : 0;
  return value.toFixed(1) + " s";
}

export function formatClock(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) {
    return "0:00";
  }
  const total = Math.floor(seconds);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  const mm = hours > 0 ? String(minutes).padStart(2, "0") : String(minutes);
  const ss = String(secs).padStart(2, "0");
  return hours > 0 ? hours + ":" + mm + ":" + ss : mm + ":" + ss;
}
