import { describe, expect, it } from "vitest";

import {
  BIG_BUCK_BUNNY,
  SINTEL,
  pageTitleForClip,
  selectClip,
} from "../src/catalog.js";

describe("clip selection and page title", () => {
  it("uses the default clip title when no clip is requested", () => {
    const clip = selectClip("");
    expect(clip).toBe(BIG_BUCK_BUNNY);
    expect(clip.title).toBe("Big Buck Bunny");
    expect(pageTitleForClip(clip)).toBe("Big Buck Bunny - Bufferless");
  });

  it("uses the Sintel title for ?clip=sintel", () => {
    const clip = selectClip("?clip=sintel&shadow=1");
    expect(clip).toBe(SINTEL);
    expect(clip.title).toBe("Sintel");
    expect(pageTitleForClip(clip)).toBe("Sintel - Bufferless");
  });

  it("falls back to the default clip title for an unknown clip", () => {
    expect(selectClip("?clip=unknown").title).toBe("Big Buck Bunny");
  });
});
