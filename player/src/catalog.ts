export interface CatalogClip {
  id: string;
  title: string;
  manifestPath: string;
  progressivePath: string;
  progressiveHeight: number;
  attribution: string;
  license: string;
}

export const BIG_BUCK_BUNNY: CatalogClip = {
  id: "big-buck-bunny",
  title: "Big Buck Bunny",
  manifestPath: "big-buck-bunny/manifest.mpd",
  progressivePath: "big-buck-bunny/progressive.mp4",
  progressiveHeight: 720,
  attribution: "(c) copyright 2008, Blender Foundation / www.bigbuckbunny.org",
  license: "CC BY 3.0",
};

export const SINTEL: CatalogClip = {
  id: "sintel",
  title: "Sintel",
  manifestPath: "sintel/manifest.mpd",
  progressivePath: "sintel/progressive.mp4",
  progressiveHeight: 720,
  attribution: "(c) copyright Blender Foundation | durian.blender.org",
  license: "CC BY 3.0",
};

export const CATALOG_CLIPS: Record<string, CatalogClip> = {
  [BIG_BUCK_BUNNY.id]: BIG_BUCK_BUNNY,
  [SINTEL.id]: SINTEL,
};

export const DEFAULT_MEDIA_BASE_URL = "/media";

export function selectClip(search: string): CatalogClip {
  const raw = new URLSearchParams(search).get("clip");
  if (!raw) {
    return BIG_BUCK_BUNNY;
  }
  return CATALOG_CLIPS[raw.trim().toLowerCase()] ?? BIG_BUCK_BUNNY;
}

/** Browser tab title for a catalog clip, e.g. "Sintel - Bufferless". */
export function pageTitleForClip(clip: CatalogClip): string {
  return clip.title + " - Bufferless";
}

export function joinMediaUrl(baseUrl: string, path: string): string {
  const base = baseUrl.replace(/\/+$/, "");
  const rest = path.replace(/^\/+/, "");
  return base + "/" + rest;
}

export function resolveMediaBaseUrl(value: string | undefined): string {
  if (typeof value === "string" && value.trim() !== "") {
    return value.trim();
  }
  return DEFAULT_MEDIA_BASE_URL;
}
