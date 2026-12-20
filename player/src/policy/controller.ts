import type { DownloadSample, DownloadTimeEstimator } from "./estimator.js";
import type { SegmentSizeTable } from "./segment-sizes.js";

export interface TierInfo {
  representationId: string;
  bitrateBps: number;
  height: number | null;
  /** Segment duration from the manifest, in seconds. */
  segmentDurationS: number | null;
}

export type DecisionReason =
  | "conservative_start"
  | "no_throughput_estimate"
  | "low_buffer"
  | "safety_margin"
  | "switch_cooldown"
  | "highest_fitting_tier"
  | "model_fallback";

export interface TierEvaluation {
  representationId: string;
  bitrateBps: number;
  height: number | null;
  candidateBytes: number;
  bytesSource: "index" | "bitrate";
  predictedMs: number | null;
  p50Ms: number | null;
  p90Ms: number | null;
  modelVersion: string | null;
  fallbackReason: string | null;
  fits: boolean;
}

export interface ControllerDecision {
  decisionIndex: number;
  tMs: number;
  mediaTimeS: number | null;
  /** Segment number the decision is for, when it could be determined. */
  nextSegmentNumber: number | null;
  currentRepresentationId: string | null;
  chosenRepresentationId: string;
  chosenIndex: number;
  reason: DecisionReason;
  /** Estimate for the chosen tier. */
  predictedMs: number | null;
  estimatorSource: string;
  modelVersion: string | null;
  fallbackReason: string | null;
  playableBufferS: number;
  safetyMarginS: number;
  availableTimeMs: number;
  historyCount: number;
  tiers: TierEvaluation[];
}

export interface DecisionInput {
  nowMs: number;
  mediaTimeS: number | null;
  /** Segment number of the request that triggered this decision, when known. */
  currentRequestSegmentNumber: number | null;
  playableBufferS: number;
  currentRepresentationId: string | null;
  /** Available video tiers. Sorted by bitrate internally. */
  tiers: readonly TierInfo[];
  segmentSizes: SegmentSizeTable | null;
}

export interface QualityControllerOptions {
  estimator: DownloadTimeEstimator;
  policyVersion: string;
  safetyMarginS?: number;
  /** Below this playable buffer the controller drops to the lowest tier. */
  lowBufferThresholdS?: number;
  /**
   * Maximum predicted download time as a fraction of segment duration.
   * Keeps the controller from selecting tiers that drain the buffer faster
   * than real time when the buffer is large.
   */
  maxDownloadRatio?: number;
  /** Minimum playable buffer required before switching up to a higher tier. */
  upSwitchMinBufferS?: number;
  /**
   * An upward switch without fast-ramp headroom is held while the target
   * tier's predicted download time exceeds this fraction of the playable
   * buffer.
   */
  maxUpSwitchBufferFraction?: number;
  /** Maximum number of tiers to step up in a single upward switch. */
  maxUpSwitchStep?: number;
  /**
   * When a candidate tier's predicted download time is at most this fraction of
   * segment duration (>3x real-time headroom), the controller can ramp directly
   * to it without waiting for upSwitchMinBufferS or single-tier stepping.
   */
  fastRampRatio?: number;
  /** Completed video downloads needed before leaving the conservative start. */
  minHistorySamples?: number;
  /** Consecutive decisions a higher tier must fit before switching up. */
  upSwitchConfirmations?: number;
  /** Minimum time between upward switches. */
  upSwitchMinIntervalMs?: number;
  defaultSegmentDurationS?: number;
  historyLimit?: number;
}

export interface RequestPrediction {
  predictedMs: number | null;
  modelVersion: string | null;
}

interface PendingPrediction {
  segmentNumber: number | null;
  /** Predicted download time for each tier in this decision. */
  predictedByTier: Map<string, RequestPrediction>;
  tMs: number;
}

/** Predictions older than this are not attached to a later request. */
const PREDICTION_MAX_AGE_MS = 30_000;

/**
 * Bufferless quality controller shared by policies B and C.
 *
 * It picks the highest tier whose estimated download time fits within the
 * playable buffer minus a safety margin, starts at the lowest tier until there
 * is download history, drops to the lowest tier when the buffer is low, and
 * only switches up after the higher tier has fit for several decisions in a
 * row and a minimum interval has passed. Downward switches happen immediately.
 */
export class QualityController {
  readonly policyVersion: string;
  readonly estimator: DownloadTimeEstimator;
  readonly safetyMarginS: number;
  readonly lowBufferThresholdS: number;
  readonly maxDownloadRatio: number;
  readonly upSwitchMinBufferS: number;
  readonly maxUpSwitchBufferFraction: number;
  readonly maxUpSwitchStep: number;
  readonly fastRampRatio: number;
  readonly minHistorySamples: number;
  readonly upSwitchConfirmations: number;
  readonly upSwitchMinIntervalMs: number;
  private readonly defaultSegmentDurationS: number;
  private readonly historyLimit: number;

