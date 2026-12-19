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
    this.windowSize = Math.max(1, options.windowSize ?? 5);
    this.minSamples = Math.max(1, options.minSamples ?? 2);
  }

  estimate(input: DownloadTimeEstimateInput): DownloadTimeEstimate {
    const samples = input.recentDownloads
      .filter((s) => s.bytes > 0 && s.durationMs > 0)
      .slice(-this.windowSize);
    if (samples.length < this.minSamples) {
      return {
        predictedMs: null,
        source: this.source,
        throughputBps: null,
        sampleCount: samples.length,
      };
    }
    let bytes = 0;
    let durationMs = 0;
    for (const sample of samples) {
      bytes += sample.bytes;
      durationMs += sample.durationMs;
    }
    const bytesPerMs = bytes / durationMs;
    const predictedMs = input.candidateBytes / bytesPerMs;
    return {
      predictedMs: Number.isFinite(predictedMs) ? predictedMs : null,
      source: this.source,
      throughputBps: bytesPerMs * 8000,
      sampleCount: samples.length,
    };
  }
}
