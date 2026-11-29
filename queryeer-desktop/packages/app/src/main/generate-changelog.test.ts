import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readReleaseNotes, writeReleaseSection } from "../../scripts/generate-changelog.mjs";

describe("generate-changelog release notes", () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "queryeer-release-notes-"));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  const categories = (features: string[] = []) => new Map<string, string[]>([
    ["Features", features],
    ["Bug Fixes", []],
    ["Chores", []],
    ["Other Changes", []]
  ]);

  it("reads a release's notes by version, with or without the tag's v", () => {
    // With the byte order mark some editors write
    writeFileSync(join(dir, "0.25.0.md"), `${String.fromCharCode(0xfeff)}\n### Highlights\n\nPlugins have categories.\n\n`);
    expect(readReleaseNotes("0.25.0", dir)).toBe("### Highlights\n\nPlugins have categories.");
    expect(readReleaseNotes("v0.25.0", dir)).toBe("### Highlights\n\nPlugins have categories.");
    expect(readReleaseNotes("0.24.0", dir)).toBe("");
  });

  it("puts the notes above the commits", () => {
    const lines: string[] = [];
    writeReleaseSection(lines, "0.25.0", categories(["Plugins declare categories"]), "### Highlights\n\nText.");
    expect(lines.join("\n")).toBe("\n## 0.25.0\n\n### Highlights\n\nText.\n\n### Features\n\n- Plugins declare categories\n");
  });

  it("writes only the notes when a release has no commits, and the placeholder when it has neither", () => {
    const withNotes: string[] = [];
    writeReleaseSection(withNotes, "0.25.1", categories(), "Rebuilt with the newest plugins.");
    expect(withNotes.join("\n")).toBe("\n## 0.25.1\n\nRebuilt with the newest plugins.\n");

    const bare: string[] = [];
    writeReleaseSection(bare, "0.25.2", categories(), "");
    expect(bare.join("\n")).toBe("\n## 0.25.2\n\n- Release build\n");
  });
});
