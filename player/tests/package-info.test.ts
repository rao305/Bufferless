import { describe, expect, it } from "vitest";

import { PACKAGE_NAME, PACKAGE_VERSION } from "../src/index.js";

describe("player package identity", () => {
  it("exports the workspace package name", () => {
    expect(PACKAGE_NAME).toBe("@bufferless/player");
  });

  it("exports the current package version", () => {
    expect(PACKAGE_VERSION).toBe("0.0.0");
  });
});