  private history: DownloadSample[] = [];
  private attempts: Array<{ completed: boolean }> = [];
  private decisions: ControllerDecision[] = [];
  private decisionCount = 0;
  private lastChosenId: string | null = null;
  private lastUpSwitchMs: number | null = null;
  private upCandidateId: string | null = null;
  private upCandidateCount = 0;
  private pending: PendingPrediction[] = [];

  constructor(options: QualityControllerOptions) {
    this.estimator = options.estimator;
    this.policyVersion = options.policyVersion;
    this.safetyMarginS = options.safetyMarginS ?? 2;
    this.lowBufferThresholdS = options.lowBufferThresholdS ?? 3;
    this.maxDownloadRatio = options.maxDownloadRatio ?? 1.15;
    this.upSwitchMinBufferS = options.upSwitchMinBufferS ?? 3.5;
    this.maxUpSwitchBufferFraction = options.maxUpSwitchBufferFraction ?? 0.38;
    this.maxUpSwitchStep = options.maxUpSwitchStep ?? 1;
    this.fastRampRatio = options.fastRampRatio ?? 0.4;
    this.minHistorySamples = options.minHistorySamples ?? 2;
    this.upSwitchConfirmations = options.upSwitchConfirmations ?? 2;
    this.upSwitchMinIntervalMs = options.upSwitchMinIntervalMs ?? 1000;
    this.defaultSegmentDurationS = options.defaultSegmentDurationS ?? 2;
    this.historyLimit = options.historyLimit ?? 20;
  }

  /** Records a completed video segment download for the estimator. */
  addDownloadSample(sample: DownloadSample): void {
    if (!(sample.bytes > 0) || !(sample.durationMs > 0)) {
      return;
    }
    this.history.push(sample);
    if (this.history.length > this.historyLimit) {
      this.history.splice(0, this.history.length - this.historyLimit);
    }
    this.addAttempt(true);
  }

  /** Records whether a segment download attempt completed or failed/abandoned. */
  addAttempt(completed: boolean): void {
    this.attempts.push({ completed });
    if (this.attempts.length > this.historyLimit) {
      this.attempts.splice(0, this.attempts.length - this.historyLimit);
    }
  }

  getHistory(): readonly DownloadSample[] {
    return this.history;
  }

  getAttempts(): readonly { completed: boolean }[] {
    return this.attempts;
  }

  getDecisions(): readonly ControllerDecision[] {
    return this.decisions;
  }

  /**
   * Called after a seek. Download history stays, since it still describes the
   * network, but upward-switch confirmation starts over.
   */
  onSeek(): void {
    this.upCandidateId = null;
    this.upCandidateCount = 0;
    this.pending = [];
  }

