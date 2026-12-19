import type { ControllerDecision, DecisionReason } from "./policy/controller.js";
import type { PolicyId } from "./policy/policies.js";
import type { MlDisabledReason } from "./release-config.js";
import type { DownloadRecord, DownloadStatus } from "./instrumentation/types.js";
import type { PlaybackMode } from "./modes.js";

export type TierObservedState = "measured" | "pending" | "not_requested";

export interface InspectorTierRow {
  representationId: string;
  label: string;
  bitrateBps: number;
  p50Ms: number | null;
  p90Ms: number | null;
  predictedMs: number | null;
  fits: boolean;
  requested: boolean;
  observedState: TierObservedState;
  /** Strictly non-null only when requested === true and the download completed. */
  observedMs: number | null;
}

export interface InspectorDecisionView {
  decisionIndex: number;
  segmentNumber: number | null;
  chosenRepresentationId: string;
  chosenLabel: string;
  reason: DecisionReason;
  reasonLabel: string;
  estimatorSource: string;
  modelVersion: string | null;
  fallbackReason: string | null;
  playableBufferS: number;
  safetyMarginS: number;
  availableTimeMs: number;
  hasQuantiles: boolean;
  tiers: InspectorTierRow[];
}

export interface InspectorSnapshot {
  policy: PolicyId;
  mlActive: boolean;
  disabledReason: MlDisabledReason | null;
  mode: PlaybackMode;
  source: "dash" | "progressive";
  activeCustomController: boolean;
  statusMessage: string | null;
  decision: InspectorDecisionView | null;
}

interface ObservedOutcome {
  representationId: string;
  segmentNumber: number | null;
  observedMs: number;
  status: DownloadStatus;
}

const REASON_LABELS: Record<DecisionReason, string> = {
  conservative_start: "Conservative start",
  no_throughput_estimate: "No estimate yet",
  low_buffer: "Low buffer",
  safety_margin: "Safety margin",
  switch_cooldown: "Switch cooldown",
  highest_fitting_tier: "Highest fitting tier",
  model_fallback: "Model fallback",
};

export function formatTierLabel(
  representationId: string,
  height: number | null,
  bitrateBps: number,
): string {
  const quality = height && height > 0 ? height + "p" : representationId;
  if (bitrateBps >= 1_000_000) {
    return quality + " (" + (bitrateBps / 1_000_000).toFixed(1) + " Mbps)";
  }
  if (bitrateBps > 0) {
    return quality + " (" + Math.round(bitrateBps / 1000) + " kbps)";
  }
  return quality;
}

/**
 * Pure state store for the optional watch-page Decision Inspector.
 *
 * Strictly enforces that observed download times are only attached to the
 * tier that was actually requested. Unrequested tiers always report
 * observedState: "not_requested" and observedMs: null.
 */
export class DecisionInspectorStore {
  private policy: PolicyId;
  private mlActive: boolean;
  private disabledReason: MlDisabledReason | null;
  private mode: PlaybackMode = "auto";
  private source: "dash" | "progressive" = "dash";
  private recentDecisions: ControllerDecision[] = [];
  private observedByDecision = new Map<number, ObservedOutcome>();

  constructor(options: {
    policy: PolicyId;
    mlActive: boolean;
    disabledReason: MlDisabledReason | null;
  }) {
    this.policy = options.policy;
    this.mlActive = options.mlActive;
    this.disabledReason = options.disabledReason;
  }

  setPlaybackState(mode: PlaybackMode, source: "dash" | "progressive"): void {
    this.mode = mode;
    this.source = source;
  }

  recordDecision(decision: ControllerDecision): void {
    this.recentDecisions.push(decision);
    if (this.recentDecisions.length > 20) {
      const removed = this.recentDecisions.shift();
      if (removed) {
        this.observedByDecision.delete(removed.decisionIndex);
      }
    }
  }

