export type ManagedPluginSourceType = "folder" | "zip";

export type ManagedPluginRuntimeStatus = "available" | "missing" | "invalid";

/**
 * What a plugin is, from `categories` in its plugin.json; the first is its primary category. Since 0.25. A reader shows
 * a category it doesn't know, or a plugin without any, as Other.
 */
export type PluginCategory = "queryengine" | "jdbc-dialect" | "payloadbuilder-catalog" | "output" | "editor" | "tool" | "theme";

export const PLUGIN_CATEGORIES: readonly PluginCategory[] = ["queryengine", "jdbc-dialect", "payloadbuilder-catalog", "output", "editor", "tool", "theme"];

/** The known categories in a plugin.json's `categories`, in its order, without duplicates; others are left out. */
export function parsePluginCategories(value: unknown): PluginCategory[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const known = value.filter((item): item is PluginCategory => (PLUGIN_CATEGORIES as readonly unknown[]).includes(item));
  return [...new Set(known)];
}

/** Where an installed plugin came from: shipped with Queryeer, or installed by the user. Since 0.25 */
export type ManagedPluginOrigin = "bundled" | "installed";

export type ManagedPluginInventoryEntry = {
  id: string;
  name: string;
  version: string;
  /** From plugin.json. Since 0.25 */
  description?: string;
  /** Known categories from plugin.json, primary first; empty when it declares none. Since 0.25 */
  categories?: PluginCategory[];
  /** Since 0.25 */
  origin?: ManagedPluginOrigin;
  enabled: boolean;
  sourcePath: string;
  sourceType: ManagedPluginSourceType;
  status: ManagedPluginRuntimeStatus;
  hasFrontend: boolean;
  hasBackend: boolean;
  lastError?: string;
  restartRequired?: boolean;
  uninstallPending?: boolean;
  integrity?: {
    algorithm: "sha256";
    archiveHash: string;
    installedAt: string;
  };
  installSourcePath?: string;
};

export type ManagedPluginInventory = {
  pluginsDir: string;
  lockfilePath: string;
  safeMode: boolean;
  plugins: ManagedPluginInventoryEntry[];
  /** Developer plugin folders, when `QUERYEER_DEV_PLUGINS` lists any. */
  developmentPlugins?: DevelopmentPluginEntry[];
};

/**
 * A plugin loaded in place from a developer folder listed in the `QUERYEER_DEV_PLUGINS` environment variable. Not
 * installed and not in the lockfile: always enabled, and it replaces an installed plugin with the same id.
 */
export type DevelopmentPluginEntry = {
  id: string;
  name: string;
  version: string;
  /** Since 0.25 */
  description?: string;
  /** Since 0.25 */
  categories?: PluginCategory[];
  sourcePath: string;
  hasFrontend: boolean;
  hasBackend: boolean;
  /** Why the folder can't be loaded. */
  error?: string;
};

export type ManagedPluginSetEnabledResult = {
  accepted: boolean;
  restartRequired: boolean;
  plugin?: ManagedPluginInventoryEntry;
  reason?: string;
};

export type ManagedPluginInstallResult = {
  accepted: boolean;
  restartRequired: boolean;
  plugin?: ManagedPluginInventoryEntry;
  reason?: string;
  /** How a ZIP installed by hand compares with the signed plugin catalog. Since 0.26 */
  verification?: PluginZipVerification;
  /**
   * Not installed because the ZIP is unverified: once the user confirmed it, having been shown `verification`, install it
   * again with `confirmedSha256` set to `verification.sha256`. Since 0.26
   */
  confirmationRequired?: boolean;
};

/**
 * A plugin ZIP compared with the signed plugin catalog, by its plugin.json id and version and its sha256. Since 0.26
 *
 * - `verified`: the catalog has this id and version with this sha256.
 * - `mismatch`: the catalog has this id and version with another sha256, or this plugin under an id spelled
 *   differently (case, spaces): the file was changed. Never installed.
 * - `unverified`: not in the catalog (a third-party plugin, a development build), or the catalog can't be read;
 *   `reason` says which. Installed only after the user confirms.
 */
export type PluginZipVerification = {
  outcome: "verified" | "mismatch" | "unverified";
  pluginId: string;
  version: string;
  sha256: string;
  reason?: string;
};

export type ManagedPluginUninstallResult = {
  accepted: boolean;
  restartRequired: boolean;
  removedPluginId?: string;
  reason?: string;
};

/** What a start did with one plugin the release bundles. Since 0.26 (the app's own type since 0.24) */
export type BundledPluginOutcome = {
  id: string;
  version: string;
  /** The version installed before, when there was one. */
  previousVersion?: string;
  /** `pending`: its files were in use, so it is installed on the next start. */
  result: "installed" | "upgraded" | "unchanged" | "uninstalled-by-user" | "pending" | "failed";
  /** Why it was left unchanged or failed. */
  reason?: string;
};

/** What a start observed for one plugin: whether each half loaded, and why not. A half that wasn't seen is left out. */
export type ObservedPluginLoad = {
  pluginId: string;
  frontend?: { loaded: boolean; reason?: string };
  backend?: { loaded: boolean; reason?: string };
};

/**
 * The installed plugins that don't load on the first start of a new Queryeer version but did on the version before
 * (or that the new version bundled), and the bundled plugins it couldn't install. Since 0.24
 */
export type PluginUpgradeReport = {
  appVersion: string;
  /** Undefined when the version before didn't record which plugins loaded (before 0.24). */
  previousVersion?: string;
  plugins: { pluginId: string; name?: string; reason: string }[];
};
