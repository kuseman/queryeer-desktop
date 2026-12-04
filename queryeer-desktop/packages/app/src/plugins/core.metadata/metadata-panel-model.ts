import type { MetadataCacheChangedNotification, MetadataCacheEntry } from "@queryeer/api/backend/Types";
import type { MetadataLevelStatus } from "@queryeer/api/plugin/MetadataCache";

/** A plugin's cached connections, as the panel groups them. */
export type MetadataPluginGroup = {
  pluginId: string;
  pluginTitle: string;
  active: boolean;
  installed: boolean;
  connections: MetadataCacheEntry[];
};

export type MetadataPanelFilter = {
  /** Only connections with a failed level, and only those levels. */
  failuresOnly: boolean;
};

/** Paths as the panel shows them: `sales / orders`, and "(root)" for the root. */
export function formatPath(path: readonly string[]): string {
  return path.length === 0 ? "(root)" : path.join(" / ");
}

export function levelKey(path: readonly string[]): string {
  return JSON.stringify(path);
}

export function entryKey(entry: { pluginId: string; connectionId: string }): string {
  return `${entry.pluginId}\u0000${entry.connectionId}`;
}

function isFailure(level: MetadataLevelStatus): boolean {
  return level.state === "failed" || level.consecutiveFailures > 0;
}

/** The levels of a connection that failed their last crawl. */
export function failedLevelCount(entry: MetadataCacheEntry): number {
  return entry.levels.filter(isFailure).length;
}

/** The connections of a plugin with a failed level: the count on its tab. */
export function failingConnectionCount(group: MetadataPluginGroup): number {
  return group.connections.filter((entry) => failedLevelCount(entry) > 0).length;
}

/** The plugin whose tab is selected: the one chosen while it's listed, else the first. */
export function selectedGroup(groups: readonly MetadataPluginGroup[], pluginId: string | null): MetadataPluginGroup | undefined {
  return groups.find((group) => group.pluginId === pluginId) ?? groups[0];
}

/** Filters the entries and groups them by plugin, active plugins first, each sorted by title. */
export function groupEntries(entries: readonly MetadataCacheEntry[], filter: MetadataPanelFilter): MetadataPluginGroup[] {
  const groups = new Map<string, MetadataPluginGroup>();
  for (const entry of entries) {
    let levels = entry.levels;
    if (filter.failuresOnly) {
      levels = levels.filter(isFailure);
      if (levels.length === 0) {
        continue;
      }
    }
    const group = groups.get(entry.pluginId) ?? {
      pluginId: entry.pluginId,
      pluginTitle: entry.pluginTitle,
      active: entry.active,
      installed: entry.installed,
      connections: []
    };
    group.connections.push(levels === entry.levels ? entry : { ...entry, levels });
    groups.set(entry.pluginId, group);
  }
  const byTitle = (a: { title: string }, b: { title: string }) => a.title.localeCompare(b.title, undefined, { sensitivity: "base" });
  return [...groups.values()]
    .map((group) => ({
      ...group,
      connections: [...group.connections].sort((a, b) => byTitle({ title: a.connectionTitle }, { title: b.connectionTitle }))
    }))
    .sort((a, b) => (a.active === b.active ? byTitle({ title: a.pluginTitle }, { title: b.pluginTitle }) : a.active ? -1 : 1));
}

/**
 * Applies a change to the listed entries: the level's status is replaced, or added when it's new. Returns null when
 * the change can't be applied here (an unknown connection, or a change of the whole connection such as a clear or a
 * pause), so the caller reloads the list.
 */
export function applyChange(entries: readonly MetadataCacheEntry[], change: MetadataCacheChangedNotification): MetadataCacheEntry[] | null {
  const index = entries.findIndex((entry) => entry.pluginId === change.pluginId && entry.connectionId === change.connectionId);
  if (index < 0) {
    return null;
  }
  const entry = entries[index]!;
  // A root change may be a clear or a reset (every level changes, levels below may be gone) or a pause or resume (the connection's flag)
  if (change.path.length === 0) {
    const pauseChanged = change.status.state !== "crawling" && (change.status.state === "paused") !== entry.paused;
    if (change.nodesChanged || pauseChanged) {
      return null;
    }
  }
  // A crawl that changed a level may have removed nodes, and with them the levels below: reload when any are listed
  if (change.nodesChanged && entry.levels.some((level) => isBelow(level.path, change.path))) {
    return null;
  }
  const key = levelKey(change.path);
  const levelIndex = entry.levels.findIndex((level) => levelKey(level.path) === key);
  const levels =
    levelIndex >= 0
      ? entry.levels.map((level, i) => (i === levelIndex ? change.status : level))
      : [...entry.levels, change.status];
  const next = [...entries];
  next[index] = { ...entry, levels };
  return next;
}

/** Whether `path` is strictly below `parent`. */
function isBelow(path: readonly string[], parent: readonly string[]): boolean {
  return path.length > parent.length && parent.every((name, i) => path[i] === name);
}

/** "3 min ago", "in 2 h": short, for the table. */
export function formatRelative(iso: string | null, now: number): string {
  if (iso === null) {
    return "–";
  }
  const time = Date.parse(iso);
  if (Number.isNaN(time)) {
    return "–";
  }
  const seconds = Math.round((time - now) / 1000);
  const absolute = Math.abs(seconds);
  let amount: string;
  if (absolute < 60) {
    amount = `${absolute} s`;
  } else if (absolute < 3600) {
    amount = `${Math.round(absolute / 60)} min`;
  } else if (absolute < 86_400) {
    amount = `${Math.round(absolute / 3600)} h`;
  } else {
    amount = `${Math.round(absolute / 86_400)} d`;
  }
  return seconds >= 0 ? `in ${amount}` : `${amount} ago`;
}

export const STATE_LABELS: Record<MetadataLevelStatus["state"], string> = {
  fresh: "Fresh",
  due: "Due",
  crawling: "Crawling",
  failed: "Failed",
  vaultLocked: "Vault locked",
  unhealthy: "Unhealthy",
  paused: "Paused"
};

/** A cache's size on disk: "–" without a file, else B, KB, MB or GB. */
export function formatDiskSize(bytes: number): string {
  if (bytes <= 0) {
    return "–";
  }
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  const units = ["KB", "MB", "GB"];
  let value = bytes / 1024;
  let unit = 0;
  // Rounded before moving up a unit, so 1023.6 KB shows as 1.0 MB, not 1024 KB
  while (Math.round(value) >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  const oneDecimal = value.toFixed(1);
  return `${Number(oneDecimal) < 10 ? oneDecimal : Math.round(value)} ${units[unit]}`;
}

/** The disk size of connections' caches together. */
export function totalDiskBytes(entries: readonly MetadataCacheEntry[]): number {
  return entries.reduce((sum, entry) => sum + entry.diskBytes, 0);
}

/** Usage as the panel shows it: hot, warm, cold, or nothing for an unused level. */
export function usageLabel(score: number): string {
  if (score >= 0.8) {
    return "hot";
  }
  if (score >= 0.5) {
    return "warm";
  }
  return score > 0 ? "cold" : "–";
}
