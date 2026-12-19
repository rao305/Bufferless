import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { DownloadTracker } from "../src/instrumentation/download-tracker.js";
import {
  DISABLED_BUILTIN_RULES,
  PolicyAdapter,
  readAbrRules,
  type PolicyDashPlayer,
  type PolicyLogSink,
} from "../src/policy/dash-adapter.js";
import { selectPolicy } from "../src/policy/policies.js";
import { FakeVideo } from "./helpers/fake-video.js";

interface Call {
  name: string;
  args: unknown[];
}

interface FakeRuleSettings {
  streaming: { abr: { rules: Record<string, { active: boolean }> } };
}

const DEFAULT_SETTINGS = {
  streaming: {
    abr: {
      rules: {
        throughputRule: { active: true, priority: 0.5 },
        bolaRule: { active: true, priority: 0.5 },
        insufficientBufferRule: { active: true, priority: 0.5 },
        switchHistoryRule: { active: true, priority: 0.5 },
        droppedFramesRule: { active: false, priority: 0.5 },
        abandonRequestsRule: {
          active: true,
          priority: 0.5,
          parameters: {
            abandonDurationMultiplier: 1.8,
            minSegmentDownloadTimeThresholdInMs: 500,
            minThroughputSamplesThreshold: 6,
          },
        },
      },
    },
  },
};

class FakePolicyPlayer implements PolicyDashPlayer {
  calls: Call[] = [];
  settings = structuredClone(DEFAULT_SETTINGS) as unknown as FakeRuleSettings;
  listeners = new Map<string, Array<(event: unknown) => void>>();
  customRules: Array<{ type: string; name: string; factory: unknown }> = [];

  addABRCustomRule(type: string, name: string, factory: unknown): void {
    this.calls.push({ name: "addABRCustomRule", args: [type, name] });
    this.customRules.push({ type, name, factory });
  }

  updateSettings(update: object): void {
    this.calls.push({ name: "updateSettings", args: [update] });
    const rules = (
      update as {
        streaming?: { abr?: { rules?: Record<string, { active?: boolean }> } };
      }
    ).streaming?.abr?.rules;
    const target = this.settings.streaming.abr.rules;
    for (const [name, value] of Object.entries(rules ?? {})) {
      if (typeof value.active === "boolean" && target[name]) {
        target[name]!.active = value.active;
      }
    }
  }

  getSettings(): unknown {
    return this.settings;
  }

  on(type: string, listener: (event: unknown) => void): void {
    const list = this.listeners.get(type) ?? [];
    list.push(listener);
    this.listeners.set(type, list);
  }

  emit(type: string, event: unknown): void {
    for (const listener of this.listeners.get(type) ?? []) {
      listener(event);
    }
  }
}

function fakeLog() {
  const log = {
    policies: [] as Array<{ version: string; config: unknown }>,
    provider: null as Parameters<PolicyLogSink["setDownloadPredictionProvider"]>[0],
    decisions: [] as unknown[],
    setDashPolicy(version: string, config: unknown) {
      log.policies.push({ version, config });
    },
    setDownloadPredictionProvider(
      provider: Parameters<PolicyLogSink["setDownloadPredictionProvider"]>[0],
    ) {
      log.provider = provider;
    },
    recordQualityDecision(decision: unknown) {
      log.decisions.push(decision);
    },
  };
  return log;
}

function setup(policy: "a" | "b", now: () => number = () => 0) {
  const video = new FakeVideo();
  const log = fakeLog();
  return {
    log,
    video,
    adapter: new PolicyAdapter({
      policy,
      video: video.asVideo(),
      log,
      now,
    }),
  };
}

