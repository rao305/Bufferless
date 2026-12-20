import { describe, expect, it } from "vitest";

import {
  QualityController,
  type DecisionInput,
  type TierInfo,
} from "../src/policy/controller.js";
import {
  RecentThroughputEstimator,
  type DownloadSample,
  type DownloadTimeEstimator,
} from "../src/policy/estimator.js";
import { SegmentSizeTable } from "../src/policy/segment-sizes.js";

const TIERS: TierInfo[] = [
  { representationId: "360p", bitrateBps: 783_032, height: 360, segmentDurationS: 2 },
  { representationId: "480p", bitrateBps: 1_371_643, height: 480, segmentDurationS: 2 },
  { representationId: "720p", bitrateBps: 2_728_229, height: 720, segmentDurationS: 2 },
];

/** Bytes for a 2 s segment at the given throughput. */
function bytesFor(throughputBps: number): number {
  return (throughputBps * 2) / 8;
}

function sample(throughputBps: number, completedAtMs: number): DownloadSample {
  return {
    representationId: "360p",
    segmentNumber: null,
    bytes: bytesFor(throughputBps),
    durationMs: 2000,
    completedAtMs,
  };
}

function controller(estimator?: DownloadTimeEstimator): QualityController {
  return new QualityController({
    estimator: estimator ?? new RecentThroughputEstimator(),
    policyVersion: "policy-b-throughput-v1",
  });
}

function withHistory(c: QualityController, throughputBps: number, count = 3): void {
  for (let i = 0; i < count; i += 1) {
    c.addDownloadSample(sample(throughputBps, 1000 * i));
  }
}

function input(overrides: Partial<DecisionInput> = {}): DecisionInput {
  return {
    nowMs: 10_000,
    mediaTimeS: 10,
    currentRequestSegmentNumber: null,
    playableBufferS: 10,
    currentRepresentationId: "360p",
    tiers: TIERS,
    segmentSizes: null,
    ...overrides,
  };
}

describe("RecentThroughputEstimator", () => {
  const base = {
    representationId: "480p",
    candidateBytes: 400_000,
    candidateBitrateBps: 1_371_643,
    segmentDurationS: 2,
    buffer: { playableBufferS: 10 },
    nowMs: 0,
  };

  it("returns no estimate when there is no history", () => {
    const estimate = new RecentThroughputEstimator().estimate({
      ...base,
      recentDownloads: [],
    });
    expect(estimate.predictedMs).toBeNull();
    expect(estimate.sampleCount).toBe(0);
    expect(estimate.source).toBe("recent-throughput-harmonic");
  });

  it("returns no estimate with a single sample", () => {
    const estimate = new RecentThroughputEstimator().estimate({
      ...base,
      recentDownloads: [sample(4_000_000, 0)],
    });
    expect(estimate.predictedMs).toBeNull();
  });

  it("predicts download time from steady throughput", () => {
    const history = [0, 1, 2, 3].map((i) => sample(4_000_000, i));
    const estimate = new RecentThroughputEstimator().estimate({
      ...base,
      recentDownloads: history,
    });
    // 400,000 bytes at 4 Mbit/s is 800 ms.
    expect(estimate.predictedMs).toBeCloseTo(800, 3);
    expect(estimate.throughputBps).toBeCloseTo(4_000_000, 0);
  });

  it("reacts to a sudden throughput drop", () => {
    const estimator = new RecentThroughputEstimator();
    const steady = [0, 1, 2, 3, 4].map((i) => sample(8_000_000, i));
    const before = estimator.estimate({ ...base, recentDownloads: steady });
    const dropped = [...steady, sample(1_000_000, 5), sample(1_000_000, 6)];
    const after = estimator.estimate({ ...base, recentDownloads: dropped });
    expect(before.predictedMs).toBeCloseTo(400, 3);
    expect(after.predictedMs!).toBeGreaterThan(before.predictedMs! * 1.3);
  });

  it("only uses the most recent window of samples", () => {
    const estimator = new RecentThroughputEstimator({ windowSize: 3 });
    const history = [
      sample(500_000, 0),
      sample(500_000, 1),
      sample(4_000_000, 2),
      sample(4_000_000, 3),
      sample(4_000_000, 4),
    ];
    const estimate = estimator.estimate({ ...base, recentDownloads: history });
    expect(estimate.predictedMs).toBeCloseTo(800, 3);
    expect(estimate.sampleCount).toBe(3);
  });

  it("ignores samples that did not complete normally", () => {
    const history = [
      sample(4_000_000, 0),
      { ...sample(4_000_000, 1), durationMs: 0 },
      sample(4_000_000, 2),
    ];
    const estimate = new RecentThroughputEstimator().estimate({
      ...base,
      recentDownloads: history,
    });
    expect(estimate.predictedMs).toBeCloseTo(800, 3);
  });
});

