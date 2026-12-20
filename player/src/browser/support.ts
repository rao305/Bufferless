/**
 * Browser and mobile playback capability detection and honest support matrix.
 *
 * Rules:
 * - Desktop Chromium is verified for stock adaptive DASH playback via MSE.
 * - Android Chrome and iPhone Safari are NOT labeled ML-supported until a real-device
 *   check is recorded.
 * - Adaptive playback on iOS requires iOS 17.1+ with ManagedMediaSource; lower iOS
 *   versions are never claimed to support adaptive playback.
 * - Browsers without supported adaptive playback fall back to progressive MP4,
 *   explicitly labeled "Standard playback (progressive MP4 fallback)".
 */

import type { MediaSupportScope } from "../capabilities.js";

export type AdaptiveSupportStatus = "verified" | "unverified" | "fallback";

export interface BrowserMatrixEntry {
  readonly id: "desktop-chromium" | "android-chrome" | "iphone-safari" | "fallback";
  readonly name: string;
  readonly adaptiveStatus: AdaptiveSupportStatus;
  readonly adaptiveNote: string;
  readonly realDeviceCheckRecorded: boolean;
  readonly mlSupported: boolean;
  readonly mlNote: string;
}

export const PROGRESSIVE_FALLBACK_LABEL =
  "Standard playback (progressive MP4 fallback)";

export const BROWSER_SUPPORT_MATRIX: readonly BrowserMatrixEntry[] = [
  {
    id: "desktop-chromium",
    name: "Desktop Chromium",
    adaptiveStatus: "verified",
    adaptiveNote: "Verified adaptive MPEG-DASH playback via MSE (stock playback).",
    realDeviceCheckRecorded: true,
    mlSupported: false,
    mlNote:
      "Not labeled ML-supported in public playback; Policy C remains gated behind benchmark and pilot approval.",
  },
  {
    id: "android-chrome",
    name: "Android Chrome",
    adaptiveStatus: "unverified",
    adaptiveNote: "Unverified on a real Android device.",
    realDeviceCheckRecorded: false,
    mlSupported: false,
    mlNote: "Unlabeled until a real-device verification check is recorded.",
  },
  {
    id: "iphone-safari",
    name: "iPhone Safari",
    adaptiveStatus: "verified",
    adaptiveNote:
      "Verified stock adaptive playback on iPhone 17 Pro (iOS 27.2.1, Safari) via ManagedMediaSource. Below iOS 17.1 falls back to progressive MP4.",
    realDeviceCheckRecorded: true,
    mlSupported: false,
    mlNote:
      "Not labeled ML-supported; Policy C remains gated behind benchmark and pilot approval.",
  },
  {
    id: "fallback",
    name: "Other browsers / no MSE",
    adaptiveStatus: "fallback",
    adaptiveNote:
      "Serves progressive.mp4 labeled as Standard playback (progressive MP4 fallback).",
    realDeviceCheckRecorded: false,
    mlSupported: false,
    mlNote: "Never labeled adaptive or ML-supported.",
  },
];

/**
 * Only returns true when both a real-device check has been recorded AND the
 * entry has passed ML verification. Never allows an unverified browser to be
 * labeled ML-supported.
 */
export function canLabelMlSupported(entry: BrowserMatrixEntry): boolean {
  return entry.realDeviceCheckRecorded && entry.mlSupported;
}

export interface IosVersion {
  major: number;
  minor: number;
}

/**
 * Extracts the iOS version from a mobile Safari / iOS user agent string.
 * Returns null for non-iOS user agents.
 */
export function parseIosVersion(userAgent: string): IosVersion | null {
  if (!/(iPhone|iPad|iPod)/i.test(userAgent)) {
    return null;
  }
  const match = /OS (\d+)[_.](\d+)/i.exec(userAgent);
  if (!match) {
    return null;
  }
  const major = Number.parseInt(match[1]!, 10);
  const minor = Number.parseInt(match[2]!, 10);
  if (!Number.isFinite(major) || !Number.isFinite(minor)) {
    return null;
  }
  return { major, minor };
}

/**
 * ManagedMediaSource on iPhone Safari requires iOS 17.1 or later.
 */
