import type { DownloadRecord } from "../instrumentation/types.js";
import {
  QualityController,
  type ControllerDecision,
  type RequestPrediction,
  type TierInfo,
} from "./controller.js";
import { RecentThroughputEstimator, type DownloadTimeEstimator } from "./estimator.js";
import {
  DEFAULT_MODEL_VERSION,
  LearnedDownloadTimeEstimator,
  type PrewarmTierInput,
} from "./learned-estimator.js";
import { POLICIES, type PolicyId } from "./policies.js";
import { SegmentSizeTable } from "./segment-sizes.js";

/** Built-in dash.js quality switch rules turned off for the Bufferless controller. */
export const DISABLED_BUILTIN_RULES = [
  "throughputRule",
  "bolaRule",
  "insufficientBufferRule",
  "switchHistoryRule",
] as const;

export const CUSTOM_RULE_TYPE = "qualitySwitchRules";

export interface AbandonRequestsRuleConfig {
  active: boolean | null;
  priority: number | null;
  parameters: {
    abandonDurationMultiplier: number | null;
    minSegmentDownloadTimeThresholdInMs: number | null;
    minThroughputSamplesThreshold: number | null;
  };
}

export interface AbrRulesSnapshot {
  throughputRule: boolean | null;
  bolaRule: boolean | null;
  insufficientBufferRule: boolean | null;
  switchHistoryRule: boolean | null;
  droppedFramesRule: boolean | null;
  abandonRequestsRule: AbandonRequestsRuleConfig;
}

/** Policy and dash.js rule configuration recorded with the session log. */
export interface PolicyConfigRecord {
  policy: PolicyId;
  policyVersion: string;
  customQualityRule: string | null;
  estimatorSource: string | null;
  modelVersion: string | null;
  /** Built-in rules set to active: false by the adapter. */
  disabledBuiltinRules: string[];
  /** Rule state read back from dash.js getSettings() after configuration. */
  abrRules: AbrRulesSnapshot | null;
  dashjsVersion: string;
}

export interface PolicyLogSink {
  setDashPolicy(policyVersion: string, config: PolicyConfigRecord | null): void;
  setDownloadPredictionProvider(
    provider:
      | ((request: {
          representationId: string | null;
          segmentNumber: number | null;
          mediaType: DownloadRecord["mediaType"];
        }) => RequestPrediction | number | null)
      | null,
  ): void;
  recordQualityDecision(decision: ControllerDecision): void;
}

interface RepresentationLike {
  id?: string;
  bandwidth?: number;
  bitrateInKbit?: number;
  height?: number;
  fragmentDuration?: number | null;
  segmentDuration?: number | null;
}

interface RulesContextLike {
  getMediaType?(): string | null;
  getMediaInfo?(): unknown;
  getRepresentation?(): RepresentationLike | null;
  getAbrController?(): {
    getPossibleVoRepresentationsFilteredBySettings?(
      mediaInfo: unknown,
      includeCompatible: boolean,
    ): RepresentationLike[] | null;
    getPossibleVoRepresentations?(
      mediaInfo: unknown,
      includeCompatible: boolean,
    ): RepresentationLike[] | null;
  } | null;
  getCurrentRequest?(): { index?: number | null; type?: string | null } | null;
}

interface SwitchRequestLike {
  representation: unknown;
  reason: unknown;
  priority: number | null;
  rule: unknown;
}

/** The dash.js player methods the adapter uses. */
export interface PolicyDashPlayer {
  addABRCustomRule?(type: string, ruleName: string, rule: unknown): void;
  updateSettings?(settings: object): void;
  getSettings?(): unknown;
  on(type: string, listener: (event: unknown) => void): void;
  getRepresentationsByType?(type: "video"): RepresentationLike[];
}

export interface PolicyAdapterOptions {
  policy: PolicyId;
  video: HTMLVideoElement;
  log?: PolicyLogSink | null;
  /** URL of segments.json for exact candidate segment sizes. */
  segmentIndexUrl?: string;
  fetchIndex?: (url: string) => Promise<unknown>;
  now?: () => number;
  /** Estimator override. Policy C passes its learned estimator here. */
  estimator?: DownloadTimeEstimator;
}