describe("QualityController tier selection", () => {
  it("starts at the lowest tier with conservative_start before there is history", () => {
    const c = controller();
    const decision = c.decide(input({ currentRepresentationId: null }))!;
    expect(decision.chosenRepresentationId).toBe("360p");
    expect(decision.reason).toBe("conservative_start");
    expect(decision.predictedMs).toBeNull();
  });

  it("stays conservative with only one completed download", () => {
    const c = controller();
    withHistory(c, 50_000_000, 1);
    const decision = c.decide(input())!;
    expect(decision.chosenRepresentationId).toBe("360p");
    expect(decision.reason).toBe("conservative_start");
  });

  it("picks the highest tier whose estimate fits in the buffer minus the margin", () => {
    const c = controller();
    // 4 Mbit/s: 360p ~392 ms, 480p ~686 ms, 720p ~1364 ms per 2 s segment.
    withHistory(c, 4_000_000);
    c.decide(input({ nowMs: 0 }));
    // Buffer 3.5 s minus 2 s margin leaves 1500 ms, so 720p (~1364 ms) fits.
    const high = c.decide(
      input({ nowMs: 10_000, playableBufferS: 3.5, currentRepresentationId: "720p" }),
    )!;
    expect(high.chosenRepresentationId).toBe("720p");
    expect(high.reason).toBe("highest_fitting_tier");
    expect(high.availableTimeMs).toBeCloseTo(1500, 6);

    // Buffer 3.2 s leaves 1200 ms: 720p no longer fits, 480p does.
    const mid = c.decide(
      input({ nowMs: 20_000, playableBufferS: 3.2, currentRepresentationId: "720p" }),
    )!;
    expect(mid.chosenRepresentationId).toBe("480p");
    expect(mid.predictedMs).toBeCloseTo((1_371_643 * 2) / 8 / (4_000_000 / 8000), 3);
  });

  it("uses the safety margin, not the whole buffer", () => {
    const noMargin = new QualityController({
      estimator: new RecentThroughputEstimator(),
      policyVersion: "policy-b-throughput-v1",
      safetyMarginS: 0,
      lowBufferThresholdS: 0,
    });
    const withMargin = new QualityController({
      estimator: new RecentThroughputEstimator(),
      policyVersion: "policy-b-throughput-v1",
      safetyMarginS: 1,
      lowBufferThresholdS: 0,
      upSwitchConfirmations: 1,
    });
    for (const c of [noMargin, withMargin]) {
      withHistory(c, 4_000_000);
    }
    // 2.2 s of buffer holds a 1364 ms 720p download, but 1.2 s does not.
    const a = noMargin.decide(
      input({ playableBufferS: 2.2, currentRepresentationId: "720p" }),
    )!;
    const b = withMargin.decide(
      input({ playableBufferS: 2.2, currentRepresentationId: "720p" }),
    )!;
    expect(a.chosenRepresentationId).toBe("720p");
    expect(b.chosenRepresentationId).toBe("480p");
    expect(b.availableTimeMs).toBeCloseTo(1200, 6);
  });

  it("chooses the lowest tier with safety_margin when no tier fits", () => {
    const c = controller();
    withHistory(c, 1_000_000);
    const decision = c.decide(
      input({ playableBufferS: 3.2, currentRepresentationId: "480p" }),
    )!;
    expect(decision.chosenRepresentationId).toBe("360p");
    expect(decision.reason).toBe("safety_margin");
    expect(decision.tiers.every((tier) => !tier.fits)).toBe(true);
  });

  it("drops to the lowest tier with low_buffer when the buffer is below the threshold", () => {
    const c = controller();
    // 1.2 Mbit/s: even 360p takes ~1305 ms, so no tier has fast-ramp headroom.
    withHistory(c, 1_200_000);
    const decision = c.decide(
      input({ playableBufferS: 1.5, currentRepresentationId: "720p" }),
    )!;
    expect(decision.chosenRepresentationId).toBe("360p");
    expect(decision.reason).toBe("low_buffer");
  });

  it("records no_throughput_estimate when the estimator cannot predict", () => {
    const silent: DownloadTimeEstimator = {
      source: "silent",
      modelVersion: null,
      estimate: () => ({ predictedMs: null, source: "silent" }),
    };
    const c = controller(silent);
    withHistory(c, 4_000_000);
    const decision = c.decide(input({ currentRepresentationId: "480p" }))!;
    expect(decision.chosenRepresentationId).toBe("360p");
    expect(decision.reason).toBe("no_throughput_estimate");
    expect(decision.estimatorSource).toBe("silent");
  });

  it("uses exact segment sizes from segments.json when available", () => {
    const sizes = SegmentSizeTable.fromJson({
      representations: [
        {
          id: "360p",
          segments: [{ number: 6, bytes: 100_000, duration_seconds: 2 }],
        },
        {
          id: "480p",
          segments: [{ number: 6, bytes: 150_000, duration_seconds: 2 }],
        },
        {
          id: "720p",
          segments: [{ number: 6, bytes: 200_000, duration_seconds: 2 }],
        },
      ],
    });
    const c = controller();
    withHistory(c, 4_000_000);
    // mediaTime 10 s plus 0 buffer ends at the start of segment 6.
    const decision = c.decide(
      input({ mediaTimeS: 10, playableBufferS: 0, segmentSizes: sizes }),
    )!;
    expect(decision.nextSegmentNumber).toBe(6);
    expect(decision.tiers.map((tier) => tier.bytesSource)).toEqual([
      "index",
      "index",
      "index",
    ]);
    expect(decision.tiers.map((tier) => tier.candidateBytes)).toEqual([
      100_000, 150_000, 200_000,
    ]);
  });

  it("falls back to bitrate times duration when the index has no entry", () => {
    const c = controller();
    withHistory(c, 4_000_000);
    const decision = c.decide(input({ segmentSizes: new SegmentSizeTable() }))!;
    for (const tier of decision.tiers) {
      expect(tier.bytesSource).toBe("bitrate");
      expect(tier.candidateBytes).toBeCloseTo((tier.bitrateBps * 2) / 8, 6);
    }
  });
});