describe("policy selection", () => {
  it("defaults to policy A", () => {
    expect(selectPolicy("")).toEqual({ policy: "a", ignoredValue: null });
    expect(selectPolicy("?foo=1")).toEqual({ policy: "a", ignoredValue: null });
  });

  it("selects policy A or B from the query string", () => {
    expect(selectPolicy("?policy=a").policy).toBe("a");
    expect(selectPolicy("?policy=b").policy).toBe("b");
    expect(selectPolicy("?policy=B").policy).toBe("b");
  });

  it("accepts policy C", () => {
    expect(selectPolicy("?policy=c")).toEqual({ policy: "c", ignoredValue: null });
  });

  it("falls back to policy A for unknown values", () => {
    expect(selectPolicy("?policy=z")).toEqual({ policy: "a", ignoredValue: "z" });
  });
});

describe("dash.js rule configuration", () => {
  it("leaves policy A as stock dash.js with no custom rules or settings changes", () => {
    const { adapter, log } = setup("a");
    const player = new FakePolicyPlayer();
    adapter.configure(player);
    expect(player.calls).toEqual([]);
    expect(player.customRules).toEqual([]);
    expect(log.policies).toHaveLength(1);
    const config = log.policies[0]!.config as {
      policy: string;
      customQualityRule: string | null;
      disabledBuiltinRules: string[];
      abrRules: ReturnType<typeof readAbrRules>;
    };
    expect(log.policies[0]!.version).toBe("stock-dashjs-5.3.0");
    expect(config.policy).toBe("a");
    expect(config.customQualityRule).toBeNull();
    expect(config.disabledBuiltinRules).toEqual([]);
    expect(config.abrRules?.throughputRule).toBe(true);
    expect(config.abrRules?.bolaRule).toBe(true);
  });

  it("registers the custom rule, then disables the built-ins for policy B", () => {
    const { adapter } = setup("b");
    const player = new FakePolicyPlayer();
    adapter.configure(player);
    expect(player.calls.map((call) => call.name)).toEqual([
      "addABRCustomRule",
      "updateSettings",
    ]);
    expect(player.calls[0]!.args).toEqual([
      "qualitySwitchRules",
      "BufferlessQualityRule",
    ]);
    expect(player.calls[1]!.args[0]).toEqual({
      streaming: {
        buffer: {
          fastSwitchEnabled: false,
        },
        abandonLoadTimeout: 0,
        abr: {
          initialBitrate: { video: 1 },
          rules: {
            throughputRule: { active: false },
            bolaRule: { active: false },
            insufficientBufferRule: { active: false },
            switchHistoryRule: { active: false },
          },
        },
      },
    });
    expect([...DISABLED_BUILTIN_RULES]).toEqual([
      "throughputRule",
      "bolaRule",
      "insufficientBufferRule",
      "switchHistoryRule",
    ]);
  });

  it("keeps abandonRequestsRule identical between policy A and policy B and logs it", () => {
    const a = setup("a");
    const b = setup("b");
    a.adapter.configure(new FakePolicyPlayer());
    const playerB = new FakePolicyPlayer();
    b.adapter.configure(playerB);
    type Config = {
      policyVersion: string;
      abrRules: {
        abandonRequestsRule: unknown;
        throughputRule: boolean;
        bolaRule: boolean;
        insufficientBufferRule: boolean;
        switchHistoryRule: boolean;
      };
    };
    const configA = a.log.policies[0]!.config as Config;
    const configB = b.log.policies[0]!.config as Config;
    expect(configB.policyVersion).toBe("policy-b-throughput-v1");
    expect(configB.abrRules.abandonRequestsRule).toEqual(
      configA.abrRules.abandonRequestsRule,
    );
    expect(configB.abrRules.abandonRequestsRule).toEqual({
      active: true,
      priority: 0.5,
      parameters: {
        abandonDurationMultiplier: 1.8,
        minSegmentDownloadTimeThresholdInMs: 500,
        minThroughputSamplesThreshold: 6,
      },
    });
    expect(configB.abrRules.throughputRule).toBe(false);
    expect(configB.abrRules.bolaRule).toBe(false);
    expect(configB.abrRules.insufficientBufferRule).toBe(false);
    expect(configB.abrRules.switchHistoryRule).toBe(false);
    const updates = playerB.calls.filter((call) => call.name === "updateSettings");
    expect(JSON.stringify(updates)).not.toContain("abandonRequestsRule");
  });

  it("configures a player only once", () => {
    const { adapter } = setup("b");
    const player = new FakePolicyPlayer();
    adapter.configure(player);
    adapter.configure(player);
    expect(player.customRules).toHaveLength(1);
  });
});

