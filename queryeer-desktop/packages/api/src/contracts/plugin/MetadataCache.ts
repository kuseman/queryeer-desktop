import type { Disposable } from "../editor/EditorApi.js";

/**
 * A plugin's metadata cache (since 0.26.0): core keeps a plugin's metadata (databases, collections, fields...) fresh in
 * the background and on disk, from a crawler the plugin's backend registers with `context.metadataCache().register`.
 * The frontend reads it with `context.backend.invoke` and the `metadata.*` actions below, and hears about changes with
 * `context.metadataCache.onChanged`.
 */

/** A node of a plugin's metadata: structure only (names, kinds, types, counts), never data. */
export type MetadataNode = {
  /** Unique among its siblings, case-sensitive; any characters. */
  name: string;
  /** The plugin's own vocabulary: `database`, `collection`, `field`... */
  kind: string;
  /** Plain JSON values. */
  attributes: Record<string, unknown>;
  /** Filled up to the depth asked for. */
  children: MetadataNode[];
  /** Whether the node's children come from a crawl of their own, e.g. a collection's sampled fields. */
  crawlable: boolean;
};

export type MetadataLevelState = "fresh" | "due" | "crawling" | "failed" | "vaultLocked" | "unhealthy" | "paused";

/**
 * How a level's own last crawl went: never crawled, stored, failed (`lastError` says why), or needed the locked vault
 * (not a failure: it is crawled once the vault opens).
 */
export type MetadataCrawlOutcome = "none" | "succeeded" | "failed" | "vaultLocked";

/** One level of a connection's cache: the root (empty path) or the children of a crawlable node. Times are ISO-8601. */
export type MetadataLevelStatus = {
  connectionId: string;
  path: string[];
  /** Where it stands; the connection's state (paused, an unhealthy root) outranks the level's own. */
  state: MetadataLevelState;
  /** How the level's own last crawl went, whatever `state` says: whether it failed is read here. */
  lastCrawl: MetadataCrawlOutcome;
  lastSuccessAt: string | null;
  lastAttemptAt: string | null;
  lastFailureAt: string | null;
  nextDueAt: string | null;
  consecutiveFailures: number;
  /** 0 to 1, halving every 7 days without use. */
  usageScore: number;
  nodeCount: number;
  /** The last crawl returned more than the policy's node limit; only the first were kept. */
  truncated: boolean;
  /** Raised by each crawl that changed the stored nodes. */
  revision: number;
  lastError: string | null;
};

/** A stored level with its subtree to the depth asked for. After a failed refresh, the stored nodes with the failure in `status`. */
export type MetadataSnapshot = {
  nodes: MetadataNode[];
  revision: number;
  crawledAt: string | null;
  status: MetadataLevelStatus;
};

/** A node found by `metadata.find`, without its children. */
export type MetadataMatch = {
  path: string[];
  node: MetadataNode;
};

/** A change of a level, as `context.metadataCache.onChanged` gets it: a crawl started, finished or failed, or the connection was cleared, reset, paused or resumed. */
export type MetadataChangeEvent = {
  connectionId: string;
  /** The level; the root for a change of the whole connection (clear, reset). */
  path: string[];
  /** Whether the stored nodes at and below `path` may have changed: reload a view of this path or a deeper one. */
  nodesChanged: boolean;
  revision: number;
  status: MetadataLevelStatus;
};

/** `context.metadataCache`: the plugin's own cache's changes. Since 0.26.0; a plugin that also runs on older versions checks that it exists. */
export type PluginMetadataCache = {
  onChanged: (listener: (event: MetadataChangeEvent) => void) => Disposable;
};

/** The actions core registers for a plugin with a metadata cache; call them with `context.backend.invoke`. */
export const METADATA_ACTIONS = {
  snapshot: "metadata.snapshot",
  refresh: "metadata.refresh",
  usage: "metadata.usage",
  status: "metadata.status",
  find: "metadata.find"
} as const;

/**
 * How long to wait for a call that may crawl (`metadata.snapshot` with `crawlIfMissing`, `metadata.refresh` with
 * `wait`): the default crawl timeout (60 s) plus 15 s. Pass it as `{ timeoutMs: METADATA_CRAWL_WAIT_MS }`.
 */
export const METADATA_CRAWL_WAIT_MS = 75_000;

/** `metadata.snapshot`: the stored level, or nothing (`undefined` from `invoke`) when never crawled. With `crawlIfMissing`, a level never crawled is crawled first and gets a usage score (a first expand). */
export type MetadataSnapshotPayload = {
  connectionId: string;
  path?: string[];
  /** 1 (default) for only the level. */
  depth?: number;
  crawlIfMissing?: boolean;
};

/** `metadata.refresh`: crawls now; with `wait` resolves to the new snapshot, else to `undefined` at once. */
export type MetadataRefreshPayload = {
  connectionId: string;
  path?: string[];
  wait?: boolean;
};

/** `metadata.usage`: the user used this level, e.g. ran a query on the collection, so the background keeps it fresh. */
export type MetadataUsagePayload = {
  connectionId: string;
  path: string[];
};

/** `metadata.status`: the levels of one connection, or of every connection. */
export type MetadataStatusPayload = {
  connectionId?: string;
};

/** `metadata.find`: stored nodes by kind and name (case-insensitive), at any depth under `under`; shallower first, then by name. */
export type MetadataFindPayload = {
  connectionId: string;
  under?: string[];
  /** Any kind when empty. */
  kinds?: string[];
  name?: string;
  /** Whether `name` is a prefix (default) or the exact name. */
  prefix?: boolean;
  /** 100 by default, at most 1,000. */
  limit?: number;
};
