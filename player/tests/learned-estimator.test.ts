import { describe, expect, it, vi } from "vitest";

import { FakeVideo } from "./helpers/fake-video.js";
import { QualityController, type TierInfo } from "../src/policy/controller.js";
import {
  DISABLED_BUILTIN_RULES,
  PolicyAdapter,
  type PolicyConfigRecord,
  type PolicyDashPlayer,
  type PolicyLogSink,
} from "../src/policy/dash-adapter.js";
import type { DownloadSample } from "../src/policy/estimator.js";
import {
  LEARNED_ESTIMATOR_SOURCE,
  LearnedDownloadTimeEstimator,
  quantizeAgeMs,
  type InferenceClientLike,
} from "../src/policy/learned-estimator.js";
import { POLICIES, POLICY_C_VERSION } from "../src/policy/policies.js";
import type { InferenceStatus, PredictionOutcome } from "../src/inference/client.js";

const TIERS: TierInfo[] = [
  { representationId: "360p", bitrateBps: 800_000, height: 360, segmentDurationS: 2 },
  { representationId: "480p", bitrateBps: 1_500_000, height: 480, segmentDurationS: 2 },
  { representationId: "720p", bitrateBps: 2_800_000, height: 720, segmentDurationS: 2 },
];

const HISTORY: DownloadSample[] = [
  {
    representationId: "360p",
    segmentNumber: 1,
    bytes: 200_000,
    durationMs: 400,
    completedAtMs: 1000,
  },
  {
    representationId: "360p",
    segmentNumber: 2,
    bytes: 200_000,
    durationMs: 400,
    completedAtMs: 2000,
  },
];

function createFakeClient(
  options: {
    status?: InferenceStatus;
    modelVersion?: string | null;
    p50ForBytes?: (bytes: number) => number;
    p90ForBytes?: (bytes: number) => number;
    failReason?: "not_ready" | "stale_model" | "schema_mismatch" | "worker_error";
  } = {},
): {
  client: InferenceClientLike;
  cache: Map<string, { p50Ms: number; p90Ms: number }>;
  prewarmCalls: number;
  predictCalls: number;
} {
  const status = options.status ?? "ready";
  const modelVersion = options.modelVersion ?? "mlp-v1";
  const cache = new Map<string, { p50Ms: number; p90Ms: number }>();
  const p50ForBytes = options.p50ForBytes ?? ((b) => b / 1000);
  const p90ForBytes = options.p90ForBytes ?? ((b) => (b / 1000) * 1.4);

  const state = {
    cache,
    prewarmCalls: 0,
    predictCalls: 0,
    client: {
      getStatus: () => status,
      getModelVersion: () => (status === "ready" ? modelVersion : null),
      prewarm: (inputs: readonly unknown[]) => {
        state.prewarmCalls += 1;
        if (status !== "ready") {
          return;
        }
        for (const input of inputs) {
          const bytes = (input as { requested_bytes: number }).requested_bytes;
          cache.set(JSON.stringify(input), {
            p50Ms: p50ForBytes(bytes),
            p90Ms: p90ForBytes(bytes),
          });
        }
      },
      predictNow: (input: unknown): PredictionOutcome => {
        state.predictCalls += 1;
        if (options.failReason) {
          return {
            ok: false,
            reason: options.failReason,
            message: options.failReason,
            latencyMs: 0.1,
          };
        }
        if (status !== "ready") {
          return {
            ok: false,
            reason: "not_ready",
            message: "not ready",
            latencyMs: 0.1,
          };
        }
        const key = JSON.stringify(input);
        const hit = cache.get(key);
        if (!hit) {
          return {
            ok: false,
            reason: "not_ready",
            message: "cache miss",
            latencyMs: 0.1,
          };
        }
        return {
          ok: true,
          p50Ms: hit.p50Ms,
          p90Ms: hit.p90Ms,
          modelVersion: modelVersion ?? "",
          latencyMs: 0.05,
          cached: true,
        };
      },
    } satisfies InferenceClientLike,
  };
  return state;
}

describe("quantizeAgeMs", () => {
  it("quantizes ages into fixed buckets and handles null/bounds", () => {
    expect(quantizeAgeMs(null)).toBeNull();
    expect(quantizeAgeMs(-50)).toBe(0);
    expect(quantizeAgeMs(0)).toBe(0);
    expect(quantizeAgeMs(123)).toBe(0);
    expect(quantizeAgeMs(499)).toBe(0);
    expect(quantizeAgeMs(500)).toBe(500);
    expect(quantizeAgeMs(842)).toBe(500);
    expect(quantizeAgeMs(100_000, 500, 60_000)).toBe(60_000);
  });
});

