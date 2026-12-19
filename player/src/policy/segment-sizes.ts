/**
 * Exact segment byte sizes from the segments.json file written by packaging,
 * keyed by representation id and segment number.
 */

interface SizeEntry {
  bytes: number;
  durationS: number | null;
}

export class SegmentSizeTable {
  private readonly byRepresentation = new Map<string, Map<number, SizeEntry>>();

  static fromJson(data: unknown): SegmentSizeTable {
    const table = new SegmentSizeTable();
    if (!data || typeof data !== "object") {
      return table;
    }
    const representations = (data as { representations?: unknown }).representations;
    if (!Array.isArray(representations)) {
      return table;
    }
    for (const raw of representations as Array<Record<string, unknown> | null>) {
      if (!raw || typeof raw.id !== "string" || !Array.isArray(raw.segments)) {
        continue;
      }
      const sizes = new Map<number, SizeEntry>();
      for (const segment of raw.segments as Array<Record<string, unknown> | null>) {
        if (
          !segment ||
          typeof segment.number !== "number" ||
          typeof segment.bytes !== "number" ||
          segment.bytes <= 0
        ) {
          continue;
        }
        sizes.set(segment.number, {
          bytes: segment.bytes,
          durationS:
            typeof segment.duration_seconds === "number" && segment.duration_seconds > 0
              ? segment.duration_seconds
              : null,
        });
      }
      table.byRepresentation.set(raw.id, sizes);
    }
    return table;
  }

  lookup(
    representationId: string,
    segmentNumber: number,
  ): { bytes: number; durationS: number | null } | null {
    return this.byRepresentation.get(representationId)?.get(segmentNumber) ?? null;
  }

  get size(): number {
    let total = 0;
    for (const sizes of this.byRepresentation.values()) {
      total += sizes.size;
    }
    return total;
  }
}