describe("policy B rule and download history", () => {
  const reps = [
    { id: "360p", bandwidth: 783_032, fragmentDuration: 2 },
    { id: "480p", bandwidth: 1_371_643, fragmentDuration: 2 },
    { id: "720p", bandwidth: 2_728_229, fragmentDuration: 2 },
  ];

  function rulesContext(currentId: string, mediaType = "video") {
    return {
      getMediaType: () => mediaType,
      getMediaInfo: () => ({}),
      getRepresentation: () => reps.find((rep) => rep.id === currentId),
      getAbrController: () => ({
        getPossibleVoRepresentationsFilteredBySettings: () => reps,
      }),
      getCurrentRequest: () => null,
    };
  }

  function ruleFor(player: FakePolicyPlayer) {
    const factory = player.customRules[0]!.factory as () => {
      create(): {
        getSwitchRequest(context: unknown): {
          representation: { id: string } | null;
          reason: { decision: string } | null;
          priority: number;
        };
      };
    };
    return factory().create();
  }

  it("returns a dash.js 5.3 switch request with representation, reason, and priority", () => {
    const { adapter, log, video } = setup("b");
    video.bufferedRanges = [[0, 10]];
    const player = new FakePolicyPlayer();
    adapter.configure(player);
    const result = ruleFor(player).getSwitchRequest(rulesContext("360p"));
    expect(result.representation?.id).toBe("360p");
    expect(result.reason?.decision).toBe("conservative_start");
    expect(result.priority).toBe(0.5);
    expect(log.decisions).toHaveLength(1);
  });

  it("does not change audio quality", () => {
    const { adapter } = setup("b");
    const player = new FakePolicyPlayer();
    adapter.configure(player);
    const result = ruleFor(player).getSwitchRequest(rulesContext("360p", "audio"));
    expect(result.representation).toBeNull();
  });

  it("builds history from completed video downloads and predicts afterwards", () => {
    let clock = 0;
    const { adapter, log, video } = setup("b", () => clock);
    video.bufferedRanges = [[0, 20]];
    const player = new FakePolicyPlayer();
    adapter.configure(player);
    const rule = ruleFor(player);

    const download = (index: number, bytes: number, ms: number) => {
      const request = {
        url: "/media/big-buck-bunny/chunk-360p-0000" + index + ".m4s",
        mediaType: "video",
        type: "MediaSegment",
        representationId: "360p",
        index,
      };
      player.emit("fragmentLoadingStarted", { request });
      clock += ms;
      // dash.js may hand a different object to the completion event.
      player.emit("fragmentLoadingCompleted", {
        request: { ...request },
        response: { byteLength: bytes },
      });
    };
    download(1, 195_758, 400);
    download(2, 195_758, 400);
    expect(adapter.controller!.getHistory()).toHaveLength(2);

    const tracker = new DownloadTracker({ runId: "r", policyVersion: "x" });
    tracker.setPredictionProvider(log.provider);
    clock += 10;
    rule.getSwitchRequest(rulesContext("360p"));
    const request = {
      url: "/media/big-buck-bunny/chunk-360p-00003.m4s",
      mediaType: "video",
      representationId: "360p",
      index: 3,
    };
    tracker.onRequestStarted(request, clock);
    const record = tracker.onRequestCompleted(
      { request, response: { byteLength: 1000 } as ArrayBuffer },
      clock + 100,
    );
    expect(record?.predictedMs).toBeGreaterThan(0);

    const audioRequest = {
      url: "/media/big-buck-bunny/chunk-audio-00003.m4s",
      mediaType: "audio",
      representationId: "audio",
      index: 3,
    };
    tracker.onRequestStarted(audioRequest, clock);
    const audio = tracker.onRequestCompleted(
      { request: audioRequest, response: { byteLength: 1000 } as ArrayBuffer },
      clock + 100,
    );
    expect(audio?.predictedMs).toBeNull();
  });

  it("ignores failed and audio downloads for the throughput history", () => {
    const { adapter } = setup("b");
    const player = new FakePolicyPlayer();
    adapter.configure(player);
    const controller = adapter.controller!;
    const request = {
      url: "/media/big-buck-bunny/chunk-360p-00001.m4s",
      mediaType: "video",
      representationId: "360p",
      index: 1,
    };
    player.emit("fragmentLoadingStarted", { request });
    player.emit("fragmentLoadingCompleted", { request, response: null, error: "x" });
    const audio = {
      url: "/media/big-buck-bunny/chunk-audio-00001.m4s",
      mediaType: "audio",
      representationId: "audio",
      index: 1,
    };
    player.emit("fragmentLoadingStarted", { request: audio });
    player.emit("fragmentLoadingCompleted", {
      request: audio,
      response: { byteLength: 30_000 },
    });
    expect(controller.getHistory()).toHaveLength(0);
  });
});

