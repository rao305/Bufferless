import type { DownloadMediaType } from "./types.js";

export interface SegmentIndexEntry {
  segmentId: string;
  representationId: string;
  mediaType: DownloadMediaType;
  segmentNumber: number | null;
  bytes: number;
}

interface RawSegment {
  number?: unknown;
  path?: unknown;
  bytes?: unknown;
}

interface RawRepresentation {
  id?: unknown;
  content_type?: unknown;
  init?: { path?: unknown; bytes?: unknown };
  segments?: unknown;
}

function fileName(url: string): string {
  const clean = url.split("#")[0]?.split("?")[0] ?? url;
  const parts = clean.split("/");
  return parts[parts.length - 1] ?? clean;
}

/**
 * Byte sizes from the segments.json file written by the packaging pipeline,
 * keyed by segment file name.
 */
export class SegmentIndex {
  private readonly entries = new Map<string, SegmentIndexEntry>();

  static fromJson(data: unknown): SegmentIndex {
    const index = new SegmentIndex();
    if (!data || typeof data !== "object") {
      return index;
    }
    const representations = (data as { representations?: unknown }).representations;
    if (!Array.isArray(representations)) {
      return index;
    }
    for (const raw of representations as RawRepresentation[]) {
      if (!raw || typeof raw.id !== "string") {
        continue;
      }
      const contentType = raw.content_type === "audio" ? "audio" : "video";
      const init = raw.init;
      if (init && typeof init.path === "string" && typeof init.bytes === "number") {
        index.entries.set(fileName(init.path), {
          segmentId: fileName(init.path),
          representationId: raw.id,
          mediaType: "init",
          segmentNumber: null,
          bytes: init.bytes,
        });
      }
      if (!Array.isArray(raw.segments)) {
        continue;
      }
      for (const segment of raw.segments as RawSegment[]) {
        if (
          !segment ||
          typeof segment.path !== "string" ||
          typeof segment.bytes !== "number"
        ) {
          continue;
        }
        index.entries.set(fileName(segment.path), {
          segmentId: fileName(segment.path),
          representationId: raw.id,
          mediaType: contentType,
          segmentNumber: typeof segment.number === "number" ? segment.number : null,
          bytes: segment.bytes,
        });
      }
    }
    return index;
  }

  lookup(url: string): SegmentIndexEntry | null {
    return this.entries.get(fileName(url)) ?? null;
  }

  get size(): number {
    return this.entries.size;
  }
}

export { fileName as segmentFileName };
