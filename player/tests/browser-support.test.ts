import { describe, expect, it } from "vitest";

import {
  BROWSER_SUPPORT_MATRIX,
  canLabelMlSupported,
  detectCoarseBrowserFamily,
  detectPlaybackCapability,
  isIosManagedMediaSourceEligible,
  parseIosVersion,
  PROGRESSIVE_FALLBACK_LABEL,
} from "../src/browser/support.js";

function fakeCtor(): unknown {
  return function FakeMediaSource() {};
}

const DESKTOP_CHROME_UA =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const ANDROID_CHROME_UA =
  "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36";
const IPHONE_IOS_17_0_UA =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1";
const IPHONE_IOS_17_1_UA =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 17_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.1 Mobile/15E148 Safari/604.1";

describe("browser support matrix honesty rules", () => {
  it("never labels any browser ML-supported without a recorded real-device check", () => {
    for (const entry of BROWSER_SUPPORT_MATRIX) {
      expect(canLabelMlSupported(entry)).toBe(false);
    }
    const android = BROWSER_SUPPORT_MATRIX.find((e) => e.id === "android-chrome");
    const iphone = BROWSER_SUPPORT_MATRIX.find((e) => e.id === "iphone-safari");
    expect(android?.adaptiveStatus).toBe("unverified");
    expect(android?.realDeviceCheckRecorded).toBe(false);
    expect(iphone?.adaptiveStatus).toBe("verified");
    expect(iphone?.realDeviceCheckRecorded).toBe(true);
    expect(iphone?.mlSupported).toBe(false);
  });

  it("blocks ML-supported label when realDeviceCheckRecorded is false even if mlSupported were set", () => {
    expect(
      canLabelMlSupported({
        id: "android-chrome",
        name: "Android Chrome",
        adaptiveStatus: "unverified",
        adaptiveNote: "",
        realDeviceCheckRecorded: false,
        mlSupported: true,
        mlNote: "",
      }),
    ).toBe(false);
  });
});

describe("iOS version guard and capability detection", () => {
  it("parses iOS versions and enforces iOS 17.1+ for ManagedMediaSource", () => {
    expect(parseIosVersion(DESKTOP_CHROME_UA)).toBeNull();
    expect(parseIosVersion(IPHONE_IOS_17_0_UA)).toEqual({ major: 17, minor: 0 });
    expect(parseIosVersion(IPHONE_IOS_17_1_UA)).toEqual({ major: 17, minor: 1 });
    expect(isIosManagedMediaSourceEligible(IPHONE_IOS_17_0_UA)).toBe(false);
    expect(isIosManagedMediaSourceEligible(IPHONE_IOS_17_1_UA)).toBe(true);
  });

  it("detects desktop Chromium MSE adaptive playback", () => {
    const cap = detectPlaybackCapability(
      { MediaSource: fakeCtor() },
      DESKTOP_CHROME_UA,
    );
    expect(cap.adaptiveSupported).toBe(true);
    expect(cap.source).toBe("dash");
    expect(cap.reason).toBe("mse");
    expect(cap.mlSupported).toBe(false);
  });

  it("forces progressive MP4 fallback on iOS below 17.1 even if WebKitMediaSource exists", () => {
    const cap = detectPlaybackCapability(
      { WebKitMediaSource: fakeCtor() },
      IPHONE_IOS_17_0_UA,
    );
    expect(cap.adaptiveSupported).toBe(false);
    expect(cap.source).toBe("progressive");
    expect(cap.reason).toBe("ios_below_17_1");
    expect(cap.modeLabel).toBe(PROGRESSIVE_FALLBACK_LABEL);
    expect(cap.notice).toContain("iOS 17.1+");
  });

  it("allows ManagedMediaSource on iOS 17.1+ when present, and falls back when absent", () => {
    const supported = detectPlaybackCapability(
      { ManagedMediaSource: fakeCtor() },
      IPHONE_IOS_17_1_UA,
    );
    expect(supported.adaptiveSupported).toBe(true);
    expect(supported.reason).toBe("managed_media_source");

    const unsupported = detectPlaybackCapability({}, IPHONE_IOS_17_1_UA);
    expect(unsupported.adaptiveSupported).toBe(false);
    expect(unsupported.modeLabel).toBe(PROGRESSIVE_FALLBACK_LABEL);
  });

  it("falls back to labeled progressive MP4 when no MSE exists", () => {
    const cap = detectPlaybackCapability({}, DESKTOP_CHROME_UA);
    expect(cap.adaptiveSupported).toBe(false);
    expect(cap.source).toBe("progressive");
    expect(cap.reason).toBe("no_mse");
    expect(cap.modeLabel).toBe(PROGRESSIVE_FALLBACK_LABEL);
  });

  it("classifies coarse browser families without exposing raw user agents", () => {
    expect(detectCoarseBrowserFamily(DESKTOP_CHROME_UA)).toBe("desktop-chromium");
    expect(detectCoarseBrowserFamily(ANDROID_CHROME_UA)).toBe("android-chrome");
    expect(detectCoarseBrowserFamily(IPHONE_IOS_17_1_UA)).toBe("iphone-safari");
    expect(detectCoarseBrowserFamily("Mozilla/5.0 Firefox/130.0")).toBe("other");
  });
});
