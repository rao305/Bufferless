import { describe, expect, it } from "vitest";

import { supportsAdaptivePlayback } from "../src/capabilities.js";
import { decideMode, isPlaybackMode, modeLabel, sourceForMode } from "../src/modes.js";

function fakeConstructor(): unknown {
  return function Fake() {};
}

describe("adaptive playback capability detection", () => {
  it("detects MediaSource", () => {
    expect(supportsAdaptivePlayback({ MediaSource: fakeConstructor() })).toBe(true);
  });

  it("detects ManagedMediaSource for iPhone Safari", () => {
    expect(supportsAdaptivePlayback({ ManagedMediaSource: fakeConstructor() })).toBe(
      true,
    );
  });

  it("detects WebKitMediaSource", () => {
    expect(supportsAdaptivePlayback({ WebKitMediaSource: fakeConstructor() })).toBe(
      true,
    );
  });

  it("reports unsupported when no media source API exists", () => {
    expect(supportsAdaptivePlayback({})).toBe(false);
  });

  it("reports unsupported when the APIs are present but undefined", () => {
    expect(
      supportsAdaptivePlayback({
        MediaSource: undefined,
        ManagedMediaSource: undefined,
      }),
    ).toBe(false);
  });
});

describe("playback mode selection", () => {
  it("labels the modes", () => {
    expect(modeLabel("auto")).toBe("Auto quality");
    expect(modeLabel("standard")).toBe("Standard playback");
  });

  it("keeps the requested mode when adaptive playback is supported", () => {
    expect(decideMode("auto", true)).toEqual({ mode: "auto", forcedStandard: false });
    expect(decideMode("standard", true)).toEqual({
      mode: "standard",
      forcedStandard: false,
    });
  });

  it("forces standard playback when adaptive playback is unsupported", () => {
    expect(decideMode("auto", false)).toEqual({
      mode: "standard",
      forcedStandard: true,
    });
    expect(decideMode("standard", false)).toEqual({
      mode: "standard",
      forcedStandard: true,
    });
  });

  it("maps modes to sources", () => {
    expect(sourceForMode("auto")).toBe("dash");
    expect(sourceForMode("standard")).toBe("progressive");
  });

  it("validates mode values from the selector", () => {
    expect(isPlaybackMode("auto")).toBe(true);
    expect(isPlaybackMode("standard")).toBe(true);
    expect(isPlaybackMode("ml")).toBe(false);
  });
});