  recordDownload(record: DownloadRecord): void {
    if (
      record.mediaType !== "video" ||
      record.status !== "completed" ||
      record.durationMs === null ||
      !Number.isFinite(record.durationMs) ||
      !record.representationId
    ) {
      return;
    }

    // 1. Prefer an exact segment + representation match on an unmatched decision.
    let target: ControllerDecision | null = null;
    if (record.segmentNumber !== null) {
      for (let i = this.recentDecisions.length - 1; i >= 0; i -= 1) {
        const candidate = this.recentDecisions[i]!;
        if (
          candidate.chosenRepresentationId === record.representationId &&
          candidate.nextSegmentNumber === record.segmentNumber &&
          !this.observedByDecision.has(candidate.decisionIndex)
        ) {
          target = candidate;
          break;
        }
      }
    }

    // 2. Fall back to the most recent unmatched decision for the requested tier
    //    made at or before the request started.
    if (!target) {
      for (let i = this.recentDecisions.length - 1; i >= 0; i -= 1) {
        const candidate = this.recentDecisions[i]!;
        if (
          candidate.chosenRepresentationId === record.representationId &&
          !this.observedByDecision.has(candidate.decisionIndex) &&
          record.requestStartMs >= candidate.tMs - 250 &&
          record.requestStartMs - candidate.tMs <= 30_000
        ) {
          target = candidate;
          break;
        }
      }
    }

    if (!target) {
      return;
    }

    this.observedByDecision.set(target.decisionIndex, {
      representationId: record.representationId,
      segmentNumber: record.segmentNumber,
      observedMs: record.durationMs,
      status: record.status,
    });
  }

  getSnapshot(): InspectorSnapshot {
    if (this.mode === "standard" || this.source === "progressive") {
      return {
        policy: this.policy,
        mlActive: this.mlActive,
        disabledReason: this.disabledReason,
        mode: this.mode,
        source: this.source,
        activeCustomController: false,
        statusMessage:
          "Standard progressive playback is active. No adaptive quality controller decisions are being made.",
        decision: null,
      };
    }

    if (this.policy === "lowest") {
      return {
        policy: this.policy,
        mlActive: false,
        disabledReason: this.disabledReason,
        mode: this.mode,
        source: this.source,
        activeCustomController: false,
        statusMessage:
          "Lowest-quality sanity check (policy-lowest-v1) is active. Video is locked to the lowest tier.",
        decision: null,
      };
    }

    if (this.policy === "a") {
      const mlNote =
        this.disabledReason === "kill_switch"
          ? " ML is disabled by the global kill switch."
          : this.disabledReason === "ml_disabled"
            ? " ML is disabled in release config."
            : this.disabledReason === "query_disabled"
              ? " ML was disabled via query parameter."
              : "";
      return {
        policy: this.policy,
        mlActive: this.mlActive,
        disabledReason: this.disabledReason,
        mode: this.mode,
        source: this.source,
        activeCustomController: false,
        statusMessage:
          "Stock dash.js (Policy A) is active. No custom Bufferless quality controller decisions are being made." +
          mlNote,
        decision: null,
      };
    }

    const latest = this.recentDecisions[this.recentDecisions.length - 1] ?? null;
    if (!latest) {
      return {
        policy: this.policy,
        mlActive: this.mlActive,
        disabledReason: this.disabledReason,
        mode: this.mode,
        source: this.source,
        activeCustomController: true,
        statusMessage:
          "Waiting for the first quality decision. Start playback to inspect tier estimates and observed download times.",
        decision: null,
      };
    }

    const observed = this.observedByDecision.get(latest.decisionIndex) ?? null;
    const hasQuantiles = latest.tiers.some(
      (tier) => tier.p50Ms !== null || tier.p90Ms !== null,
    );
    const chosenTier = latest.tiers[latest.chosenIndex];
    const chosenLabel = chosenTier
      ? formatTierLabel(
          chosenTier.representationId,
          chosenTier.height,
          chosenTier.bitrateBps,
        )
      : latest.chosenRepresentationId;

    const tiers: InspectorTierRow[] = latest.tiers.map((tier) => {
      const requested = tier.representationId === latest.chosenRepresentationId;
      const matched =
        requested &&
        observed !== null &&
        observed.representationId === tier.representationId;
      return {
        representationId: tier.representationId,
        label: formatTierLabel(tier.representationId, tier.height, tier.bitrateBps),
        bitrateBps: tier.bitrateBps,
        p50Ms: tier.p50Ms,
        p90Ms: tier.p90Ms,
        predictedMs: tier.predictedMs,
        fits: tier.fits,
        requested,
        observedState: !requested ? "not_requested" : matched ? "measured" : "pending",
        observedMs: matched ? observed.observedMs : null,
      };
    });

    return {
      policy: this.policy,
      mlActive: this.mlActive,
      disabledReason: this.disabledReason,
      mode: this.mode,
      source: this.source,
      activeCustomController: true,
      statusMessage: null,
      decision: {
        decisionIndex: latest.decisionIndex,
        segmentNumber: latest.nextSegmentNumber,
        chosenRepresentationId: latest.chosenRepresentationId,
        chosenLabel,
        reason: latest.reason,
        reasonLabel: REASON_LABELS[latest.reason] ?? latest.reason,
        estimatorSource: latest.estimatorSource,
        modelVersion: latest.modelVersion,
        fallbackReason: latest.fallbackReason,
        playableBufferS: latest.playableBufferS,
        safetyMarginS: latest.safetyMarginS,
        availableTimeMs: latest.availableTimeMs,
        hasQuantiles,
        tiers,
      },
    };
  }
}