export function isIosManagedMediaSourceEligible(userAgent: string): boolean {
  const version = parseIosVersion(userAgent);
  if (!version) {
    return false;
  }
  return version.major > 17 || (version.major === 17 && version.minor >= 1);
}

export type CapabilityReason =
  "mse" | "managed_media_source" | "ios_below_17_1" | "no_mse";

export interface PlaybackCapability {
  adaptiveSupported: boolean;
  source: "dash" | "progressive";
  reason: CapabilityReason;
  modeLabel: string;
  notice: string | null;
  mlSupported: false;
}

function isConstructor(value: unknown): boolean {
  return typeof value === "function";
}

function defaultUserAgent(): string {
  return typeof navigator !== "undefined" && typeof navigator.userAgent === "string"
    ? navigator.userAgent
    : "";
}

/**
 * Detects whether the current browser supports adaptive MPEG-DASH playback or
 * must fall back to progressive MP4.
 */
export function detectPlaybackCapability(
  scope: MediaSupportScope = globalThis as MediaSupportScope,
  userAgent: string = defaultUserAgent(),
): PlaybackCapability {
  const iosVersion = parseIosVersion(userAgent);

  if (iosVersion !== null) {
    const eligible = isIosManagedMediaSourceEligible(userAgent);
    if (!eligible) {
      return {
        adaptiveSupported: false,
        source: "progressive",
        reason: "ios_below_17_1",
        modeLabel: PROGRESSIVE_FALLBACK_LABEL,
        notice:
          "Adaptive playback on iOS requires iOS 17.1+ with ManagedMediaSource, so this video uses " +
          PROGRESSIVE_FALLBACK_LABEL +
          ".",
        mlSupported: false,
      };
    }
    if (isConstructor(scope.ManagedMediaSource)) {
      return {
        adaptiveSupported: true,
        source: "dash",
        reason: "managed_media_source",
        modeLabel: "Auto quality",
        notice: null,
        mlSupported: false,
      };
    }
    return {
      adaptiveSupported: false,
      source: "progressive",
      reason: "no_mse",
      modeLabel: PROGRESSIVE_FALLBACK_LABEL,
      notice:
        "This browser does not expose ManagedMediaSource, so the video uses " +
        PROGRESSIVE_FALLBACK_LABEL +
        ".",
      mlSupported: false,
    };
  }

  if (isConstructor(scope.MediaSource)) {
    return {
      adaptiveSupported: true,
      source: "dash",
      reason: "mse",
      modeLabel: "Auto quality",
      notice: null,
      mlSupported: false,
    };
  }

  if (isConstructor(scope.ManagedMediaSource)) {
    return {
      adaptiveSupported: true,
      source: "dash",
      reason: "managed_media_source",
      modeLabel: "Auto quality",
      notice: null,
      mlSupported: false,
    };
  }

  if (isConstructor(scope.WebKitMediaSource)) {
    return {
      adaptiveSupported: true,
      source: "dash",
      reason: "mse",
      modeLabel: "Auto quality",
      notice: null,
      mlSupported: false,
    };
  }

  return {
    adaptiveSupported: false,
    source: "progressive",
    reason: "no_mse",
    modeLabel: PROGRESSIVE_FALLBACK_LABEL,
    notice:
      "This browser cannot play adaptive streams, so the video uses " +
      PROGRESSIVE_FALLBACK_LABEL +
      ".",
    mlSupported: false,
  };
}

export type CoarseBrowserFamily =
  "desktop-chromium" | "android-chrome" | "iphone-safari" | "other";

/**
 * Maps a user agent to a coarse browser/device family for non-identifying telemetry.
 */
export function detectCoarseBrowserFamily(
  userAgent: string = defaultUserAgent(),
): CoarseBrowserFamily {
  if (/(iPhone|iPad|iPod)/i.test(userAgent) && /Safari/i.test(userAgent)) {
    return "iphone-safari";
  }
  if (/Android/i.test(userAgent) && /Chrome/i.test(userAgent)) {
    return "android-chrome";
  }
  if (/Chrome|Chromium/i.test(userAgent) && !/Mobile|Android/i.test(userAgent)) {
    return "desktop-chromium";
  }
  return "other";
}