describe("QualityController switch limiting", () => {
  it("waits for consecutive safe decisions before switching up", () => {
    const c = controller();
    // 4 Mbit/s: 480p takes ~686 ms and 720p ~1364 ms, so no higher tier has
    // fast-ramp headroom and the confirmation rule applies.
    withHistory(c, 4_000_000);
    const first = c.decide(input({ nowMs: 10_000, currentRepresentationId: "360p" }))!;
    expect(first.chosenRepresentationId).toBe("360p");
    expect(first.reason).toBe("switch_cooldown");
    const second = c.decide(input({ nowMs: 12_000, currentRepresentationId: "360p" }))!;
    expect(second.chosenRepresentationId).toBe("480p");
    expect(second.reason).toBe("highest_fitting_tier");
  });

  it("enforces a minimum interval between upward switches", () => {
    const c = controller();
    // Moderate headroom (4 Mbit/s), so fast-ramp bypass does not apply.
    withHistory(c, 4_000_000);
    c.decide(input({ nowMs: 10_000, currentRepresentationId: "360p" }));
    const up = c.decide(input({ nowMs: 12_000, currentRepresentationId: "360p" }))!;
    expect(up.chosenRepresentationId).toBe("480p");

    // Drop to 360p, then the network recovers right away.
    withHistory(c, 1_000_000, 5);
    const down = c.decide(
      input({ nowMs: 12_200, playableBufferS: 7, currentRepresentationId: "720p" }),
    )!;
    expect(down.chosenIndex).toBeLessThan(2);
    withHistory(c, 4_000_000, 5);

    const soon1 = c.decide(
      input({
        nowMs: 12_400,
        playableBufferS: 7,
        currentRepresentationId: down.chosenRepresentationId,
      }),
    )!;
    const soon2 = c.decide(
      input({
        nowMs: 12_600,
        playableBufferS: 7,
        currentRepresentationId: down.chosenRepresentationId,
      }),
    )!;
    expect(soon1.chosenRepresentationId).toBe(down.chosenRepresentationId);
    expect(soon2.chosenRepresentationId).toBe(down.chosenRepresentationId);
    expect(soon2.reason).toBe("switch_cooldown");

    const later = c.decide(
      input({
        nowMs: 13_500,
        playableBufferS: 7,
        currentRepresentationId: down.chosenRepresentationId,
      }),
    )!;
    // Steps up one tier at a time.
    expect(later.chosenRepresentationId).toBe("480p");
  });

  it("switches down immediately when throughput drops", () => {
    const c = controller();
    withHistory(c, 50_000_000);
    const decision = c.decide(
      input({ playableBufferS: 5, currentRepresentationId: "720p" }),
    )!;
    // 50 Mbit/s easily carries 720p in the available 2 s.
    expect(decision.chosenRepresentationId).toBe("720p");

    for (let i = 0; i < 5; i += 1) {
      c.addDownloadSample(sample(1_500_000, 100 + i));
    }
    const dropped = c.decide(
      input({ nowMs: 11_000, playableBufferS: 5, currentRepresentationId: "720p" }),
    )!;
    expect(dropped.chosenIndex).toBeLessThan(2);
    expect(dropped.reason).not.toBe("switch_cooldown");
  });

  it("resets upward confirmation after a seek", () => {
    const c = controller();
    withHistory(c, 4_000_000);
    c.decide(input({ nowMs: 10_000, currentRepresentationId: "360p" }));
    c.onSeek();
    const afterSeek = c.decide(
      input({ nowMs: 12_000, currentRepresentationId: "360p" }),
    )!;
    expect(afterSeek.reason).toBe("switch_cooldown");
    const next = c.decide(input({ nowMs: 14_000, currentRepresentationId: "360p" }))!;
    expect(next.chosenRepresentationId).toBe("480p");
  });
});