describe("dash.js 5.3.0 custom rule integration", () => {
  const require = createRequire(import.meta.url);
  // The package does not export ./package.json, so resolve the entry point.
  const distDir = path.resolve(
    path.dirname(require.resolve("dashjs")),
    "..",
    "..",
    "..",
  );
  const packagePath = path.join(distDir, "package.json");

  it("is pinned to dash.js 5.3.0", () => {
    const pkg = JSON.parse(readFileSync(packagePath, "utf8")) as { version: string };
    expect(pkg.version).toBe("5.3.0");
  });

  it("instantiates custom rules as rule(context).create() and calls getSwitchRequest", () => {
    const source = readFileSync(
      path.join(distDir, "dist/modern/esm/dash.all.debug.js"),
      "utf8",
    );
    expect(source).toContain("qualitySwitchRules.push(rule.rule(context).create());");
    expect(source).toContain(
      "activeQualitySwitchRules.map(rule => rule.getSwitchRequest(rulesContext))",
    );
    // dash.js 5.3.0 has no getMaxIndex hook; rules return a SwitchRequest
    // whose chosen tier is in the representation field.
    expect(source).not.toContain("getMaxIndex(");
    expect(source).toContain("representation = rep === undefined ? NO_CHANGE : rep;");
  });
});

describe("deferred segment index loading", () => {
  it("waits until video playing before fetching segments.json", async () => {
    const listeners = new Map<string, Set<() => void>>();
    const video = {
      currentTime: 0,
      readyState: 0,
      paused: true,
      buffered: { length: 0, start: () => 0, end: () => 0 },
      addEventListener(type: string, fn: () => void) {
        if (!listeners.has(type)) listeners.set(type, new Set());
        listeners.get(type)!.add(fn);
      },
      removeEventListener(type: string, fn: () => void) {
        listeners.get(type)?.delete(fn);
      },
    } as unknown as HTMLVideoElement;

    const fetched: string[] = [];
    new PolicyAdapter({
      policy: "b",
      video,
      segmentIndexUrl: "/media/big-buck-bunny/segments.json",
      fetchIndex: async (url) => {
        fetched.push(url);
        return { representations: [] };
      },
    });

    expect(fetched).toEqual([]);
    for (const fn of [...(listeners.get("playing") ?? [])]) {
      fn();
    }
    expect(fetched).toEqual(["/media/big-buck-bunny/segments.json"]);
  });
});
