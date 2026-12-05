import { describe, expect, it } from "vitest";
import type { MetadataCacheChangedNotification, MetadataCacheEntry } from "@queryeer/api/backend/Types";
import type { MetadataLevelStatus } from "@queryeer/api/plugin/MetadataCache";
import { applyChange, failedLevelCount, failingConnectionCount, formatDiskSize, formatPath, formatRelative, groupEntries, selectedGroup, totalDiskBytes, usageLabel } from "./metadata-panel-model";

function level(path: string[], overrides: Partial<MetadataLevelStatus> = {}): MetadataLevelStatus {
  return {
    connectionId: "c1",
    path,
    state: "fresh",
    lastCrawl: "succeeded",
    lastSuccessAt: "2026-12-01T10:00:00Z",
    lastAttemptAt: "2026-12-01T10:00:00Z",
    lastFailureAt: null,
    nextDueAt: "2026-12-01T10:02:00Z",
    consecutiveFailures: 0,
    usageScore: 0,
    nodeCount: 3,
    truncated: false,
    revision: 1,
    lastError: null,
    ...overrides
  };
}

function entry(overrides: Partial<MetadataCacheEntry> = {}): MetadataCacheEntry {
  return {
    pluginId: "queryeer.mongodb",
    pluginTitle: "MongoDB",
    active: true,
    installed: true,
    connectionId: "c1",
    connectionTitle: "Local",
    paused: false,
    notResponding: false,
    diskBytes: 40_960,
    levels: [level([]), level(["sales", "orders"], { usageScore: 0.6 })],
    ...overrides
  };
}

function change(overrides: Partial<MetadataCacheChangedNotification> = {}): MetadataCacheChangedNotification {
  const status = overrides.status ?? level(["sales", "orders"], { state: "crawling" });
  return { pluginId: "queryeer.mongodb", connectionId: "c1", path: status.path, nodesChanged: false, revision: status.revision, status, ...overrides };
}

describe("metadata panel model", () => {
  it("groups by plugin with active plugins first and connections by title", () => {
    const groups = groupEntries(
      [
        entry({ pluginId: "old.plugin", pluginTitle: "Old", active: false, installed: false }),
        entry({ connectionId: "c2", connectionTitle: "Prod" }),
        entry({ connectionTitle: "Local" }),
        entry({ pluginId: "queryeer.kafka", pluginTitle: "Kafka" })
      ],
      { failuresOnly: false }
    );
    expect(groups.map((group) => group.pluginTitle)).toEqual(["Kafka", "MongoDB", "Old"]);
    expect(groups[1]!.connections.map((connection) => connection.connectionTitle)).toEqual(["Local", "Prod"]);
  });

  it("filters to failures only, and counts the failing connections for a plugin's tab", () => {
    const entries = [entry(), entry({ connectionId: "c2", connectionTitle: "Prod", levels: [level([]), level(["hr"], { state: "failed", consecutiveFailures: 2 })] })];
    const failures = groupEntries(entries, { failuresOnly: true })[0]!.connections;
    expect(failures.map((c) => [c.connectionId, c.levels.length])).toEqual([["c2", 1]]);
    const all = groupEntries(entries, { failuresOnly: false })[0]!;
    expect(failingConnectionCount(all)).toBe(1);
    expect(all.connections.map(failedLevelCount)).toEqual([0, 1]);
  });

  it("selects the chosen plugin's tab while it's listed, else the first", () => {
    const groups = groupEntries([entry(), entry({ pluginId: "queryeer.kafka", pluginTitle: "Kafka" })], { failuresOnly: false });
    expect(selectedGroup(groups, "queryeer.mongodb")?.pluginTitle).toBe("MongoDB");
    expect(selectedGroup(groups, "gone.plugin")?.pluginTitle).toBe("Kafka");
    expect(selectedGroup(groups, null)?.pluginTitle).toBe("Kafka");
    expect(selectedGroup([], null)).toBeUndefined();
  });

  it("patches a level from a change, adds a new level, and asks for a reload for an unknown connection or a root reset", () => {
    const entries = [entry()];
    const patched = applyChange(entries, change());
    expect(patched![0]!.levels[1]!.state).toBe("crawling");

    const added = applyChange(entries, change({ status: level(["hr"]) }));
    expect(added![0]!.levels.map((l) => formatPath(l.path))).toEqual(["(root)", "sales / orders", "hr"]);

    expect(applyChange(entries, change({ connectionId: "other" }))).toBeNull();
    expect(applyChange(entries, change({ status: level([]), nodesChanged: true }))).toBeNull();
    // A root crawl that changed nothing patches in place; a pause reloads
    expect(applyChange(entries, change({ status: level([], { state: "crawling" }) }))).not.toBeNull();
    expect(applyChange(entries, change({ status: level([], { state: "paused" }) }))).toBeNull();
  });

  it("reloads when a level whose nodes changed has deeper levels listed, which may be gone", () => {
    const entries = [entry({ levels: [level([]), level(["sales"]), level(["sales", "orders"])] })];
    expect(applyChange(entries, change({ status: level(["sales"]), nodesChanged: true }))).toBeNull();
    expect(applyChange(entries, change({ status: level(["sales"]), nodesChanged: false }))).not.toBeNull();
    expect(applyChange(entries, change({ status: level(["sales", "orders"]), nodesChanged: true }))).not.toBeNull();
  });

  it("formats times relative to now, and usage", () => {
    const now = Date.parse("2026-12-01T10:00:00Z");
    expect(formatRelative("2026-12-01T09:57:00Z", now)).toBe("3 min ago");
    expect(formatRelative("2026-12-01T12:00:00Z", now)).toBe("in 2 h");
    expect(formatRelative(null, now)).toBe("–");
    expect(usageLabel(0.9)).toBe("hot");
    expect(usageLabel(0.3)).toBe("cold");
    expect(usageLabel(0)).toBe("–");
  });

  it("formats disk sizes and adds them up", () => {
    expect(formatDiskSize(0)).toBe("–");
    expect(formatDiskSize(512)).toBe("512 B");
    expect(formatDiskSize(40_960)).toBe("40 KB");
    expect(formatDiskSize(5 * 1024 * 1024 + 300 * 1024)).toBe("5.3 MB");
    expect(formatDiskSize(3 * 1024 * 1024 * 1024)).toBe("3.0 GB");
    expect(formatDiskSize(1023.6 * 1024), "rounded before the unit is picked").toBe("1.0 MB");
    expect(formatDiskSize(9.96 * 1024)).toBe("10 KB");
    expect(totalDiskBytes([entry(), entry({ connectionId: "c2", diskBytes: 1024 })])).toBe(41_984);
  });
});
