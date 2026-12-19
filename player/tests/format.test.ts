import { describe, expect, it } from "vitest";

import {
  bufferedAhead,
  formatBitrate,
  formatBufferedSeconds,
  formatClock,
  formatQuality,
  UNKNOWN_QUALITY,
  type TimeRangesLike,
} from "../src/format.js";
import { BIG_BUCK_BUNNY, joinMediaUrl, resolveMediaBaseUrl } from "../src/catalog.js";

function ranges(list: Array<[number, number]>): TimeRangesLike {
  return {
    length: list.length,
    start: (i) => list[i]![0],
    end: (i) => list[i]![1],
  };
}

describe("quality formatting", () => {
  it("shows resolution and bitrate", () => {
    expect(formatQuality({ height: 480, bandwidth: 1371643 })).toBe(
      "480p \u00b7 1.4 Mbps",
    );
  });

  it("shows resolution only when bitrate is unknown", () => {
    expect(formatQuality({ height: 720 })).toBe("720p");
  });

  it("shows a dash when nothing is known", () => {
    expect(formatQuality(null)).toBe(UNKNOWN_QUALITY);
    expect(formatQuality({})).toBe(UNKNOWN_QUALITY);
    expect(formatQuality({ height: 0, bandwidth: 0 })).toBe(UNKNOWN_QUALITY);
  });

  it("formats bitrates in kbps or Mbps", () => {
    expect(formatBitrate(783032)).toBe("783 kbps");
    expect(formatBitrate(2728229)).toBe("2.7 Mbps");
  });
});

describe("buffer formatting", () => {
  it("measures seconds buffered ahead of the current time", () => {
    expect(bufferedAhead(ranges([[0, 12]]), 4)).toBeCloseTo(8);
  });

  it("uses the range that contains the current time", () => {
    expect(
      bufferedAhead(
        ranges([
          [0, 5],
          [20, 30],
        ]),
        22,
      ),
    ).toBeCloseTo(8);
  });

  it("returns zero when the current time is not buffered", () => {
    expect(bufferedAhead(ranges([[0, 5]]), 10)).toBe(0);
    expect(bufferedAhead(ranges([]), 0)).toBe(0);
  });

  it("formats buffered seconds with one decimal", () => {
    expect(formatBufferedSeconds(8.26)).toBe("8.3 s");
    expect(formatBufferedSeconds(0)).toBe("0.0 s");
    expect(formatBufferedSeconds(Number.NaN)).toBe("0.0 s");
  });

  it("formats the clock", () => {
    expect(formatClock(0)).toBe("0:00");
    expect(formatClock(65.9)).toBe("1:05");
    expect(formatClock(3725)).toBe("1:02:05");
    expect(formatClock(Number.NaN)).toBe("0:00");
  });
});

describe("media URLs", () => {
  it("defaults to /media", () => {
    expect(resolveMediaBaseUrl(undefined)).toBe("/media");
    expect(resolveMediaBaseUrl("  ")).toBe("/media");
  });

  it("uses a configured base URL", () => {
    expect(resolveMediaBaseUrl("https://media.example.com/v1/")).toBe(
      "https://media.example.com/v1/",
    );
  });

  it("joins the clip paths", () => {
    expect(joinMediaUrl("/media", BIG_BUCK_BUNNY.manifestPath)).toBe(
      "/media/big-buck-bunny/manifest.mpd",
    );
    expect(
      joinMediaUrl("https://media.example.com/v1/", BIG_BUCK_BUNNY.progressivePath),
    ).toBe("https://media.example.com/v1/big-buck-bunny/progressive.mp4");
  });
});
