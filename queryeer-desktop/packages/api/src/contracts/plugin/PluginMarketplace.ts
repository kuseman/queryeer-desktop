import type { PluginCategory } from "./PluginInventory.js";

/** A version of a plugin in the catalog. Since 0.26 */
export type MarketplacePluginVersion = {
  version: string;
  publishedAt?: string;
  /** Bytes of the ZIP, when the catalog says. */
  size?: number;
  releaseNotesUrl?: string;
};

/**
 * One plugin in the plugin catalog, compared with what is installed. Since 0.26
 *
 * - `installedVersion`: the installed version, when it is installed (not a developer folder).
 * - `available`: the newest version this Queryeer can use; left out when none can.
 * - `update`: `available`, when it is newer than the installed version.
 * - `unavailableReason`: why the newest stable version can't be used, when it isn't `available`.
 */
export type MarketplacePlugin = {
  id: string;
  name: string;
  description?: string;
  /** Known categories from the newest version's plugin.json, primary first. */
  categories: PluginCategory[];
  repository?: string;
  installedVersion?: string;
  available?: MarketplacePluginVersion;
  update?: MarketplacePluginVersion;
  unavailableReason?: string;
};

/** How an installed plugin compares with the plugin catalog; `reason` says why it isn't verified. Since 0.26 */
export type InstalledPluginVerification = {
  outcome: "verified" | "mismatch" | "unverified";
  reason?: string;
};

/**
 * What Queryeer knows from the plugin catalog. Since 0.26
 *
 * `catalog` is undefined until a catalog was read once; after that, a failed check keeps the last verified one and
 * says why in `error`.
 */
export type MarketplaceState = {
  catalogUrl: string;
  catalog?: {
    /** When this Queryeer last read it successfully. */
    fetchedAt: string;
    /** When the catalog was published. */
    generatedAt?: string;
    /** The key that signed it. */
    keyId: string;
    plugins: MarketplacePlugin[];
    /**
     * Each installed plugin compared with this catalog, by id, version and the sha256 of the ZIP it was installed from:
     * verified, a mismatch (the catalog has that version with other content), or unverified (the catalog doesn't have it,
     * e.g. a third-party plugin or a development build). A plugin without a recorded sha256 is left out. Since 0.26
     */
    installed?: Record<string, InstalledPluginVerification>;
  };
  /** Why the last check failed; cleared by the next one that succeeds. */
  error?: string;
  /** When the last check, successful or not, ran. */
  checkedAt?: string;
};
