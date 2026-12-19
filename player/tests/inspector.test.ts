import { describe, expect, it } from "vitest";

import { DecisionInspectorStore } from "../src/inspector.js";
import type { DownloadRecord } from "../src/instrumentation/types.js";
import type { ControllerDecision } from "../src/policy/controller.js";

function makeDecision(overrides: Partial<ControllerDecision> = {}): ControllerDecision {
  return {
    decisionIndex: 1,
    tMs: 1000,
    mediaTimeS: 2,
    nextSegmentNumber: 3,
    currentRepresentationId: "360p",
    chosenRepresentationId: "480p",
    chosenIndex: 1,
    reason: "highest_fitting_tier",
    predictedMs: 920,
    estimatorSource: "mlp-v1-p90",
    modelVersion: "mlp-v1",
    fallbackReason: null,
    playableBufferS: 4.5,
    safetyMarginS: 1,
    availableTimeMs: 3500,
    historyCount: 3,
    tiers: [
      {
        representationId: "360p",
        bitrateBps: 800_000,
        height: 360,
        candidateBytes: 200_000,
        bytesSource: "index",
        predictedMs: 480,
        p50Ms: 350,
        p90Ms: 480,
        modelVersion: "mlp-v1",
        fallbackReason: null,
        fits: true,
      },
      {
        representationId: "480p",
        bitrateBps: 1_500_000,
        height: 480,
        candidateBytes: 375_000,
        bytesSource: "index",
        predictedMs: 920,
        p50Ms: 680,
        p90Ms: 920,
        modelVersion: "mlp-v1",
        fallbackReason: null,
        fits: true,
      },
      {
        representationId: "720p",
        bitrateBps: 2_800_000,
        height: 720,
        candidateBytes: 700_000,
        bytesSource: "index",
        predictedMs: 4100,
        p50Ms: 2900,
        p90Ms: 4100,
        modelVersion: "mlp-v1",
        fallbackReason: null,
        fits: false,
      },
    ],
    ...overrides,
  };
}

function makeDownload(overrides: Partial<DownloadRecord> = {}): DownloadRecord {
  return {
    kind: "download",
    runId: "run-1",
    seq: 1,
    segmentId: "chunk-480p-00003.m4s",
    url: "/media/big-buck-bunny/chunk-480p-00003.m4s",
    segmentNumber: 3,
    representationId: "480p",
    mediaType: "video",
    policyVersion: "policy-c-mlp-v1",
    modelVersion: "mlp-v1",
    requestedBytes: 375_000,
    requestedBytesSource: "index",
    predictedMs: 920,
    requestStartMs: 1010,
    completionMs: 1750,
    durationMs: 740,
    elapsedMs: null,
    transferredBytes: 375_000,
    status: "completed",
    httpStatus: 200,
    ...overrides,
  };
}

describe("DecisionInspectorStore", () => {
  it("reports stock playback cleanly for Policy A and standard playback", () => {
    const policyA = new DecisionInspectorStore({
      policy: "a",
      mlActive: false,
      disabledReason: "ml_disabled",
    });
    const snapA = policyA.getSnapshot();
    expect(snapA.activeCustomController).toBe(false);
    expect(snapA.statusMessage).toContain("Stock dash.js");
    expect(snapA.statusMessage).toContain("release config");

    const policyC = new DecisionInspectorStore({
      policy: "c",
      mlActive: true,
      disabledReason: null,
    });
    policyC.setPlaybackState("standard", "progressive");
    const snapStd = policyC.getSnapshot();
    expect(snapStd.activeCustomController).toBe(false);
    expect(snapStd.statusMessage).toContain("Standard progressive playback");
  });

  it("attaches observed download time strictly to the requested tier and never to unrequested tiers", () => {
    const store = new DecisionInspectorStore({
      policy: "c",
      mlActive: true,
      disabledReason: null,
    });
    store.recordDecision(makeDecision());

    // Before download finishes: requested tier is pending, others are not_requested.
    const before = store.getSnapshot();
    expect(
      before.decision?.tiers.map((t) => [
        t.representationId,
        t.observedState,
        t.observedMs,
      ]),
    ).toEqual([
      ["360p", "not_requested", null],
      ["480p", "pending", null],
      ["720p", "not_requested", null],
    ]);

    // After requested tier (480p) finishes: ONLY 480p has a measurement.
    store.recordDownload(makeDownload());
    const after = store.getSnapshot();
    expect(
      after.decision?.tiers.map((t) => [
        t.representationId,
        t.observedState,
        t.observedMs,
      ]),
    ).toEqual([
      ["360p", "not_requested", null],
      ["480p", "measured", 740],
      ["720p", "not_requested", null],
    ]);
  });

  it("never attaches non-video, failed, or mismatched-tier downloads as measurements", () => {
    const store = new DecisionInspectorStore({
      policy: "c",
      mlActive: true,
      disabledReason: null,
    });
    store.recordDecision(makeDecision());

    // Audio download, failed download, and unrequested tier download must all be ignored.
    store.recordDownload(makeDownload({ mediaType: "audio" }));
    store.recordDownload(
      makeDownload({ status: "failed", durationMs: null, elapsedMs: 500 }),
    );
    store.recordDownload(makeDownload({ representationId: "720p", durationMs: 1200 }));

    const snap = store.getSnapshot();
    expect(
      snap.decision?.tiers.map((t) => [
        t.representationId,
        t.observedState,
        t.observedMs,
      ]),
    ).toEqual([
      ["360p", "not_requested", null],
      ["480p", "pending", null],
      ["720p", "not_requested", null],
    ]);
  });
});
