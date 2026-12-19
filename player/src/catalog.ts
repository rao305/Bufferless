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

export const DEFAULT_MEDIA_BASE_URL = "/media";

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
