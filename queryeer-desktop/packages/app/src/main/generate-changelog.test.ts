import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  compareVersions,
  mergeReleases,
  previousDesktopRelease,
  readReleaseNotes,
  releaseNameFromSubject,
  writeReleaseSection
} from "../../scripts/generate-changelog.mjs";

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

describe("generate-changelog releases", () => {
  it("takes a release whose tag the clone lacks from its release commit, newest first", () => {
    const releases = mergeReleases(
      [{ name: "v0.19.0", ref: "tag19" }, { name: "v0.9.0", ref: "tag9" }],
      [{ name: "v0.24.0", ref: "commit24" }, { name: "v0.19.0", ref: "commit19" }, { name: "v0.20.0", ref: "commit20" }]
    );
    // The tag wins over its release commit; 0.24 sorts above 0.9 by number, not as text
    expect(releases).toEqual([
      { name: "v0.24.0", ref: "commit24" },
      { name: "v0.20.0", ref: "commit20" },
      { name: "v0.19.0", ref: "tag19" },
      { name: "v0.9.0", ref: "tag9" }
    ]);
  });

  it("orders versions by number, with a prerelease before its release", () => {
    expect(compareVersions("v0.10.0", "v0.9.0")).toBeGreaterThan(0);
    expect(compareVersions("v1.0.0-beta.1", "v1.0.0")).toBeLessThan(0);
    expect(compareVersions("v1.0.0", "v1.0.0")).toBe(0);
  });
});

describe("generate-changelog libraries-only releases", () => {
  it("reads the version from a release commit, with or without the libraries-only mark", () => {
    expect(releaseNameFromSubject("release: v0.27.0")).toBe("v0.27.0");
    expect(releaseNameFromSubject("release: v0.28.0 (libraries only)")).toBe("v0.28.0");
    expect(releaseNameFromSubject("release: v0.28.0 and more")).toBeUndefined();
    expect(releaseNameFromSubject(undefined)).toBeUndefined();
  });

  it("starts a desktop release's notes after the previous desktop release, past a libraries-only one", () => {
    const releases = [
      { name: "v0.29.0", ref: "head" },
      { name: "v0.28.0", ref: "libs" },
      { name: "v0.27.0", ref: "desktop" }
    ];
    expect(previousDesktopRelease(releases, "head", (ref) => ref === "libs")).toBe("desktop");
    expect(previousDesktopRelease(releases, "head", () => false)).toBe("libs");
    expect(previousDesktopRelease([{ name: "v0.28.0", ref: "libs" }], "head", () => true)).toBe("");
  });
});