const DASHJS_VERSION = "5.3.0";
const DEFAULT_SEGMENT_DURATION_S = 2;

function numberOrNull(value: unknown): number | null {
  return typeof value === "number" ? value : null;
}

function boolOrNull(value: unknown): boolean | null {
  return typeof value === "boolean" ? value : null;
}

/** Reads the ABR rule settings from a dash.js settings object. */
export function readAbrRules(settings: unknown): AbrRulesSnapshot | null {
  const rules = (
    settings as {
      streaming?: { abr?: { rules?: Record<string, unknown> } };
    } | null
  )?.streaming?.abr?.rules;
  if (!rules || typeof rules !== "object") {
    return null;
  }
  const active = (name: string): boolean | null =>
    boolOrNull((rules[name] as { active?: unknown } | undefined)?.active);
  const abandon = rules.abandonRequestsRule as
    | { active?: unknown; priority?: unknown; parameters?: Record<string, unknown> }
    | undefined;
  const params = abandon?.parameters ?? {};
  return {
    throughputRule: active("throughputRule"),
    bolaRule: active("bolaRule"),
    insufficientBufferRule: active("insufficientBufferRule"),
    switchHistoryRule: active("switchHistoryRule"),
    droppedFramesRule: active("droppedFramesRule"),
    abandonRequestsRule: {
      active: boolOrNull(abandon?.active),
      priority: numberOrNull(abandon?.priority),
      parameters: {
        abandonDurationMultiplier: numberOrNull(params.abandonDurationMultiplier),
        minSegmentDownloadTimeThresholdInMs: numberOrNull(
          params.minSegmentDownloadTimeThresholdInMs,
        ),
        minThroughputSamplesThreshold: numberOrNull(
          params.minThroughputSamplesThreshold,
        ),
      },
    },
  };
}

function tierFromRepresentation(rep: RepresentationLike): TierInfo | null {
  if (typeof rep.id !== "string") {
    return null;
  }
  const bitrateBps =
    typeof rep.bandwidth === "number" && rep.bandwidth > 0
      ? rep.bandwidth
      : typeof rep.bitrateInKbit === "number"
        ? rep.bitrateInKbit * 1000
        : 0;
  const segmentDurationS =
    typeof rep.fragmentDuration === "number" && rep.fragmentDuration > 0
      ? rep.fragmentDuration
      : typeof rep.segmentDuration === "number" && rep.segmentDuration > 0
        ? rep.segmentDuration
        : null;
  return {
    representationId: rep.id,
    bitrateBps,
    height: typeof rep.height === "number" ? rep.height : null,
    segmentDurationS,
  };
}

function playableBufferS(video: HTMLVideoElement): number {
  const ranges = video.buffered;
  const t = video.currentTime;
  for (let i = 0; i < ranges.length; i += 1) {
    if (t >= ranges.start(i) - 0.1 && t <= ranges.end(i)) {
      return Math.max(0, ranges.end(i) - t);
    }
  }
  return 0;
}

/**
 * Connects a quality policy to a dash.js player.
 *
 * Policy A leaves the player untouched, so it runs stock dash.js 5.3.0.
 * Policies B and C register the same Bufferless quality rule before initialize
 * and turn off the exact same built-in quality switch rules. abandonRequestsRule
 * is not changed.
 */
export class PolicyAdapter {
  readonly policy: PolicyId;
  readonly controller: QualityController | null;
  private readonly video: HTMLVideoElement;
  private readonly log: PolicyLogSink | null;
  private readonly now: () => number;
  private segmentSizes: SegmentSizeTable | null = null;
  private segmentSizesLoadStarted = false;
  private pendingStarts: Array<{ request: unknown; url: string; startMs: number }> = [];
  private configured = new WeakSet<object>();
  private lastPlayer: PolicyDashPlayer | null = null;
  private lastVideoTiers: TierInfo[] = [];
  private lastCompletedSegmentNumber: number | null = null;