  decide(input: DecisionInput): ControllerDecision | null {
    const tiers = [...input.tiers]
      .filter((tier) => tier.representationId && tier.bitrateBps > 0)
      .sort((a, b) => a.bitrateBps - b.bitrateBps);
    if (tiers.length === 0) {
      return null;
    }

    const playableBufferS = Math.max(0, input.playableBufferS);
    const availableTimeMs = Math.max(0, playableBufferS - this.safetyMarginS) * 1000;
    const currentIndex = this.currentIndex(tiers, input.currentRepresentationId);
    const nextSegmentNumber = this.nextSegmentNumber(input, tiers);

    const evaluations: TierEvaluation[] = tiers.map((tier) => {
      const segmentDurationS =
        tier.segmentDurationS && tier.segmentDurationS > 0
          ? tier.segmentDurationS
          : this.defaultSegmentDurationS;
      const indexed =
        nextSegmentNumber !== null && input.segmentSizes
          ? input.segmentSizes.lookup(tier.representationId, nextSegmentNumber)
          : null;
      const candidateBytes = indexed
        ? indexed.bytes
        : (tier.bitrateBps * segmentDurationS) / 8;
      const estimate = this.estimator.estimate({
        representationId: tier.representationId,
        candidateBytes,
        candidateBitrateBps: tier.bitrateBps,
        segmentDurationS,
        recentDownloads: this.history,
        recentAttempts: this.attempts,
        buffer: { playableBufferS },
        nowMs: input.nowMs,
      });
      const predictedMs =
        estimate.predictedMs !== null && Number.isFinite(estimate.predictedMs)
          ? estimate.predictedMs
          : null;
      const p50Ms =
        typeof estimate.p50Ms === "number" && Number.isFinite(estimate.p50Ms)
          ? estimate.p50Ms
          : null;
      const p90Ms =
        typeof estimate.p90Ms === "number" && Number.isFinite(estimate.p90Ms)
          ? estimate.p90Ms
          : null;
      const modelVersion =
        estimate.modelVersion !== undefined
          ? estimate.modelVersion
          : this.estimator.modelVersion;
      const fallbackReason = estimate.fallbackReason ?? null;
      return {
        representationId: tier.representationId,
        bitrateBps: tier.bitrateBps,
        height: tier.height,
        candidateBytes,
        bytesSource: indexed ? "index" : "bitrate",
        predictedMs,
        p50Ms,
        p90Ms,
        modelVersion,
        fallbackReason,
        fits:
          predictedMs !== null &&
          predictedMs <= availableTimeMs &&
          predictedMs <=
            segmentDurationS *
              1000 *
              (playableBufferS >= 10
                ? this.maxDownloadRatio * 1.5
                : this.maxDownloadRatio),
      };
    });

    const fallbackReason =
      evaluations.find((e) => e.fallbackReason !== null)?.fallbackReason ?? null;

    // A tier has fast-ramp headroom when its predicted download finishes well
    // inside one segment duration (>3x real time at the default ratio). Such a
    // download cannot drain the buffer, so the low-buffer floor and the safety
    // margin do not need to hold the player at the lowest tier.
    const hasFastRampHeadroom = (index: number): boolean => {
      const tier = tiers[index]!;
      const segmentDurationS =
        tier.segmentDurationS && tier.segmentDurationS > 0
          ? tier.segmentDurationS
          : this.defaultSegmentDurationS;
      const predictedMs = evaluations[index]!.predictedMs;
      return (
        predictedMs !== null &&
        predictedMs <= segmentDurationS * 1000 * this.fastRampRatio
      );
    };
    let highestFastRamp = -1;
    for (let i = evaluations.length - 1; i >= 0; i -= 1) {
      if (hasFastRampHeadroom(i)) {
        highestFastRamp = i;
        break;
      }
    }

    let chosenIndex = 0;
    let reason: DecisionReason;

    if (this.history.length < this.minHistorySamples) {
      reason = "conservative_start";
    } else if (evaluations.every((e) => e.predictedMs === null)) {
      reason = fallbackReason ? "model_fallback" : "no_throughput_estimate";
    } else if (playableBufferS < this.lowBufferThresholdS && highestFastRamp <= 0) {
      reason = "low_buffer";
    } else if (playableBufferS < this.lowBufferThresholdS) {
      chosenIndex = highestFastRamp;
      reason = "highest_fitting_tier";
    } else {
      let highestFitting = -1;
      for (let i = evaluations.length - 1; i >= 0; i -= 1) {
        if (evaluations[i]!.fits) {
          highestFitting = i;
          break;
        }
      }
      if (highestFitting < 0) {
        reason = "safety_margin";
      } else {
        chosenIndex = highestFitting;
        reason = "highest_fitting_tier";
      }
    }

    // Limit upward switches. Downward switches are applied right away.
    if (chosenIndex > currentIndex) {
      const fastRamp = hasFastRampHeadroom(chosenIndex);

      if (fastRamp) {
        // Large headroom: switch up right away without confirmation or cooldown.
        this.lastUpSwitchMs = input.nowMs;
        this.upCandidateId = null;
        this.upCandidateCount = 0;
      } else if (playableBufferS < this.upSwitchMinBufferS) {
        chosenIndex = currentIndex;
        reason = "switch_cooldown";
        this.upCandidateId = null;
        this.upCandidateCount = 0;
      } else {
        const steppedIndex = Math.min(
          chosenIndex,
          currentIndex + Math.max(1, this.maxUpSwitchStep),
        );
        const steppedPredictedMs = evaluations[steppedIndex]!.predictedMs;
        if (
          steppedPredictedMs !== null &&
          steppedPredictedMs > playableBufferS * 1000 * this.maxUpSwitchBufferFraction
        ) {
          // The higher tier would spend too much of the current buffer. Hold
          // until the buffer grows or the estimate improves.
          chosenIndex = currentIndex;
          reason = "switch_cooldown";
          this.upCandidateId = null;
          this.upCandidateCount = 0;
        } else {
          const targetId = tiers[steppedIndex]!.representationId;
          if (this.upCandidateId === targetId) {
            this.upCandidateCount += 1;
          } else {
            this.upCandidateId = targetId;
            this.upCandidateCount = 1;
          }
          const confirmed = this.upCandidateCount >= this.upSwitchConfirmations;
          const cooledDown =
            this.lastUpSwitchMs === null ||
            input.nowMs - this.lastUpSwitchMs >= this.upSwitchMinIntervalMs;
          if (!confirmed || !cooledDown) {
            chosenIndex = currentIndex;
            reason = "switch_cooldown";
          } else {
            chosenIndex = steppedIndex;
            this.lastUpSwitchMs = input.nowMs;
            this.upCandidateId = null;
            this.upCandidateCount = 0;
          }
        }
      }
    } else {
      this.upCandidateId = null;
      this.upCandidateCount = 0;
    }

    if (fallbackReason !== null && reason !== "conservative_start") {
      reason = "model_fallback";
    }

    const chosen = tiers[chosenIndex]!;
    const evaluation = evaluations[chosenIndex]!;
    this.decisionCount += 1;
    const decision: ControllerDecision = {
      decisionIndex: this.decisionCount,
      tMs: input.nowMs,
      mediaTimeS: input.mediaTimeS,
      nextSegmentNumber,
      currentRepresentationId: input.currentRepresentationId,
      chosenRepresentationId: chosen.representationId,
      chosenIndex,
      reason,
      predictedMs: evaluation.predictedMs,
      estimatorSource:
        evaluation.fallbackReason !== null
          ? this.estimator.source + ":fallback"
          : this.estimator.source,
      modelVersion: evaluation.modelVersion,
      fallbackReason: evaluation.fallbackReason ?? fallbackReason,
      playableBufferS,
      safetyMarginS: this.safetyMarginS,
      availableTimeMs,
      historyCount: this.history.length,
      tiers: evaluations,
    };
    this.lastChosenId = chosen.representationId;
    this.decisions.push(decision);
    if (this.decisions.length > 2000) {
      this.decisions.shift();
    }
    this.pending.push({
      segmentNumber: nextSegmentNumber,
      predictedByTier: new Map(
        evaluations.map((tier) => [
          tier.representationId,
          { predictedMs: tier.predictedMs, modelVersion: tier.modelVersion },
        ]),
      ),
      tMs: input.nowMs,
    });
    if (this.pending.length > 20) {
      this.pending.shift();
    }
    return decision;
  }

