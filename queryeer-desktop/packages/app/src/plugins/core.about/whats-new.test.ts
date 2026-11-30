import { afterEach, describe, expect, it, vi } from "vitest";
import type { PluginUpgradeReport } from "@queryeer/api/plugin/PluginInventory";
import { highlightsBetween, isUpgrade, latestHighlights, parseHighlights, updatedPlugins } from "./whats-new";
import { closeWhatsNew, deliverUpgradeReport, getWhatsNewState, openWhatsNew, resetWhatsNewForTests, settleWhatsNewDecision } from "./whats-new-service";

const changelog = [
  "# Queryeer Changelog",
  "",
  "## Unreleased",
  "",
  "### Features",
  "",
  "- Something not released",
  "",
  "## v0.26.0",
  "",
  "### Highlights",
  "",
  "- **Plugins update without a new Queryeer.**",
  "",
  "#### A smaller heading inside",
  "",
  "### Security",
  "",
  "- Signed catalog",
  "",
  "### Features",
  "",
  "- A commit",
  "",
  "## v0.25.0",
  "",
  "### Highlights",
  "",
  "- **Tools → Plugins is easier to read.**",
  "",
  "## v0.24.0",
  "",
  "### Features",
  "",
  "- No release notes",
  "",
  "## v0.23.0",
  "",
  "### Highlights",
  "",
  "- Old news",
  ""
].join("\r\n");

describe("parseHighlights", () => {
  it("takes each released version's Highlights, newest first, up to the next heading", () => {
    expect(parseHighlights(changelog)).toEqual([
      { version: "0.26.0", highlights: "- **Plugins update without a new Queryeer.**\n\n#### A smaller heading inside" },
      { version: "0.25.0", highlights: "- **Tools → Plugins is easier to read.**" },
      { version: "0.23.0", highlights: "- Old news" }
    ]);
  });

  it("picks the versions an upgrade brings, or the newest for Help → What's New", () => {
    const all = parseHighlights(changelog);
    expect(highlightsBetween(all, "0.23.0", "0.26.0").map((entry) => entry.version)).toEqual(["0.26.0", "0.25.0"]);
    expect(highlightsBetween(all, "0.25.0", "0.25.0")).toEqual([]);
    expect(latestHighlights(all, "0.25.0").map((entry) => entry.version)).toEqual(["0.25.0"]);
    expect(latestHighlights(all, "0.24.0").map((entry) => entry.version)).toEqual(["0.23.0"]);
    expect(parseHighlights("")).toEqual([]);
  });
});

describe("updatedPlugins and isUpgrade", () => {
  it("lists the bundled plugins installed or upgraded, by name", () => {
    expect(
      updatedPlugins(
        [
          { id: "com.queryeer.kafka", version: "0.2.0", previousVersion: "0.1.0", result: "upgraded" },
          { id: "com.queryeer.mongodb", version: "0.3.0", result: "installed" },
          { id: "com.queryeer.jdbc.sqlite", version: "0.1.0", previousVersion: "0.1.0", result: "unchanged" },
          { id: "com.queryeer.jdbc.mysql", version: "0.2.0", result: "failed", reason: "no space" }
        ],
        (id) => (id === "com.queryeer.kafka" ? "Kafka" : undefined)
      )
    ).toEqual([
      { id: "com.queryeer.mongodb", name: "com.queryeer.mongodb", version: "0.3.0" },
      { id: "com.queryeer.kafka", name: "Kafka", version: "0.2.0", previousVersion: "0.1.0" }
    ]);
  });

  it("counts only a newer version as an upgrade", () => {
    expect(isUpgrade("0.25.0", "0.26.0")).toBe(true);
    expect(isUpgrade(undefined, "0.26.0")).toBe(false);
    expect(isUpgrade("0.26.0", "0.26.0")).toBe(false);
    expect(isUpgrade("0.27.0", "0.26.0")).toBe(false);
  });
});

describe("the upgrade report and What's New", () => {
  const report: PluginUpgradeReport = { appVersion: "0.26.0", previousVersion: "0.25.0", plugins: [{ pluginId: "com.example.a", reason: "needs Queryeer 0.27" }] };
  const content = { currentVersion: "0.26.0", previousVersion: "0.25.0", versions: [], updatedPlugins: [] };

  afterEach(() => {
    resetWhatsNewForTests();
  });

  it("waits for the decision, then goes to the open dialog", async () => {
    const delivered = deliverUpgradeReport(report);
    const settled = vi.fn();
    void delivered.then(settled);
    await Promise.resolve();
    expect(settled).not.toHaveBeenCalled();

    openWhatsNew(content);
    settleWhatsNewDecision(true);
    expect(await delivered).toBe(true);
    expect(getWhatsNewState().attention).toEqual(report);
  });

  it("goes to its notification when What's New doesn't show, or was closed", async () => {
    settleWhatsNewDecision(false);
    expect(await deliverUpgradeReport(report)).toBe(false);

    resetWhatsNewForTests();
    openWhatsNew(content);
    settleWhatsNewDecision(true);
    // The first decision counts
    settleWhatsNewDecision(false);
    closeWhatsNew();
    expect(await deliverUpgradeReport(report)).toBe(false);
  });

  it("doesn't put the report in a What's New opened from the Help menu", async () => {
    // Shown after the upgrade, closed, and opened again from the Help menu
    openWhatsNew({ currentVersion: "0.26.0", versions: [], updatedPlugins: [] });
    settleWhatsNewDecision(true);
    expect(await deliverUpgradeReport(report)).toBe(false);
    expect(getWhatsNewState().attention).toBeUndefined();
  });
});