describe("LearnedDownloadTimeEstimator", () => {
  it("uses conservative p90Ms for predictedMs and hits cache across age drift after prewarm", () => {
    const fake = createFakeClient({
      p50ForBytes: (b) => b / 500,
      p90ForBytes: (b) => b / 300,
    });
    const estimator = new LearnedDownloadTimeEstimator({ client: fake.client });

    estimator.prewarm({
      tiers: [
        { representationId: "360p", candidateBytes: 200_000 },
        { representationId: "480p", candidateBytes: 375_000 },
        { representationId: "720p", candidateBytes: 700_000 },
      ],
      recentDownloads: HISTORY,
      nowMs: 2000,
    });
    expect(fake.prewarmCalls).toBe(1);

    // 327 ms after download completion should still hit the 0 ms bucket!
    const est = estimator.estimate({
      representationId: "480p",
      candidateBytes: 375_000,
      candidateBitrateBps: 1_500_000,
      segmentDurationS: 2,
      recentDownloads: HISTORY,
      buffer: { playableBufferS: 5 },
      nowMs: 2327,
    });

    expect(est.source).toBe(LEARNED_ESTIMATOR_SOURCE);
    expect(est.modelVersion).toBe("mlp-v1");
    expect(est.fallbackReason).toBeNull();
    expect(est.p50Ms).toBeCloseTo(375_000 / 500, 6);
    expect(est.p90Ms).toBeCloseTo(375_000 / 300, 6);
    expect(est.predictedMs).toBe(est.p90Ms);
  });

  it("falls back non-blockingly to recent throughput when worker is not ready or crashed", () => {
    const crashed = createFakeClient({
      status: "failed",
      failReason: "worker_error",
    });
    const estimator = new LearnedDownloadTimeEstimator({ client: crashed.client });

    const est = estimator.estimate({
      representationId: "480p",
      candidateBytes: 375_000,
      candidateBitrateBps: 1_500_000,
      segmentDurationS: 2,
      recentDownloads: HISTORY,
      buffer: { playableBufferS: 5 },
      nowMs: 2200,
    });

    expect(est.modelVersion).toBeNull();
    expect(est.fallbackReason).toBe("worker_error");
    expect(est.p50Ms).toBeNull();
    expect(est.p90Ms).toBeNull();
    // 200_000 bytes / 400 ms = 500 bytes/ms -> 375_000 bytes takes 750 ms
    expect(est.predictedMs).toBeCloseTo(750, 6);
  });

  it("falls back cleanly when no client is attached", () => {
    const estimator = new LearnedDownloadTimeEstimator({ client: null });
    const est = estimator.estimate({
      representationId: "360p",
      candidateBytes: 200_000,
      candidateBitrateBps: 800_000,
      segmentDurationS: 2,
      recentDownloads: HISTORY,
      buffer: { playableBufferS: 5 },
      nowMs: 2100,
    });
    expect(est.modelVersion).toBeNull();
    expect(est.fallbackReason).toBe("not_ready");
    expect(est.predictedMs).toBeCloseTo(400, 6);
  });
});