describe("QualityController predictions for the download log", () => {
  it("returns the prediction made for the requested tier", () => {
    const c = controller();
    withHistory(c, 4_000_000);
    const decision = c.decide(
      input({ nowMs: 10_000, playableBufferS: 3.2, currentRepresentationId: "480p" }),
    )!;
    expect(decision.chosenRepresentationId).toBe("480p");
    const predicted = c.predictionForRequest(
      "480p",
      decision.nextSegmentNumber,
      10_100,
    );
    expect(predicted).toBeCloseTo(decision.predictedMs!, 6);
    const tier720 = decision.tiers.find((t) => t.representationId === "720p")!;
    expect(c.predictionForRequest("720p", decision.nextSegmentNumber, 10_100)).toBe(
      tier720.predictedMs,
    );
    expect(c.predictionForRequest("1080p", null, 10_100)).toBeNull();
  });

  it("does not reuse stale predictions", () => {
    const c = controller();
    withHistory(c, 4_000_000);
    c.decide(input({ nowMs: 10_000, currentRepresentationId: "480p" }));
    expect(c.predictionForRequest("360p", null, 100_000)).toBeNull();
  });
});

describe("QualityController sustainability and buffer guards", () => {
  it("rejects tiers whose predicted download time exceeds segmentDuration * maxDownloadRatio even with large buffer", () => {
    const c = controller();
    // 1.5 Mbit/s: 720p (~2.73 Mbit/s) takes ~3638 ms (> 2000 ms limit),
    // 480p (~1.37 Mbit/s) takes ~1829 ms (<= 2000 ms), 360p takes ~1044 ms.
    withHistory(c, 1_500_000);
    const decision = c.decide(
      input({ playableBufferS: 20, currentRepresentationId: "720p" }),
    )!;
    expect(decision.chosenRepresentationId).toBe("480p");
    expect(decision.tiers.find((t) => t.representationId === "720p")!.fits).toBe(false);
    expect(decision.tiers.find((t) => t.representationId === "480p")!.fits).toBe(true);
  });

  it("holds off moderate-headroom upward switches until playable buffer reaches upSwitchMinBufferS and steps one tier", () => {
    const c = controller();
    // 3 Mbit/s: 480p takes ~914 ms (> 800 ms fast-ramp threshold at ratio 0.4),
    // so normal guards apply.
    withHistory(c, 3_000_000);
    const first = c.decide(
      input({ nowMs: 10_000, playableBufferS: 3.2, currentRepresentationId: "360p" }),
    )!;
    const second = c.decide(
      input({ nowMs: 12_000, playableBufferS: 3.2, currentRepresentationId: "360p" }),
    )!;
    expect(first.chosenRepresentationId).toBe("360p");
    expect(second.chosenRepresentationId).toBe("360p");
    expect(second.reason).toBe("switch_cooldown");

    const third = c.decide(
      input({ nowMs: 14_000, playableBufferS: 4.5, currentRepresentationId: "360p" }),
    )!;
    const fourth = c.decide(
      input({ nowMs: 16_000, playableBufferS: 4.5, currentRepresentationId: "360p" }),
    )!;
    expect(third.chosenRepresentationId).toBe("360p");
    expect(fourth.chosenRepresentationId).toBe("480p");
  });
});

