import { createHash } from "node:crypto";
import { join } from "node:path";

export function defaultPluginsDirPath(appDir: string): string {
  return join(appDir, "plugins");
}

/** Where the backend keeps plugins' metadata caches, unless `queryeer.metadataCache.dir` moves them. */
export function defaultMetadataCacheDirPath(appDir: string): string {
  return join(appDir, "metadata-cache");
}

/** Plugin ids the backend uses as folder names as they are; in step with MetadataCacheService.PLAIN_ID. */
const PLAIN_PLUGIN_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;

/**
 * The folder of a plugin's metadata cache, named as the backend names it (MetadataCacheService.pluginDirectory): the
 * plugin's id, or for an id that isn't plain its SHA-256 in hex.
 */
export function metadataCacheFolderPath(metadataCacheDir: string, pluginId: string): string {
  return join(metadataCacheDir, PLAIN_PLUGIN_ID.test(pluginId) ? pluginId : createHash("sha256").update(pluginId, "utf8").digest("hex"));
}
