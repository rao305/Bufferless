import { describe, expect, it } from "vitest";

import { BIG_BUCK_BUNNY, SINTEL, selectClip } from "../src/catalog.js";
import {
  DISABLED_BUILTIN_RULES,
  PolicyAdapter,
  type PolicyConfigRecord,
  type PolicyDashPlayer,
  type PolicyLogSink,
} from "../src/policy/dash-adapter.js";
import { POLICY_LOWEST_VERSION, selectPolicy } from "../src/policy/policies.js";
import { parseReleaseConfig, resolveEffectivePolicy } from "../src/release-config.js";
import { FakeVideo } from "./helpers/fake-video.js";

class FakeLowestPlayer implements PolicyDashPlayer {
  customRules: Array<{
    type: string;
    name: string;
    factory: () => {
      create: () => {
        getClassName: () => string;
        getSwitchRequest: (ctx: unknown) => {
          representation: { id: string } | null;
          reason: unknown;
          priority: number | null;
          rule: unknown;
        };
      };
    };
  }> = [];
  settings = {
    streaming: {
      abr: {
        rules: {
          throughputRule: { active: true },
          bolaRule: { active: true },
          insufficientBufferRule: { active: true },
          switchHistoryRule: { active: true },
          droppedFramesRule: { active: false },
          abandonRequestsRule: { active: true, priority: 0.5, parameters: {} },
        },
      },
    },
  };

  addABRCustomRule(type: string, name: string, factory: unknown): void {
    this.customRules.push({
      type,
      name,
      factory: factory as FakeLowestPlayer["customRules"][number]["factory"],
    });
  }

  updateSettings(update: object): void {
    const rules = (
      update as {
        streaming?: { abr?: { rules?: Record<string, { active?: boolean }> } };
      }
    ).streaming?.abr?.rules;
    const target = this.settings.streaming.abr.rules as Record<
      string,
      { active: boolean }
    >;
    for (const [name, value] of Object.entries(rules ?? {})) {
      if (typeof value.active === "boolean" && target[name]) {
        target[name]!.active = value.active;
      }
    }
  }

  getSettings(): unknown {
    return this.settings;
  }

  on(): void {
    // No-op for lowest policy.
  }

  getRepresentationsByType(): Array<{ id: string; bandwidth: number; height: number }> {
    return [
      { id: "720p", bandwidth: 2_800_000, height: 720 },
      { id: "360p", bandwidth: 800_000, height: 360 },
      { id: "480p", bandwidth: 1_400_000, height: 480 },
    ];
  }
}

describe("lowest-quality sanity-check policy", () => {
  it("selects policy=lowest from the query string", () => {
    expect(selectPolicy("?policy=lowest")).toEqual({
      policy: "lowest",
      ignoredValue: null,
    });
    expect(selectPolicy("?policy=LOWEST")).toEqual({
      policy: "lowest",
      ignoredValue: null,
    });
  });

  it("never allows lowest as publicDefaultPolicy in release config", () => {
    const parsed = parseReleaseConfig({
      publicDefaultPolicy: "lowest",
      mlEnabled: false,
      killSwitch: false,
    });
    expect(parsed.publicDefaultPolicy).toBe("a");

    const resolved = resolveEffectivePolicy("?policy=lowest", parsed);
    expect(resolved.effectivePolicy).toBe("lowest");
    expect(resolved.mlActive).toBe(false);
  });

  it("disables the same built-in rules and always picks the lowest video tier", () => {
    const video = new FakeVideo();
    const recordedConfigs: Array<PolicyConfigRecord | null> = [];
    const sink: PolicyLogSink = {
      setDashPolicy: (_version, config) => {
        recordedConfigs.push(config);
      },
      setDownloadPredictionProvider: () => undefined,
      recordQualityDecision: () => undefined,
    };
    const adapter = new PolicyAdapter({
      policy: "lowest",
      video: video as unknown as HTMLVideoElement,
      log: sink,
    });
    const player = new FakeLowestPlayer();
    adapter.configure(player);

    expect(adapter.policyVersion).toBe(POLICY_LOWEST_VERSION);
    const recordedConfig = recordedConfigs[0];
    expect(recordedConfig?.policy).toBe("lowest");
    expect(recordedConfig?.disabledBuiltinRules).toEqual([...DISABLED_BUILTIN_RULES]);
    expect(player.customRules).toHaveLength(1);
    expect(player.customRules[0]!.name).toBe("BufferlessLowestQualityRule");

    const rule = player.customRules[0]!.factory().create();
    const videoReq = rule.getSwitchRequest({
      getMediaType: () => "video",
      getMediaInfo: () => null,
      getAbrController: () => null,
    });
    expect(videoReq.representation?.id).toBe("360p");

    const audioReq = rule.getSwitchRequest({
      getMediaType: () => "audio",
      getMediaInfo: () => null,
      getAbrController: () => null,
    });
    expect(audioReq.representation).toBeNull();
  });

  it("selects catalog clip by query string with big-buck-bunny default", () => {
    expect(selectClip("")).toBe(BIG_BUCK_BUNNY);
    expect(selectClip("?clip=big-buck-bunny")).toBe(BIG_BUCK_BUNNY);
    expect(selectClip("?clip=sintel")).toBe(SINTEL);
    expect(selectClip("?clip=unknown")).toBe(BIG_BUCK_BUNNY);
  });
});
