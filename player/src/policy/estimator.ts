/**
 * Download-time estimators used by the Bufferless quality controller.
 *
 * The controller only depends on the DownloadTimeEstimator interface, so policy
 * C can replace the recent-throughput estimate with a learned one without
 * changing tier selection, switch limiting, or logging.
 */

export interface DownloadSample {
  /** Representation the segment was downloaded from. */
  representationId: string | null;
  /** Segment number within the representation, when known. */
  segmentNumber: number | null;
  bytes: number;
  /** Elapsed request-to-completion time. */
  durationMs: number;
  /** Page clock time when the download completed. */
  completedAtMs: number;
}

export interface EstimatorBufferState {
  /** Seconds of playable media buffered ahead of the playhead. */
  playableBufferS: number;
}

export interface DownloadTimeEstimateInput {
  representationId: string;
  /** Size of the candidate segment in bytes. */
  candidateBytes: number;
  candidateBitrateBps: number;
  segmentDurationS: number;
  /** Completed video segment downloads, oldest first. */
  recentDownloads: readonly DownloadSample[];
  /** All recent download attempts (completed and failed), oldest first. */
  recentAttempts?: readonly { completed: boolean }[];
  buffer: EstimatorBufferState;
  nowMs: number;
}

export interface DownloadTimeEstimate {
  /** Predicted request-to-completion time, or null when no estimate is available. */
  predictedMs: number | null;
  /** Name of the estimator that produced the value. */
  source: string;
  /** Throughput the estimate was based on, when the estimator uses one. */
  throughputBps?: number | null;
  /** Number of history samples the estimate used. */
  sampleCount?: number;
  /** Median (p50) estimate in ms, when provided by a quantile estimator. */
  p50Ms?: number | null;
  /** Conservative (p90) estimate in ms, when provided by a quantile estimator. */
  p90Ms?: number | null;
  /** Model version that produced this estimate, or null when a fallback was used. */
  modelVersion?: string | null;
  /** Non-null when a learned estimator fell back instead of using a model prediction. */
  fallbackReason?: string | null;
}

export interface DownloadTimeEstimator {
  readonly source: string;
  /** Model version for learned estimators; null for plain estimates. */
  readonly modelVersion: string | null;
  estimate(input: DownloadTimeEstimateInput): DownloadTimeEstimate;
}

export interface RecentThroughputEstimatorOptions {
  /** Number of most recent completed downloads to use. */
  windowSize?: number;
  /** Completed downloads needed before an estimate is returned. */
  minSamples?: number;
}

/**
 * Policy B estimator: harmonic mean of the throughput of recent completed
 * video segment downloads. The harmonic mean is total bytes over total time,
 * so it leans toward the slower samples and reacts to a sudden drop within a
 * few downloads.
 */
export class RecentThroughputEstimator implements DownloadTimeEstimator {
  readonly source = "recent-throughput-harmonic";
  readonly modelVersion = null;
  private readonly windowSize: number;
  private readonly minSamples: number;

  constructor(options: RecentThroughputEstimatorOptions = {}) {
    this.windowSize = options.windowSize ?? 5;
    this.minSamples = options.minSamples ?? 2;
  }

  estimate(input: DownloadTimeEstimateInput): DownloadTimeEstimate {
    const valid = input.recentDownloads
      .filter((sample) => sample.bytes > 0 && sample.durationMs > 0)
      .slice(-this.windowSize);

    if (valid.length < this.minSamples) {
      return {
        predictedMs: null,
        source: this.source,
        throughputBps: null,
        sampleCount: valid.length,
        modelVersion: null,
        fallbackReason: null,
      };
    }

    const totalBytes = valid.reduce((sum, sample) => sum + sample.bytes, 0);
    const totalMs = valid.reduce((sum, sample) => sum + sample.durationMs, 0);
    const throughputBps = (totalBytes * 8 * 1000) / totalMs;
    const predictedMs =
      input.candidateBytes > 0 ? (input.candidateBytes * 8 * 1000) / throughputBps : 0;

    return {
      predictedMs,
      source: this.source,
      throughputBps,
      sampleCount: valid.length,
      modelVersion: null,
      fallbackReason: null,
    };
  }
}