  /**
   * Prediction the controller made for a tier before a video segment request,
   * for the download log. Uses the most recent decision, preferring one made
   * for the same segment number when that is known.
   */
  predictionForRequest(
    representationId: string | null,
    segmentNumber: number | null,
    nowMs: number,
  ): number | null {
    return this.predictionDetailsForRequest(representationId, segmentNumber, nowMs)
      .predictedMs;
  }

  /**
   * Prediction and model version recorded for a tier before a video segment request.
   */
  predictionDetailsForRequest(
    representationId: string | null,
    segmentNumber: number | null,
    nowMs: number,
  ): RequestPrediction {
    if (!representationId) {
      return { predictedMs: null, modelVersion: null };
    }
    let fallback: RequestPrediction | undefined;
    for (let i = this.pending.length - 1; i >= 0; i -= 1) {
      const item = this.pending[i]!;
      if (nowMs - item.tMs > PREDICTION_MAX_AGE_MS) {
        break;
      }
      if (!item.predictedByTier.has(representationId)) {
        continue;
      }
      const value = item.predictedByTier.get(representationId) ?? {
        predictedMs: null,
        modelVersion: null,
      };
      if (
        item.segmentNumber === null ||
        segmentNumber === null ||
        item.segmentNumber === segmentNumber
      ) {
        return value;
      }
      fallback ??= value;
    }
    return fallback ?? { predictedMs: null, modelVersion: null };
  }

  private currentIndex(
    tiers: readonly TierInfo[],
    currentRepresentationId: string | null,
  ): number {
    const id = currentRepresentationId ?? this.lastChosenId;
    if (id) {
      const index = tiers.findIndex((tier) => tier.representationId === id);
      if (index >= 0) {
        return index;
      }
    }
    return 0;
  }

  private nextSegmentNumber(
    input: DecisionInput,
    tiers: readonly TierInfo[],
  ): number | null {
    if (
      input.currentRequestSegmentNumber !== null &&
      Number.isFinite(input.currentRequestSegmentNumber)
    ) {
      return input.currentRequestSegmentNumber + 1;
    }
    if (input.mediaTimeS === null || !Number.isFinite(input.mediaTimeS)) {
      return null;
    }
    const duration =
      tiers[0]!.segmentDurationS && tiers[0]!.segmentDurationS! > 0
        ? tiers[0]!.segmentDurationS!
        : this.defaultSegmentDurationS;
    const endOfBufferS = input.mediaTimeS + Math.max(0, input.playableBufferS);
    // Buffered ranges end on segment boundaries, but the media timeline can
    // put that end a few tens of milliseconds short of a whole segment.
    return Math.max(1, Math.floor(endOfBufferS / duration + 0.05) + 1);
  }
}
