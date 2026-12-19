import { describe, expect, it } from "vitest";

import {
  DEFAULT_PILOT_CONFIG,
  DEFAULT_RELEASE_CONFIG,
  loadReleaseConfig,
  parseReleaseConfig,
  resolveEffectivePolicy,
} from "../src/release-config.js";

describe("parseReleaseConfig", () => {
  it("falls back to safe defaults on invalid input", () => {
    expect(parseReleaseConfig(null)).toEqual(DEFAULT_RELEASE_CONFIG);
    expect(parseReleaseConfig("bad")).toEqual(DEFAULT_RELEASE_CONFIG);
    expect(parseReleaseConfig({})).toEqual(DEFAULT_RELEASE_CONFIG);
  });

  it("never allows publicDefaultPolicy c or pilot enabled when mlEnabled is false or killSwitch is true", () => {
    expect(
      parseReleaseConfig({
        publicDefaultPolicy: "c",
        mlEnabled: false,
        killSwitch: false,
        pilot: { enabled: true, mlShare: 0.2 },
      }),
    ).toEqual({
      publicDefaultPolicy: "a",
      mlEnabled: false,
      killSwitch: false,
      pilot: { ...DEFAULT_PILOT_CONFIG, enabled: false, mlShare: 0.2 },
    });

    expect(
      parseReleaseConfig({
        publicDefaultPolicy: "c",
        mlEnabled: true,
        killSwitch: true,
        pilot: { enabled: true, mlShare: 0.1 },
      }),
    ).toEqual({
      publicDefaultPolicy: "a",
      mlEnabled: false,
      killSwitch: true,
      pilot: { ...DEFAULT_PILOT_CONFIG, enabled: false, mlShare: 0.1 },
    });
  });

  it("accepts valid enabled config", () => {
    expect(
      parseReleaseConfig({
        publicDefaultPolicy: "a",
        mlEnabled: true,
        killSwitch: false,
        pilot: { enabled: true, mlShare: 0.15 },
      }),
    ).toEqual({
      publicDefaultPolicy: "a",
      mlEnabled: true,
      killSwitch: false,
      pilot: { ...DEFAULT_PILOT_CONFIG, enabled: true, mlShare: 0.15 },
    });
  });
});

describe("loadReleaseConfig", () => {
  it("loads config JSON from the endpoint", async () => {
    const cfg = await loadReleaseConfig({
      fetchFn: async () =>
        new Response(
          JSON.stringify({
            publicDefaultPolicy: "a",
            mlEnabled: true,
            killSwitch: false,
          }),
          { status: 200 },
        ),
    });
    expect(cfg).toEqual({
      publicDefaultPolicy: "a",
      mlEnabled: true,
      killSwitch: false,
      pilot: { ...DEFAULT_PILOT_CONFIG },
    });
  });

  it("falls back to ML disabled when fetch fails or returns 404", async () => {
    const notFound = await loadReleaseConfig({
      fetchFn: async () => new Response("nope", { status: 404 }),
    });
    expect(notFound).toEqual(DEFAULT_RELEASE_CONFIG);

    const errored = await loadReleaseConfig({
      fetchFn: async () => {
        throw new Error("network down");
      },
    });
    expect(errored).toEqual(DEFAULT_RELEASE_CONFIG);
  });
});

describe("resolveEffectivePolicy", () => {
  it("keeps public playback on Policy A and blocks ?policy=c without lab override when mlEnabled is false", () => {
    expect(resolveEffectivePolicy("", DEFAULT_RELEASE_CONFIG)).toMatchObject({
      effectivePolicy: "a",
      mlActive: false,
      disabledReason: null,
    });
    expect(resolveEffectivePolicy("?policy=b", DEFAULT_RELEASE_CONFIG)).toMatchObject({
      effectivePolicy: "b",
      mlActive: false,
      disabledReason: null,
    });
    expect(resolveEffectivePolicy("?policy=c", DEFAULT_RELEASE_CONFIG)).toMatchObject({
      requestedPolicy: "c",
      effectivePolicy: "a",
      mlActive: false,
      disabledReason: "ml_disabled",
    });
  });

  it("allows ?policy=c&ml=1 for local lab/benchmark runs when killSwitch is false", () => {
    expect(
      resolveEffectivePolicy("?policy=c&ml=1", DEFAULT_RELEASE_CONFIG),
    ).toMatchObject({
      requestedPolicy: "c",
      effectivePolicy: "c",
      mlActive: true,
      disabledReason: null,
    });
  });

  it("hard-disables ML globally when killSwitch is true, even with ?ml=1", () => {
    const killed = {
      publicDefaultPolicy: "a" as const,
      mlEnabled: false,
      killSwitch: true,
      pilot: { ...DEFAULT_PILOT_CONFIG },
    };
    expect(resolveEffectivePolicy("?policy=c&ml=1", killed)).toMatchObject({
      requestedPolicy: "c",
      effectivePolicy: "a",
      mlActive: false,
      disabledReason: "kill_switch",
    });
  });

  it("allows ?policy=c without ?ml=1 when mlEnabled is true, and respects ?ml=0", () => {
    const enabled = {
      publicDefaultPolicy: "a" as const,
      mlEnabled: true,
      killSwitch: false,
      pilot: { ...DEFAULT_PILOT_CONFIG },
    };
    expect(resolveEffectivePolicy("?policy=c", enabled)).toMatchObject({
      effectivePolicy: "c",
      mlActive: true,
      disabledReason: null,
    });
    expect(resolveEffectivePolicy("?policy=c&ml=0", enabled)).toMatchObject({
      effectivePolicy: "a",
      mlActive: false,
      disabledReason: "query_disabled",
    });
  });
});