describe("QualityController buffer-aware download ratio", () => {
  it("relaxes the maxDownloadRatio limit by 1.5x once the playable buffer reaches 10 s", () => {
    // 2 Mbit/s: 720p takes ~2728 ms, above the 2300 ms limit (1.15 * 2000 ms)
    // but below the relaxed 3450 ms limit.
    const below = controller();
    withHistory(below, 2_000_000);
    const held = below.decide(
      input({ playableBufferS: 8, currentRepresentationId: "480p" }),
    )!;
    expect(held.tiers.find((t) => t.representationId === "720p")!.fits).toBe(false);

    const above = controller();
    withHistory(above, 2_000_000);
    const relaxed = above.decide(
      input({ playableBufferS: 20, currentRepresentationId: "480p" }),
    )!;
    expect(relaxed.tiers.find((t) => t.representationId === "720p")!.fits).toBe(true);
  });

  it("uses the default controller settings shared by Policies B and C", () => {
    const c = controller();
    expect(c.maxDownloadRatio).toBe(1.15);
    expect(c.upSwitchMinBufferS).toBe(3.5);
    expect(c.maxUpSwitchBufferFraction).toBe(0.38);
    expect(c.fastRampRatio).toBe(0.4);
  });
});

describe("QualityController fast-ramp headroom", () => {
  it("leaves the lowest tier on a low buffer when a higher tier has fast-ramp headroom", () => {
    const c = controller();
    // 100 Mbit/s: every tier downloads well within fastRampRatio * segment duration.
    withHistory(c, 100_000_000);
    const decision = c.decide(
      input({ playableBufferS: 1.5, currentRepresentationId: "360p" }),
    )!;
    expect(decision.chosenRepresentationId).toBe("720p");
    expect(decision.reason).toBe("highest_fitting_tier");
  });

  it("switches up immediately with fast-ramp headroom instead of waiting for confirmation", () => {
    const c = controller();
    withHistory(c, 50_000_000);
    const first = c.decide(input({ nowMs: 10_000, currentRepresentationId: "360p" }))!;
    expect(first.chosenRepresentationId).toBe("720p");
    expect(first.reason).toBe("highest_fitting_tier");
  });

  it("still drops to the lowest tier on a low buffer when downloads are slow", () => {
    const c = controller();
    withHistory(c, 1_500_000);
    const decision = c.decide(
      input({ playableBufferS: 2.5, currentRepresentationId: "480p" }),
    )!;
    expect(decision.chosenRepresentationId).toBe("360p");
    expect(decision.reason).toBe("low_buffer");
  });
});