describe("Policy C on the shared QualityController and PolicyAdapter", () => {
  it("selects tiers using p90Ms and records modelVersion mlp-v1 on requests", () => {
    const fake = createFakeClient({
      p50ForBytes: (b) => b / 400,
      p90ForBytes: (b) => (b <= 375_000 ? 1500 : 4500),
    });
    const estimator = new LearnedDownloadTimeEstimator({ client: fake.client });
    const controller = new QualityController({
      estimator,
      policyVersion: POLICY_C_VERSION,
      upSwitchConfirmations: 1,
      upSwitchMinIntervalMs: 0,
    });

    for (const sample of HISTORY) {
      controller.addDownloadSample(sample);
    }
    estimator.prewarm({
      tiers: TIERS.map((t) => ({
        representationId: t.representationId,
        candidateBytes: (t.bitrateBps * 2) / 8,
      })),
      recentDownloads: controller.getHistory(),
      recentAttempts: controller.getAttempts(),
      nowMs: 2000,
    });

    // Buffer = 6 s, safety margin = 3 s -> 3000 ms budget (and meets upSwitchMinBufferS).
    // 360p (1500 ms) and 480p (1500 ms) fit; 720p (4500 ms) does not.
    const decision = controller.decide({
      nowMs: 2150,
      mediaTimeS: 2,
      currentRequestSegmentNumber: 2,
      playableBufferS: 6,
      currentRepresentationId: "360p",
      tiers: TIERS,
      segmentSizes: null,
    });

    expect(decision).not.toBeNull();
    expect(decision!.chosenRepresentationId).toBe("480p");
    expect(decision!.reason).toBe("highest_fitting_tier");
    expect(decision!.modelVersion).toBe("mlp-v1");
    expect(decision!.predictedMs).toBe(1500);

    const reqPred = controller.predictionDetailsForRequest("480p", 3, 2200);
    expect(reqPred).toEqual({ predictedMs: 1500, modelVersion: "mlp-v1" });
  });

  it("records model_fallback and modelVersion null when the model is unavailable", () => {
    const fake = createFakeClient({ status: "rejected", failReason: "stale_model" });
    const estimator = new LearnedDownloadTimeEstimator({ client: fake.client });
    const controller = new QualityController({
      estimator,
      policyVersion: POLICY_C_VERSION,
    });
    for (const sample of HISTORY) {
      controller.addDownloadSample(sample);
    }

    const decision = controller.decide({
      nowMs: 2100,
      mediaTimeS: 2,
      currentRequestSegmentNumber: 2,
      playableBufferS: 6,
      currentRepresentationId: "360p",
      tiers: TIERS,
      segmentSizes: null,
    });

    expect(decision).not.toBeNull();
    expect(decision!.reason).toBe("model_fallback");
    expect(decision!.fallbackReason).toBe("stale_model");
    expect(decision!.modelVersion).toBeNull();
    expect(
      controller.predictionDetailsForRequest("360p", 3, 2150).modelVersion,
    ).toBeNull();
  });

  it("configures dash.js identically for Policy B and Policy C, leaving abandonRequestsRule untouched", () => {
    function makeMockDashPlayer() {
      const settings = {
        streaming: {
          abr: {
            rules: {
              throughputRule: { active: true },
              bolaRule: { active: true },
              insufficientBufferRule: { active: true },
              switchHistoryRule: { active: true },
              droppedFramesRule: { active: true },
              abandonRequestsRule: {
                active: true,
                priority: 1,
                parameters: {
                  abandonDurationMultiplier: 1.8,
                  minSegmentDownloadTimeThresholdInMs: 500,
                  minThroughputSamplesThreshold: 2,
                },
              },
            },
          },
        },
      };
      const addedRules: Array<{ type: string; name: string }> = [];
      const player: PolicyDashPlayer = {
        addABRCustomRule: (type, name) => {
          addedRules.push({ type, name });
        },
        updateSettings: (patch) => {
          const rulesPatch = (
            patch as {
              streaming?: { abr?: { rules?: Record<string, { active: boolean }> } };
            }
          ).streaming?.abr?.rules;
          if (rulesPatch) {
            for (const [key, val] of Object.entries(rulesPatch)) {
              const target = (
                settings.streaming.abr.rules as Record<string, { active: boolean }>
              )[key];
              if (target) {
                target.active = val.active;
              }
            }
          }
        },
        getSettings: () => structuredClone(settings),
        on: vi.fn(),
        getRepresentationsByType: () => [
          { id: "360p", bandwidth: 800_000, height: 360, fragmentDuration: 2 },
        ],
      };
      return { player, addedRules };
    }

    const configs: Record<string, PolicyConfigRecord | null> = {};
    for (const policy of ["a", "b", "c"] as const) {
      const { player } = makeMockDashPlayer();
      const log: PolicyLogSink = {
        setDashPolicy: (_v, cfg) => {
          configs[policy] = cfg;
        },
        setDownloadPredictionProvider: vi.fn(),
        recordQualityDecision: vi.fn(),
      };
      const adapter = new PolicyAdapter({
        policy,
        video: new FakeVideo() as unknown as HTMLVideoElement,
        log,
      });
      adapter.configure(player);
    }

    expect(configs.a?.policyVersion).toBe(POLICIES.a.policyVersion);
    expect(configs.b?.policyVersion).toBe(POLICIES.b.policyVersion);
    expect(configs.c?.policyVersion).toBe(POLICIES.c.policyVersion);

    expect(configs.c?.disabledBuiltinRules).toEqual([...DISABLED_BUILTIN_RULES]);
    expect(configs.b?.disabledBuiltinRules).toEqual(configs.c?.disabledBuiltinRules);
    expect(configs.c?.abrRules).toEqual(configs.b?.abrRules);
    // abandonRequestsRule must be identical across A, B, and C.
    expect(configs.a?.abrRules?.abandonRequestsRule).toEqual(
      configs.b?.abrRules?.abandonRequestsRule,
    );
    expect(configs.b?.abrRules?.abandonRequestsRule).toEqual(
      configs.c?.abrRules?.abandonRequestsRule,
    );
  });
});

describe("LearnedDownloadTimeEstimator idle-gap age", () => {
  it("scores model inputs as if the request followed the last download immediately", () => {
    const estimator = new LearnedDownloadTimeEstimator({ client: null });
    // Last download completed at 2000 ms; the next decision comes 2 s later
    // because the buffer was full and the player paused requests.
    const inputs = estimator.buildModelInputs(200_000, HISTORY, undefined, 4000);
    expect(inputs.last_completed_age_ms).toBe(0);
    const noHistory = estimator.buildModelInputs(200_000, [], undefined, 4000);
    expect(noHistory.last_completed_age_ms).toBeNull();
  });
});