function formatMs(value: number | null): string {
  if (value === null || !Number.isFinite(value)) {
    return "\u2014";
  }
  return Math.round(value) + " ms";
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** Renders an InspectorSnapshot into the collapsible panel element. */
export function renderInspector(
  container: HTMLElement,
  snapshot: InspectorSnapshot,
): void {
  if (snapshot.statusMessage) {
    container.innerHTML =
      '<p class="inspector-status" data-testid="inspector-status">' +
      escapeHtml(snapshot.statusMessage) +
      "</p>";
    return;
  }

  const d = snapshot.decision;
  if (!d) {
    return;
  }

  const policyLabel =
    snapshot.policy === "c"
      ? d.modelVersion
        ? "Policy C (" + d.modelVersion + ")"
        : "Policy C (fallback)"
      : "Policy B (throughput)";

  const fallbackNote = d.fallbackReason ? " [" + d.fallbackReason + "]" : "";

  const rowsHtml = d.tiers
    .map((row) => {
      const observedCell =
        row.observedState === "measured"
          ? formatMs(row.observedMs)
          : row.observedState === "pending"
            ? "Pending\u2026"
            : "Not requested";
      const rowClass = row.requested ? "is-requested" : "is-unrequested";
      const badge = row.requested ? ' <span class="tier-badge">Requested</span>' : "";
      const estP50Cell = d.hasQuantiles
        ? "<td>" + escapeHtml(formatMs(row.p50Ms)) + "</td>"
        : "";
      const estMain = d.hasQuantiles
        ? formatMs(row.p90Ms ?? row.predictedMs)
        : formatMs(row.predictedMs);
      const fitsLabel = row.predictedMs === null ? "\u2014" : row.fits ? "Yes" : "No";
      return (
        '<tr class="' +
        rowClass +
        '" data-tier="' +
        escapeHtml(row.representationId) +
        '" data-requested="' +
        (row.requested ? "true" : "false") +
        '" data-observed-state="' +
        row.observedState +
        '">' +
        "<td>" +
        escapeHtml(row.label) +
        badge +
        "</td>" +
        estP50Cell +
        "<td>" +
        escapeHtml(estMain) +
        "</td>" +
        "<td>" +
        fitsLabel +
        "</td>" +
        '<td data-testid="tier-observed">' +
        escapeHtml(observedCell) +
        "</td>" +
        "</tr>"
      );
    })
    .join("");

  const p50Header = d.hasQuantiles ? "<th>Est. p50</th>" : "";
  const estHeader = d.hasQuantiles ? "<th>Est. p90</th>" : "<th>Est. download</th>";

  container.innerHTML =
    '<div class="inspector-meta" data-testid="inspector-meta">' +
    "<div><span>Policy</span><strong>" +
    escapeHtml(policyLabel) +
    "</strong></div>" +
    "<div><span>Chosen tier</span><strong>" +
    escapeHtml(d.chosenLabel) +
    "</strong></div>" +
    "<div><span>Reason</span><strong>" +
    escapeHtml(d.reasonLabel + " (" + d.reason + ")" + fallbackNote) +
    "</strong></div>" +
    "<div><span>Buffer / Margin</span><strong>" +
    escapeHtml(
      d.playableBufferS.toFixed(1) +
        " s / " +
        d.safetyMarginS.toFixed(1) +
        " s (" +
        Math.round(d.availableTimeMs) +
        " ms budget)",
    ) +
    "</strong></div>" +
    "</div>" +
    '<table class="inspector-table" data-testid="inspector-table">' +
    "<thead><tr>" +
    "<th>Tier</th>" +
    p50Header +
    estHeader +
    "<th>Fits</th>" +
    "<th>Observed</th>" +
    "</tr></thead>" +
    "<tbody>" +
    rowsHtml +
    "</tbody></table>" +
    '<p class="inspector-footnote">Observed download time is only shown for the tier that was actually requested. Unrequested tiers are never measured.</p>';
}
