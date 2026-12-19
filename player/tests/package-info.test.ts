import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const playerDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

describe("dash.js version pin", () => {
  it("pins dashjs to exactly 5.3.0 in package.json", () => {
    const pkg = JSON.parse(
      readFileSync(path.join(playerDir, "package.json"), "utf8"),
    ) as {
      dependencies: Record<string, string>;
    };
    expect(pkg.dependencies.dashjs).toBe("5.3.0");
  });

  it("resolves dashjs 5.3.0 from the lockfile", () => {
    const lock = readFileSync(path.join(playerDir, "..", "pnpm-lock.yaml"), "utf8");
    const versions = [...lock.matchAll(/^\s+dashjs@([^\s:(]+)/gm)].map((m) => m[1]);
    expect(versions.length).toBeGreaterThan(0);
    expect(new Set(versions)).toEqual(new Set(["5.3.0"]));
  });

  it("installs dashjs 5.3.0", async () => {
    const installed = JSON.parse(
      readFileSync(
        path.join(playerDir, "node_modules", "dashjs", "package.json"),
        "utf8",
      ),
    ) as { version: string };
    expect(installed.version).toBe("5.3.0");
  });
});
