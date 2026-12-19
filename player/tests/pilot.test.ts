import { describe, expect, it } from "vitest";

import {
  assignPilotArm,
  getOrCreatePilotId,
  PILOT_EVENT_MAX_BYTES,
  PilotErrorGuardrail,
  resolvePilotAssignment,
  validatePilotEvent,
} from "../src/pilot/pilot.js";
import {
  DEFAULT_PILOT_CONFIG,
  DEFAULT_RELEASE_CONFIG,
  type ReleaseConfig,
} from "../src/release-config.js";

const ENABLED_CONFIG: ReleaseConfig = {
  publicDefaultPolicy: "a",
  mlEnabled: true,
  killSwitch: false,
  pilot: {
    ...DEFAULT_PILOT_CONFIG,
    enabled: true,
    mlShare: 0.1,
    minBenchmarkPassed: true,
    minShadowPassed: true,
    errorGuardrailMaxRate: 0.05,
  },
};

describe("pilot assignment and bucketing", () => {
  it("keeps the pilot disabled by default in DEFAULT_RELEASE_CONFIG", () => {
    const assignment = resolvePilotAssignment({
      pilotId: "pilot-test-0001",
      config: DEFAULT_RELEASE_CONFIG,
      gates: { benchmarkPassed: true, shadowPassed: true },
    });
    expect(assignment.arm).toBe("stock");
    expect(assignment.eligible).toBe(false);
    expect(assignment.reason).toBe("ml_disabled");
  });

  it("assigns deterministically and weights toward stock at 10% ML", () => {
    const first = assignPilotArm("anon-user-1234", 0.1);
    const second = assignPilotArm("anon-user-1234", 0.1);
    expect(first).toEqual(second);

    let mlCount = 0;
    const total = 2000;
    for (let i = 0; i < total; i += 1) {
      if (assignPilotArm("pilot-id-" + i, 0.1).arm === "ml") {
        mlCount += 1;
      }
    }
    const share = mlCount / total;
    expect(share).toBeGreaterThan(0.07);
    expect(share).toBeLessThan(0.13);
  });

  it("enforces killSwitch, standard override, gates, and error guardrail precedence", () => {
    // Pick an ID that hashes into the ML bucket at mlShare = 1.0
    const gates = { benchmarkPassed: true, shadowPassed: true };
    const fullShare: ReleaseConfig = {
      ...ENABLED_CONFIG,
      pilot: { ...ENABLED_CONFIG.pilot, mlShare: 1.0 },
    };

    expect(
      resolvePilotAssignment({ pilotId: "pilot-12345678", config: fullShare, gates }),
    ).toMatchObject({ arm: "ml", eligible: true, reason: "assigned_ml" });

    expect(
      resolvePilotAssignment({
        pilotId: "pilot-12345678",
        config: { ...fullShare, killSwitch: true },
        gates,
      }),
    ).toMatchObject({ arm: "stock", eligible: false, reason: "kill_switch" });

    expect(
      resolvePilotAssignment({
        pilotId: "pilot-12345678",
        config: fullShare,
        gates,
        userStandardOverride: true,
      }),
    ).toMatchObject({ arm: "stock", eligible: false, reason: "standard_override" });

    expect(
      resolvePilotAssignment({
        pilotId: "pilot-12345678",
        config: fullShare,
        gates: { benchmarkPassed: false, shadowPassed: true },
      }),
    ).toMatchObject({ arm: "stock", eligible: false, reason: "benchmark_gate_unmet" });

    expect(
      resolvePilotAssignment({
        pilotId: "pilot-12345678",
        config: fullShare,
        gates: { benchmarkPassed: true, shadowPassed: false },
      }),
    ).toMatchObject({ arm: "stock", eligible: false, reason: "shadow_gate_unmet" });

    expect(
      resolvePilotAssignment({
        pilotId: "pilot-12345678",
        config: fullShare,
        gates,
        guardrailTripped: true,
      }),
    ).toMatchObject({ arm: "stock", eligible: false, reason: "error_guardrail" });
  });

  it("persists an anonymous random pilot ID in storage", () => {
    const map = new Map<string, string>();
    const storage = {
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => {
        map.set(k, v);
      },
      removeItem: (k: string) => {
        map.delete(k);
      },
    };
    const id1 = getOrCreatePilotId(storage);
    const id2 = getOrCreatePilotId(storage);
    expect(id1).toBe(id2);
    expect(id1.length).toBeGreaterThanOrEqual(8);
  });
});

describe("PilotErrorGuardrail", () => {
  it("trips when startup failures or playback errors exceed maxErrorRate", () => {
    const guardrail = new PilotErrorGuardrail(0.05);
    for (let i = 0; i < 20; i += 1) {
      guardrail.recordAttempt();
    }
    guardrail.recordPlaybackError();
    // 1/20 = 0.05 (at threshold, not tripped yet)
    expect(guardrail.isTripped()).toBe(false);

    guardrail.recordStartupFailure();
    // 2/20 = 0.10 > 0.05 => tripped
    expect(guardrail.isTripped()).toBe(true);
    expect(guardrail.getStats().errorRate).toBeCloseTo(0.1, 5);
  });
});

describe("validatePilotEvent", () => {
  const validEvent = {
    schemaVersion: 1,
    pilotId: "550e8400-e29b-41d4-a716-446655440000",
    arm: "stock",
    clipId: "big-buck-bunny",
    browserFamily: "desktop-chromium",
    startupDelayMs: 420,
    rebufferCount: 0,
    rebufferDurationMs: 0,
    playedDurationMs: 60_000,
    qualitySwitchCount: 2,
    playbackErrors: 0,
  };

  it("accepts minimal privacy-safe technical telemetry events", () => {
    const res = validatePilotEvent(validEvent);
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.bytes).toBeLessThan(PILOT_EVENT_MAX_BYTES);
      expect(res.event.browserFamily).toBe("desktop-chromium");
    }
  });

  it("rejects PII fields such as name, email, raw IP, browsing history, URL, and userAgent", () => {
    for (const bad of [
      { ...validEvent, name: "Jane Doe" },
      { ...validEvent, email: "jane@example.com" },
      { ...validEvent, rawIp: "192.0.2.1" },
      { ...validEvent, browsingHistory: ["https://example.com"] },
      { ...validEvent, url: "https://bufferless.pages.dev/?clip=big-buck-bunny" },
      { ...validEvent, userAgent: "Mozilla/5.0 Chrome/131" },
    ]) {
      const res = validatePilotEvent(bad);
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.reason).toContain("forbidden PII field");
      }
    }
  });

  it("rejects payloads exceeding the size cap", () => {
    const res = validatePilotEvent(validEvent, 64);
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.reason).toContain("payload exceeds cap");
    }
  });
});