  constructor(options: PolicyAdapterOptions) {
    this.policy = options.policy;
    this.video = options.video;
    this.log = options.log ?? null;
    this.now = options.now ?? (() => performance.now());
    if (this.policy === "b" || this.policy === "c") {
      const estimator =
        options.estimator ??
        (this.policy === "c"
          ? new LearnedDownloadTimeEstimator()
          : new RecentThroughputEstimator());
      this.controller = new QualityController({
        estimator,
        policyVersion: POLICIES[this.policy].policyVersion,
      });
      if (options.segmentIndexUrl) {
        this.scheduleSegmentSizesLoad(options.segmentIndexUrl, options.fetchIndex);
      }
    } else {
      this.controller = null;
    }
  }

  get policyVersion(): string {
    return POLICIES[this.policy].policyVersion;
  }

  /** Applies the policy's dash.js configuration. Call before initialize. */
  configure(player: PolicyDashPlayer): void {
    if (this.configured.has(player)) {
      return;
    }
    this.configured.add(player);
    this.lastPlayer = player;
    if (this.policy === "a") {
      // Policy A: stock dash.js, nothing is registered or changed.
      this.recordConfig(player);
      return;
    }
    if (this.policy === "lowest") {
      const ruleName = POLICIES.lowest.customRuleName!;
      player.addABRCustomRule?.(CUSTOM_RULE_TYPE, ruleName, () => ({
        create: () => ({
          getClassName: () => ruleName,
          getSwitchRequest: (rulesContext: RulesContextLike) =>
            this.getLowestSwitchRequest(player, rulesContext),
          reset: () => undefined,
        }),
      }));
      player.updateSettings?.({
        streaming: {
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
      this.recordConfig(player);
      return;
    }
    if (!this.controller) {
      this.recordConfig(player);
      return;
    }
    const controller = this.controller;
    const ruleName = POLICIES[this.policy].customRuleName!;
    player.addABRCustomRule?.(CUSTOM_RULE_TYPE, ruleName, () => ({
      create: () => ({
        getClassName: () => ruleName,
        getSwitchRequest: (rulesContext: RulesContextLike) =>
          this.getSwitchRequest(player, controller, rulesContext),
        reset: () => undefined,
      }),
    }));
    player.updateSettings?.({
      streaming: {
        buffer: {
          // Do not flush and re-download already-buffered segments on upward switches.
          fastSwitchEnabled: false,
        },
        // dash.js ignores upward quality switches for abandonLoadTimeout
        // (10 s by default) after it abandons a slow download. The controller
        // already decides when switching up is safe, so apply its choice on
        // the next request instead of holding the lower tier for 10 s.
        abandonLoadTimeout: 0,
        abr: {
          // Start at the lowest tier; the controller takes over after that.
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
    player.on("fragmentLoadingStarted", (event) =>
      this.guard(() => this.onRequestStarted(event)),
    );
    player.on("fragmentLoadingCompleted", (event) =>
      this.guard(() => this.onRequestCompleted(controller, event)),
    );
    player.on("fragmentLoadingAbandoned", (event) =>
      this.guard(() => this.onRequestAbandoned(controller, event)),
    );
    player.on("playbackSeeking", () => this.guard(() => controller.onSeek()));

    this.log?.setDownloadPredictionProvider((request) => {
      if (request.mediaType !== "video") {
        return null;
      }
      return controller.predictionDetailsForRequest(
        request.representationId,
        request.segmentNumber,
        this.now(),
      );
    });
    this.recordConfig(player);
  }

  /**
   * Triggers background prewarming for learned estimators across all known
   * video tiers so synchronous getSwitchRequest() calls hit the cache.
   */
  prewarm(nextSegmentNumber?: number | null): void {
    if (
      !this.controller ||
      !(this.controller.estimator instanceof LearnedDownloadTimeEstimator)
    ) {
      return;
    }
    const tiers = this.resolveVideoTiers();
    if (tiers.length === 0) {
      return;
    }
    const candidateSegments = new Set<number>();
    if (nextSegmentNumber !== undefined && nextSegmentNumber !== null) {
      candidateSegments.add(nextSegmentNumber);
    }
    if (this.lastCompletedSegmentNumber !== null) {
      candidateSegments.add(this.lastCompletedSegmentNumber + 1);
    }
    if (Number.isFinite(this.video.currentTime)) {
      const duration =
        tiers[0]?.segmentDurationS && tiers[0].segmentDurationS > 0
          ? tiers[0].segmentDurationS
          : DEFAULT_SEGMENT_DURATION_S;
      const endOfBufferS =
        this.video.currentTime + Math.max(0, playableBufferS(this.video));
      const bufferNext = Math.max(1, Math.floor(endOfBufferS / duration + 0.05) + 1);
      candidateSegments.add(bufferNext);
      candidateSegments.add(bufferNext + 1);
    }

    const prewarmTiers: PrewarmTierInput[] = [];
    const seen = new Set<string>();
    const addCandidate = (representationId: string, candidateBytes: number) => {
      const key = representationId + ":" + candidateBytes;
      if (!seen.has(key)) {
        seen.add(key);
        prewarmTiers.push({ representationId, candidateBytes });
      }
    };

    for (const tier of tiers) {
      const durationS =
        tier.segmentDurationS && tier.segmentDurationS > 0
          ? tier.segmentDurationS
          : DEFAULT_SEGMENT_DURATION_S;
      const fallbackBytes = (tier.bitrateBps * durationS) / 8;
      let addedIndexed = false;
      if (this.segmentSizes && candidateSegments.size > 0) {
        for (const segNum of candidateSegments) {
          const indexed = this.segmentSizes.lookup(tier.representationId, segNum);
          if (indexed) {
            addCandidate(tier.representationId, indexed.bytes);
            addedIndexed = true;
          }
        }
      }
      if (!addedIndexed) {
        addCandidate(tier.representationId, fallbackBytes);
      }
    }
    this.controller.estimator.prewarm({
      tiers: prewarmTiers,
      recentDownloads: this.controller.getHistory(),
      recentAttempts: this.controller.getAttempts(),
      nowMs: this.now(),
    });
  }

  private resolveVideoTiers(): TierInfo[] {
    const reps = this.lastPlayer?.getRepresentationsByType?.("video") ?? null;
    if (reps && reps.length > 0) {
      const parsed = reps
        .map(tierFromRepresentation)
        .filter((tier): tier is TierInfo => tier !== null && tier.bitrateBps > 0);
      if (parsed.length > 0) {
        this.lastVideoTiers = parsed;
      }
    }
    return this.lastVideoTiers;
  }

  private recordConfig(player: PolicyDashPlayer): void {
    let abrRules: AbrRulesSnapshot | null;
    try {
      abrRules = readAbrRules(player.getSettings?.());
    } catch {
      abrRules = null;
    }
    const definition = POLICIES[this.policy];
    const isCustom =
      this.policy === "b" || this.policy === "c" || this.policy === "lowest";
    const configuredModelVersion =
      this.controller?.estimator.modelVersion ??
      (this.policy === "c" ? DEFAULT_MODEL_VERSION : null);
    const config: PolicyConfigRecord = {
      policy: this.policy,
      policyVersion: definition.policyVersion,
      customQualityRule: definition.customRuleName,
      estimatorSource: this.controller?.estimator.source ?? null,
      modelVersion: configuredModelVersion,
      disabledBuiltinRules: isCustom ? [...DISABLED_BUILTIN_RULES] : [],
      abrRules,
      dashjsVersion: DASHJS_VERSION,
    };
    this.log?.setDashPolicy(definition.policyVersion, config);
  }

  private getLowestSwitchRequest(
    player: PolicyDashPlayer,
    rulesContext: RulesContextLike,
  ): SwitchRequestLike {
    const ruleName = POLICIES.lowest.customRuleName;
    const noChange: SwitchRequestLike = {
      representation: null,
      reason: null,
      priority: 0.5,
      rule: ruleName,
    };
    try {
      const mediaType = rulesContext.getMediaType?.() ?? null;
      if (mediaType !== null && mediaType !== "video") {
        return noChange;
      }
      const mediaInfo = rulesContext.getMediaInfo?.() ?? null;
      const abr = rulesContext.getAbrController?.() ?? null;
      let representations: RepresentationLike[] | null = null;
      if (mediaInfo && abr) {
        representations =
          abr.getPossibleVoRepresentationsFilteredBySettings?.(mediaInfo, true) ??
          abr.getPossibleVoRepresentations?.(mediaInfo, true) ??
          null;
      }
      if (!representations || representations.length === 0) {
        representations = player.getRepresentationsByType?.("video") ?? null;
      }
      if (!representations || representations.length === 0) {
        return noChange;
      }
      let lowest: RepresentationLike | null = null;
      let lowestBps = Number.POSITIVE_INFINITY;
      for (const rep of representations) {
        const tier = tierFromRepresentation(rep);
        if (!tier) {
          continue;
        }
        const bps = tier.bitrateBps > 0 ? tier.bitrateBps : Number.POSITIVE_INFINITY;
        if (lowest === null || bps < lowestBps) {
          lowest = rep;
          lowestBps = bps;
        }
      }
      if (!lowest) {
        return noChange;
      }
      return {
        representation: lowest,
        reason: {
          name: ruleName,
          policyVersion: POLICIES.lowest.policyVersion,
          reason: "lowest_quality_sanity_check",
        },
        priority: 1,
        rule: ruleName,
      };
    } catch {
      return noChange;
    }
  }

  private getSwitchRequest(
    player: PolicyDashPlayer,
    controller: QualityController,
    rulesContext: RulesContextLike,
  ): SwitchRequestLike {
    const ruleName = POLICIES[this.policy].customRuleName;
    const noChange: SwitchRequestLike = {
      representation: null,
      reason: null,
      priority: 0.5,
      rule: ruleName,
    };
    try {
      const mediaType = rulesContext.getMediaType?.() ?? null;
      if (mediaType !== null && mediaType !== "video") {
        return noChange;
      }
      const mediaInfo = rulesContext.getMediaInfo?.() ?? null;
      const abr = rulesContext.getAbrController?.() ?? null;
      let representations: RepresentationLike[] | null = null;
      if (mediaInfo && abr) {
        representations =
          abr.getPossibleVoRepresentationsFilteredBySettings?.(mediaInfo, true) ??
          abr.getPossibleVoRepresentations?.(mediaInfo, true) ??
          null;
      }
      if (!representations || representations.length === 0) {
        representations = player.getRepresentationsByType?.("video") ?? null;
      }
      if (!representations || representations.length === 0) {
        return noChange;
      }
      const tiers = representations
        .map(tierFromRepresentation)
        .filter((tier): tier is TierInfo => tier !== null);
      if (tiers.length > 0) {
        this.lastVideoTiers = tiers;
      }
      const current = rulesContext.getRepresentation?.() ?? null;
      const request = rulesContext.getCurrentRequest?.() ?? null;
      const requestIndex =
        request && typeof request.index === "number" && request.index >= 0
          ? request.index
          : null;
      const decision = controller.decide({
        nowMs: this.now(),
        mediaTimeS: Number.isFinite(this.video.currentTime)
          ? this.video.currentTime
          : null,
        currentRequestSegmentNumber: requestIndex,
        playableBufferS: playableBufferS(this.video),
        currentRepresentationId: typeof current?.id === "string" ? current.id : null,
        tiers,
        segmentSizes: this.segmentSizes,
      });
      if (!decision) {
        return noChange;
      }
      this.log?.recordQualityDecision(decision);
      const chosen =
        representations.find((rep) => rep.id === decision.chosenRepresentationId) ??
        null;
      if (!chosen) {
        return noChange;
      }
      return {
        representation: chosen,
        reason: {
          name: ruleName,
          policyVersion: controller.policyVersion,
          decision: decision.reason,
          predictedMs: decision.predictedMs,
          modelVersion: decision.modelVersion,
          fallbackReason: decision.fallbackReason,
          playableBufferS: decision.playableBufferS,
        },
        priority: 0.5,
        rule: ruleName,
      };
    } catch {
      return noChange;
    }
  }

  private onRequestStarted(event: unknown): void {
    const request = (
      event as {
        request?: {
          url?: string | null;
          mediaType?: string | null;
          type?: string | null;
        };
      }
    )?.request;
    if (!request) {
      return;
    }
    this.pendingStarts.push({
      request,
      url: request.url ?? "",
      startMs: this.now(),
    });
  }

  private onRequestCompleted(controller: QualityController, event: unknown): void {
    const e = event as {
      request?: {
        url?: string | null;
        mediaType?: string | null;
        type?: string | null;
        representationId?: string | null;
        index?: number | null;
        bytesLoaded?: number | null;
      };
      response?: ArrayBuffer | null;
      error?: unknown;
    };
    const request = e?.request;
    if (!request) {
      return;
    }
    const startedAt = this.takeStart(request);
    if (e.error) {
      controller.addAttempt(false);
      this.prewarm();
      return;
    }
    if (startedAt === null) {
      return;
    }
    if (request.mediaType !== "video" || request.type === "InitializationSegment") {
      return;
    }
    const url = request.url ?? "";
    if (/(^|\/)init-[^/]*\.m4s$/.test(url)) {
      return;
    }
    const bytes =
      e.response && typeof e.response.byteLength === "number"
        ? e.response.byteLength
        : typeof request.bytesLoaded === "number"
          ? request.bytesLoaded
          : 0;
    const completedAtMs = this.now();
    const segmentNumber =
      typeof request.index === "number" && request.index >= 0 ? request.index : null;
    if (segmentNumber !== null) {
      this.lastCompletedSegmentNumber = segmentNumber;
    }
    controller.addDownloadSample({
      representationId: request.representationId ?? null,
      segmentNumber,
      bytes,
      durationMs: completedAtMs - startedAt,
      completedAtMs,
    });
    this.prewarm(segmentNumber !== null ? segmentNumber + 1 : undefined);
  }

  private onRequestAbandoned(controller: QualityController, event: unknown): void {
    const request = (event as { request?: { url?: string | null } })?.request;
    if (request) {
      this.takeStart(request);
    }
    controller.addAttempt(false);
    this.prewarm();
  }

  private takeStart(request: { url?: string | null }): number | null {
    let position = this.pendingStarts.findIndex((item) => item.request === request);
    if (position < 0 && request.url) {
      position = this.pendingStarts.findIndex((item) => item.url === request.url);
    }
    if (position < 0) {
      return null;
    }
    const [item] = this.pendingStarts.splice(position, 1);
    return item ? item.startMs : null;
  }

  private scheduleSegmentSizesLoad(
    url: string,
    fetchIndex?: (url: string) => Promise<unknown>,
  ): void {
    const trigger = () => {
      if (this.segmentSizesLoadStarted) {
        return;
      }
      this.segmentSizesLoadStarted = true;
      this.video.removeEventListener?.("playing", onPlaying);
      this.video.removeEventListener?.("timeupdate", onTimeUpdate);
      this.loadSegmentSizes(url, fetchIndex);
    };
    const onPlaying = () => trigger();
    const onTimeUpdate = () => {
      if (this.video.currentTime > 0) {
        trigger();
      }
    };
    if (
      this.video.readyState >= 2 &&
      !this.video.paused &&
      this.video.currentTime > 0
    ) {
      trigger();
      return;
    }
    this.video.addEventListener?.("playing", onPlaying);
    this.video.addEventListener?.("timeupdate", onTimeUpdate);
  }

  private loadSegmentSizes(
    url: string,
    fetchIndex?: (url: string) => Promise<unknown>,
  ): void {
    const fetcher =
      fetchIndex ??
      (async (target: string) => {
        const response = await fetch(target);
        if (!response.ok) {
          throw new Error("segments.json request failed: " + response.status);
        }
        return response.json() as Promise<unknown>;
      });
    fetcher(url)
      .then((data) => {
        this.segmentSizes = SegmentSizeTable.fromJson(data);
        this.prewarm();
      })
      .catch(() => {
        // Without the index, candidate sizes come from bitrate and duration.
      });
  }

  private guard(fn: () => void): void {
    try {
      fn();
    } catch {
      // Controller bookkeeping must not affect playback.
    }
  }
}
