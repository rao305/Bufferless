import { createHash } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";

export const VIDEO_TIERS = ["360p", "480p", "720p"] as const;
export type VideoTier = (typeof VIDEO_TIERS)[number];

export interface IndexedSegment {
  number: number;
  path: string;
  bytes: number;
  durationMs: number;
}

export interface IndexedRepresentation {
  id: string;
  contentType: "video" | "audio";
  height: number | null;
  bitrateBps: number;
  segments: IndexedSegment[];
}

export interface ClipIndex {
  clipId: string;
  dir: string;
  /** SHA-256 of the clip's segments.json file. */
  segmentsSha256: string;
  segmentsJsonBytes: number;
  video: Map<string, IndexedRepresentation>;
  audio: IndexedRepresentation;
}

interface RawSegment {
  number?: unknown;
  path?: unknown;
  bytes?: unknown;
  duration_seconds?: unknown;
}

function fail(file: string, message: string): never {
  throw new Error(`${file}: ${message}`);
}

function parseRepresentation(file: string, raw: unknown): IndexedRepresentation {
  if (typeof raw !== "object" || raw === null) {
    fail(file, "representation must be an object");
  }
  const rep = raw as Record<string, unknown>;
  const id = rep.id;
  const contentType = rep.content_type;
  if (typeof id !== "string" || id === "") {
    fail(file, "representation id must be a non-empty string");
  }
  if (contentType !== "video" && contentType !== "audio") {
    fail(file, `representation ${id} has unknown content_type`);
  }
  const kbps = rep.target_bitrate_kbps;
  if (typeof kbps !== "number" || !(kbps > 0)) {
    fail(file, `representation ${id} has no target_bitrate_kbps`);
  }
  const height = contentType === "video" ? rep.height : null;
  if (contentType === "video" && (typeof height !== "number" || height <= 0)) {
    fail(file, `representation ${id} has no height`);
  }
  if (!Array.isArray(rep.segments) || rep.segments.length === 0) {
    fail(file, `representation ${id} has no segments`);
  }
  const segments: IndexedSegment[] = (rep.segments as RawSegment[]).map(
    (segment, i) => {
      if (
        typeof segment.number !== "number" ||
        typeof segment.path !== "string" ||
        typeof segment.bytes !== "number" ||
        !Number.isInteger(segment.bytes) ||
        segment.bytes <= 0 ||
        typeof segment.duration_seconds !== "number" ||
        !(segment.duration_seconds > 0)
      ) {
        fail(file, `representation ${id} segment ${i} is malformed`);
      }
      return {
        number: segment.number,
        path: segment.path,
        bytes: segment.bytes,
        durationMs: Math.round(segment.duration_seconds * 1000),
      };
    },
  );
  return {
    id,
    contentType,
    height: typeof height === "number" ? height : null,
    bitrateBps: Math.round(kbps * 1000),
    segments,
  };
}

/** Loads and validates <mediaDir>/<clipId>/segments.json and checks segment sizes. */
export async function loadClipIndex(
  mediaDir: string,
  clipId: string,
): Promise<ClipIndex> {
  if (!/^[A-Za-z0-9._-]+$/.test(clipId)) {
    throw new Error(`Invalid clip id "${clipId}"`);
  }
  const dir = path.join(mediaDir, clipId);
  const file = path.join(dir, "segments.json");
  const text = await readFile(file, "utf8").catch(() =>
    fail(file, "cannot read segments.json"),
  );
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    fail(file, "segments.json is not valid JSON");
  }
  const root = parsed as { schema_version?: unknown; representations?: unknown };
  if (root.schema_version !== 1) {
    fail(
      file,
      `unsupported segments.json schema_version ${String(root.schema_version)}`,
    );
  }
  if (!Array.isArray(root.representations)) {
    fail(file, "representations must be an array");
  }
  const reps = root.representations.map((rep) => parseRepresentation(file, rep));
  const video = new Map<string, IndexedRepresentation>();
  let audio: IndexedRepresentation | undefined;
  for (const rep of reps) {
    if (rep.contentType === "video") {
      video.set(rep.id, rep);
    } else if (!audio) {
      audio = rep;
    }
  }
  if (!audio) {
    fail(file, "no audio representation");
  }
  for (const rep of [...video.values(), audio]) {
    for (const segment of rep.segments) {
      const info = await stat(path.join(dir, segment.path)).catch(() => null);
      if (!info || info.size !== segment.bytes) {
        fail(
          file,
          `${segment.path} is missing or has the wrong size (index says ${segment.bytes})`,
        );
      }
    }
  }
  return {
    clipId,
    dir,
    segmentsSha256: createHash("sha256").update(text).digest("hex"),
    segmentsJsonBytes: Buffer.byteLength(text),
    video,
    audio,
  };
}
