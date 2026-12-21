/**
 * The plugin catalog in the app (#239): reads the signed catalog, compares it with the installed plugins, and installs
 * or updates a plugin from it. The renderer decides when to check (`core.marketplace`); this only fetches when asked,
 * and not more often than `minCheckIntervalMs` unless forced.
 *
 * Trust: the catalog is used only when `list.json.sig` verifies with a key Queryeer ships (catalog-signature.ts), and
 * each ZIP only when it matches the catalog's sha256 and size. The last verified catalog is cached, verified again when
 * read, and never replaced by an older one (`generatedAt`, part of the signed bytes), so an old catalog served again
 * can't hide updates.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  parsePluginCategories,
  type ManagedPluginInstallResult,
  type ManagedPluginInventory,
  type PluginZipVerification
} from "@queryeer/api/plugin/PluginInventory.js";
import type {
  InstalledPluginVerification,
  MarketplacePlugin,
  MarketplacePluginVersion,
  MarketplaceState
} from "@queryeer/api/plugin/PluginMarketplace.js";
import {
  checkCatalogFormat,
  javaFeatureVersion,
  isNewerVersion,
  newestCompatibleVersion,
  newestFirst,
  type CatalogPlugin,
  type CatalogTarget,
  type CatalogVersion,
  type DependencyVersionOf,
  type PluginCatalog
} from "./catalog-compatibility.js";
import { TRUSTED_CATALOG_KEYS, verifyCatalogSignature, type TrustedCatalogKey } from "./catalog-signature.js";
import { loadZip, readZipFile, readZipManifest } from "./safe-zip.js";

/** The most a download may be: the catalog, its signature, and a ZIP whose catalog entry has no size. */
export const CATALOG_MAX_BYTES = 16 * 1024 * 1024;
export const SIGNATURE_MAX_BYTES = 4 * 1024;
export const ZIP_MAX_BYTES = 512 * 1024 * 1024;
const CATALOG_TIMEOUT_MS = 60_000;
const ZIP_TIMEOUT_MS = 5 * 60_000;
const DEFAULT_MIN_CHECK_INTERVAL_MS = 60 * 60_000;
const ERROR_RETRY_MS = 60_000;

const CATALOG_FILE = "list.json";
const SIGNATURE_FILE = "list.json.sig";
const META_FILE = "meta.json";
const DOWNLOADS_DIR = "downloads";

export type MarketplaceFetch = (url: string, init: { signal: AbortSignal }) => Promise<Response>;

export type MarketplaceServiceOptions = {
  /** An https URL; a file: URL or a path reads a local catalog, e.g. a test catalog in a development run. */
  catalogUrl: string;
  /** Where the last verified catalog and downloads go. */
  cacheDir: string;
  appVersion: string;
  /** The backend's Java feature version; undefined when unknown, then `backend.minJavaVersion` isn't checked. */
  javaFeatureVersion: () => number | undefined;
  inventory: {
    getInventory: () => Promise<ManagedPluginInventory>;
    installFromZip: (zipFilePath: string, options: { sourceUrl?: string }) => Promise<ManagedPluginInstallResult>;
  };
  /** Electron's `net.fetch` in the app, so the system proxy and certificates apply. */
  fetch?: MarketplaceFetch;
  trustedKeys?: readonly TrustedCatalogKey[];
  now?: () => Date;
  /** A check this soon after a successful one is answered from the cache, unless forced. */
  minCheckIntervalMs?: number;
};

type VerifiedCatalog = { catalog: PluginCatalog; keyId: string; fetchedAt: string };

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

/** Where the catalog's signature is: list.json.sig next to it. */
export function signatureUrl(catalogUrl: string): string {
  if (/^(https?|file):/i.test(catalogUrl)) {
    const url = new URL(catalogUrl);
    url.pathname += ".sig";
    return url.href;
  }
  return `${catalogUrl}.sig`;
}

/**
 * The bytes at an https URL, a file: URL or a path, at most `maxBytes`. http is refused, and so is a redirect away from
 * https. Not retried: a failed check keeps the cached catalog, and the next check tries again.
 */
async function readBytes(fetchFn: MarketplaceFetch, source: string, maxBytes: number, timeoutMs: number): Promise<Buffer> {
  const tooLarge = `it is larger than ${maxBytes} bytes`;
  if (/^http:\/\//i.test(source)) {
    throw new Error(`Can't download ${source}: only https URLs are read`);
  }
  if (!/^https:\/\//i.test(source)) {
    const path = /^file:/i.test(source) ? fileURLToPath(source) : source;
    if (statSync(path).size > maxBytes) {
      throw new Error(`Can't read ${source}: ${tooLarge}`);
    }
    return readFileSync(path);
  }
  let response: Response;
  try {
    response = await fetchFn(source, { signal: AbortSignal.timeout(timeoutMs) });
  } catch (error) {
    throw new Error(`Can't download ${source}: ${message(error)}`);
  }
  const fail = async (reason: string): Promise<never> => {
    await response.body?.cancel().catch(() => undefined);
    throw new Error(`Can't download ${source}: ${reason}`);
  };
  if (response.url && !response.url.startsWith("https:")) {
    return fail(`it redirects to ${response.url}, which isn't https`);
  }
  if (!response.ok) {
    return fail(`${response.status} ${response.statusText}`.trim());
  }
  if (Number(response.headers.get("content-length") ?? 0) > maxBytes) {
    return fail(tooLarge);
  }
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    const reader = response.body?.getReader();
    while (reader) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      length += value.length;
      if (length > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw new Error(tooLarge);
      }
      chunks.push(value);
    }
  } catch (error) {
    throw new Error(`Can't download ${source}: ${message(error)}`);
  }
  return Buffer.concat(chunks);
}

function publishedAt(catalog: PluginCatalog): number | undefined {
  const time = catalog.generatedAt ? Date.parse(catalog.generatedAt) : Number.NaN;
  return Number.isNaN(time) ? undefined : time;
}

function versionInfo(entry: CatalogVersion): MarketplacePluginVersion {
  return {
    version: entry.version,
    ...(entry.publishedAt ? { publishedAt: entry.publishedAt } : {}),
    ...(typeof entry.size === "number" ? { size: entry.size } : {}),
    ...(entry.releaseNotesUrl ? { releaseNotesUrl: entry.releaseNotesUrl } : {})
  };
}

export class MarketplaceService {
  private readonly fetchFn: MarketplaceFetch;
  private readonly trustedKeys: readonly TrustedCatalogKey[];
  private readonly now: () => Date;
  private readonly minCheckIntervalMs: number;
  private verified: VerifiedCatalog | undefined;
  private cacheLoaded = false;
  private error: string | undefined;
  private checkedAt: string | undefined;
  private checking: Promise<void> | undefined;
  private installing: Promise<unknown> = Promise.resolve();

  public constructor(private readonly options: MarketplaceServiceOptions) {
    this.fetchFn = options.fetch ?? ((url, init) => fetch(url, init));
    this.trustedKeys = options.trustedKeys ?? TRUSTED_CATALOG_KEYS;
    this.now = options.now ?? (() => new Date());
    this.minCheckIntervalMs = options.minCheckIntervalMs ?? DEFAULT_MIN_CHECK_INTERVAL_MS;
  }

  public async getState(): Promise<MarketplaceState> {
    this.loadCache();
    const state: MarketplaceState = {
      catalogUrl: this.options.catalogUrl,
      ...(this.error ? { error: this.error } : {}),
      ...(this.checkedAt ? { checkedAt: this.checkedAt } : {})
    };
    if (this.verified) {
      const { catalog, keyId, fetchedAt } = this.verified;
      const inventory = await this.options.inventory.getInventory();
      state.catalog = {
        fetchedAt,
        ...(catalog.generatedAt ? { generatedAt: catalog.generatedAt } : {}),
        keyId,
        plugins: this.describe(catalog, inventory),
        installed: verifyInstalled(catalog, inventory)
      };
    }
    return state;
  }

  /** Reads the catalog again, unless the last successful read is recent and `force` isn't set. */
  public async check(options: { force?: boolean } = {}): Promise<MarketplaceState> {
    this.loadCache();
    const now = this.now().getTime();
    const recent = this.verified && now - Date.parse(this.verified.fetchedAt) < this.minCheckIntervalMs;
    // After a failed check, tried again on the next one, but not more than once a minute
    const retry = this.error !== undefined && (!this.checkedAt || now - Date.parse(this.checkedAt) >= ERROR_RETRY_MS);
    if (options.force || !recent || retry) {
      this.checking ??= this.read().finally(() => {
        this.checking = undefined;
      });
      await this.checking;
    }
    return this.getState();
  }

  /**
   * Compares a plugin ZIP installed by hand with the signed catalog, by its plugin.json id and version and its sha256
   * (queryeer-desktop-plugins specs/catalog-signing.md, "Installing a ZIP by hand"). The catalog is read as `check` reads
   * it, so the one cached within the hour, or the last verified one when it can't be read. Undefined when the ZIP or its
   * plugin.json can't be read: installing it says why.
   */
  public async verifyZip(zipFilePath: string): Promise<PluginZipVerification | undefined> {
    let bytes: Buffer;
    let manifest: { id?: unknown; version?: unknown } | undefined;
    try {
      const zip = await readZipFile(zipFilePath);
      bytes = zip.bytes;
      const text = await readZipManifest(zip.archive, "plugin.json");
      manifest = text !== undefined ? (JSON.parse(text) as { id?: unknown; version?: unknown }) : undefined;
    } catch {
      return undefined;
    }
    if (typeof manifest?.id !== "string" || typeof manifest.version !== "string") {
      return undefined;
    }
    const base = { pluginId: manifest.id, version: manifest.version, sha256: sha256(bytes) };
    await this.check();
    if (!this.verified) {
      return { ...base, outcome: "unverified", reason: `The plugin catalog can't be read${this.error ? `: ${this.error}` : ""}` };
    }
    return { ...base, ...compareWithCatalog(this.verified.catalog, base) };
  }

  /** Installs the newest version of the plugin this Queryeer can use, or updates the installed one to it. */
  public install(pluginId: string): Promise<ManagedPluginInstallResult> {
    const run = this.installing.then(() => this.installNow(pluginId));
    this.installing = run.catch(() => undefined);
    return run;
  }

  private async installNow(pluginId: string): Promise<ManagedPluginInstallResult> {
    const refused = (reason: string): ManagedPluginInstallResult => ({ accepted: false, restartRequired: false, reason });
    if (!this.verified) {
      await this.check();
    }
    if (!this.verified) {
      return refused(`The plugin catalog can't be read${this.error ? `: ${this.error}` : ""}`);
    }
    const plugin = this.verified.catalog.plugins.find((candidate) => candidate.id === pluginId);
    if (!plugin) {
      return refused(`${pluginId} isn't in the plugin catalog`);
    }
    const inventory = await this.options.inventory.getInventory();
    const { newest, passedOver } = newestCompatibleVersion(plugin, this.target(), this.dependencyVersionOf(inventory));
    if (!newest) {
      return refused(`No version of ${pluginId} can be used${passedOver[0] ? `: ${passedOver[0].version} ${passedOver[0].reason}` : ""}`);
    }
    const installed = installedVersions(inventory).get(pluginId);
    if (installed && !isNewerVersion(newest.version, installed)) {
      return refused(`${pluginId} ${installed} is installed, and the catalog has nothing newer this Queryeer can use`);
    }

    const downloadsDir = join(this.options.cacheDir, DOWNLOADS_DIR);
    const zipPath = join(downloadsDir, `${pluginId}-${newest.version}-${Date.now()}.zip`);
    try {
      const bytes = await readBytes(this.fetchFn, newest.url, typeof newest.size === "number" ? newest.size : ZIP_MAX_BYTES, ZIP_TIMEOUT_MS);
      const actual = sha256(bytes);
      if (actual !== newest.sha256?.toLowerCase()) {
        return refused(`The download of ${pluginId} ${newest.version} doesn't match the catalog's sha256`);
      }
      if (typeof newest.size === "number" && bytes.length !== newest.size) {
        return refused(`The download of ${pluginId} ${newest.version} is ${bytes.length} bytes, the catalog says ${newest.size}`);
      }
      // The sha256 ties the ZIP to the catalog entry; this ties it to the plugin asked for, so a wrong entry never
      // replaces another plugin
      const manifestText = await readZipManifest(await loadZip(bytes), "plugin.json");
      const manifest = manifestText !== undefined ? (JSON.parse(manifestText) as { id?: unknown; version?: unknown }) : undefined;
      if (manifest?.id !== pluginId || manifest.version !== newest.version) {
        return refused(`The download of ${pluginId} ${newest.version} holds ${manifest ? `${String(manifest.id)} ${String(manifest.version)}` : "no plugin.json"}`);
      }
      // Something else may have installed it during the download
      const installedNow = installedVersions(await this.options.inventory.getInventory()).get(pluginId);
      if (installedNow && !isNewerVersion(newest.version, installedNow)) {
        return refused(`${pluginId} ${installedNow} was installed during the download`);
      }
      mkdirSync(downloadsDir, { recursive: true });
      writeFileSync(zipPath, bytes);
      return await this.options.inventory.installFromZip(zipPath, { sourceUrl: newest.url });
    } catch (error) {
      return refused(message(error));
    } finally {
      rmSync(zipPath, { force: true });
    }
  }

  private target(): CatalogTarget {
    let javaFeatureVersion: number | undefined;
    try {
      javaFeatureVersion = this.options.javaFeatureVersion();
    } catch {
      javaFeatureVersion = undefined;
    }
    return { appVersion: this.options.appVersion, javaFeatureVersion };
  }

  /**
   * A required dependency is checked against the installed version (a developer folder's replaces it), so an update never
   * needs another update first: that one is offered, and this one after it. Not installed: unavailable, install it first
   * (core's own plugins aren't asked, see versionProblem).
   */
  private dependencyVersionOf(inventory: ManagedPluginInventory): DependencyVersionOf {
    const available = new Map<string, string | { unavailable: string }>(installedVersions(inventory));
    // Installed but not loaded: a disabled or invalid plugin doesn't meet a dependency
    for (const plugin of inventory.plugins) {
      if (available.has(plugin.id) && plugin.status === "invalid") {
        available.set(plugin.id, { unavailable: "can't be loaded" });
      } else if (available.has(plugin.id) && plugin.enabled === false) {
        available.set(plugin.id, { unavailable: "is disabled" });
      }
    }
    for (const development of inventory.developmentPlugins ?? []) {
      if (!development.error) {
        available.set(development.id, development.version);
      }
    }
    return (dependencyId: string) => available.get(dependencyId) ?? null;
  }

  private describe(catalog: PluginCatalog, inventory: ManagedPluginInventory): MarketplacePlugin[] {
    const installed = installedVersions(inventory);
    const target = this.target();
    const dependencyVersionOf = this.dependencyVersionOf(inventory);
    return catalog.plugins
      .filter((plugin): plugin is CatalogPlugin => typeof plugin?.id === "string" && Array.isArray(plugin.versions))
      .map((plugin) => {
        const { newest, passedOver } = newestCompatibleVersion(plugin, target, dependencyVersionOf);
        const latestManifest = (newest ?? newestFirst(plugin.versions)[0])?.manifest;
        const installedVersion = installed.get(plugin.id);
        const described: MarketplacePlugin = {
          id: plugin.id,
          name: plugin.name ?? (typeof latestManifest?.name === "string" ? latestManifest.name : plugin.id),
          categories: parsePluginCategories(latestManifest?.categories)
        };
        const description = plugin.description ?? (typeof latestManifest?.description === "string" ? latestManifest.description : undefined);
        if (description) {
          described.description = description;
        }
        if (plugin.repository) {
          described.repository = plugin.repository;
        }
        if (installedVersion) {
          described.installedVersion = installedVersion;
        }
        if (newest) {
          described.available = versionInfo(newest);
          if (installedVersion && isNewerVersion(newest.version, installedVersion)) {
            described.update = described.available;
          }
        }
        if (passedOver[0]) {
          described.unavailableReason = `${passedOver[0].version} ${passedOver[0].reason}`;
        }
        return described;
      })
      .sort((left, right) => left.name.localeCompare(right.name));
  }

  private async read(): Promise<void> {
    const { catalogUrl } = this.options;
    this.checkedAt = this.now().toISOString();
    try {
      const bytes = await readBytes(this.fetchFn, catalogUrl, CATALOG_MAX_BYTES, CATALOG_TIMEOUT_MS);
      let signature: Buffer;
      try {
        signature = await readBytes(this.fetchFn, signatureUrl(catalogUrl), SIGNATURE_MAX_BYTES, CATALOG_TIMEOUT_MS);
      } catch (error) {
        throw new Error(`The plugin catalog isn't signed: ${message(error)}`);
      }
      const { catalog, keyId } = this.verify(bytes, signature);
      const before = this.verified ? publishedAt(this.verified.catalog) : undefined;
      if (before !== undefined) {
        const after = publishedAt(catalog);
        if (after === undefined || after < before) {
          throw new Error(
            `The plugin catalog served is older (published ${catalog.generatedAt ?? "at an unknown time"}) than the one read before (${this.verified!.catalog.generatedAt}); keeping that one`
          );
        }
      }
      const fetchedAt = this.now().toISOString();
      this.verified = { catalog, keyId, fetchedAt };
      this.error = undefined;
      this.writeCache(bytes, signature, fetchedAt);
    } catch (error) {
      this.error = message(error);
    }
  }

  private verify(bytes: Buffer, signature: Buffer): { catalog: PluginCatalog; keyId: string } {
    const keyId = verifyCatalogSignature(bytes, signature.toString("utf8"), this.trustedKeys);
    let parsed: unknown;
    try {
      parsed = JSON.parse(bytes.toString("utf8"));
    } catch {
      throw new Error("The plugin catalog is not JSON");
    }
    return { catalog: usableEntries(checkCatalogFormat(parsed)), keyId };
  }

  /** The cached catalog, once, when it is from the same URL and still verifies; otherwise it is ignored. */
  private loadCache(): void {
    if (this.cacheLoaded) {
      return;
    }
    this.cacheLoaded = true;
    const dir = this.options.cacheDir;
    try {
      if (!existsSync(join(dir, META_FILE))) {
        return;
      }
      const meta = JSON.parse(readFileSync(join(dir, META_FILE), "utf8")) as { catalogUrl?: unknown; fetchedAt?: unknown };
      if (meta.catalogUrl !== this.options.catalogUrl || typeof meta.fetchedAt !== "string") {
        return;
      }
      const { catalog, keyId } = this.verify(readFileSync(join(dir, CATALOG_FILE)), readFileSync(join(dir, SIGNATURE_FILE)));
      this.verified ??= { catalog, keyId, fetchedAt: meta.fetchedAt };
    } catch (error) {
      console.warn(`[marketplace] The cached plugin catalog is not used: ${message(error)}`);
    }
  }

  private writeCache(bytes: Buffer, signature: Buffer, fetchedAt: string): void {
    const dir = this.options.cacheDir;
    try {
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, CATALOG_FILE), bytes);
      writeFileSync(join(dir, SIGNATURE_FILE), signature);
      writeFileSync(join(dir, META_FILE), `${JSON.stringify({ catalogUrl: this.options.catalogUrl, fetchedAt }, null, 2)}\n`);
    } catch (error) {
      console.warn(`[marketplace] Can't cache the plugin catalog: ${message(error)}`);
    }
  }
}

/**
 * Installs a ZIP the user picked, as the signed catalog allows: verified installs; a mismatch never does; unverified
 * only when `confirmedSha256` is the sha256 it has now: the one the user was shown and confirmed, so a file replaced
 * while they looked isn't installed in its place. Else the result asks for that. A ZIP that can't be compared (no
 * readable plugin.json) goes to the install, which says what is wrong with it. The install is told the sha256 that was
 * checked, so a file changed in between is refused.
 */
export async function installZipByHand(
  deps: {
    verify: (zipFilePath: string) => Promise<PluginZipVerification | undefined>;
    install: (zipFilePath: string, options: { expectedSha256?: string }) => Promise<ManagedPluginInstallResult>;
  },
  params: { zipFilePath: string; confirmedSha256?: string }
): Promise<ManagedPluginInstallResult> {
  let verification: PluginZipVerification | undefined;
  try {
    verification = await deps.verify(params.zipFilePath);
  } catch (error) {
    verification = undefined;
    console.warn(`[marketplace] Can't compare ${params.zipFilePath} with the plugin catalog: ${message(error)}`);
  }
  if (verification?.outcome === "mismatch") {
    return { accepted: false, restartRequired: false, verification, reason: verification.reason ?? "The ZIP doesn't match the plugin catalog" };
  }
  if (verification?.outcome === "unverified") {
    const confirmed = params.confirmedSha256?.toLowerCase();
    if (confirmed === undefined) {
      return { accepted: false, restartRequired: false, verification, confirmationRequired: true, reason: verification.reason ?? "The ZIP isn't in the plugin catalog" };
    }
    if (confirmed !== verification.sha256) {
      return {
        accepted: false,
        restartRequired: false,
        verification,
        reason: `'${params.zipFilePath}' changed after you confirmed it; install it again to check the new file`
      };
    }
  }
  const result = await deps.install(params.zipFilePath, verification ? { expectedSha256: verification.sha256 } : {});
  return verification ? { ...result, verification } : result;
}

/**
 * The feature version of the Java the backend runs on, found the way the backend transports pick it
 * (backend-transport-prod.ts, backend-transport-dev.ts). Packaged: `QUERYEER_JAVA_BIN`, else the bundled runtime
 * (`QUERYEER_BACKEND_DIR`, `QUERYEER_RESOURCES_DIR`). Development: `QUERYEER_JLINK_HOME`, else `JAVA_HOME` as the best
 * guess for the `java` on the PATH. Undefined when it can't be told: a packaged backend that runs a `java` from the PATH,
 * or a Java without a `release` file.
 */
export function backendJavaFeatureVersion(isPackaged: boolean, resourcesPath: string | undefined, env: NodeJS.ProcessEnv = process.env): number | undefined {
  const value = (name: string) => env[name]?.trim() || undefined;
  let home: string | undefined;
  if (isPackaged) {
    const javaBin = value("QUERYEER_JAVA_BIN");
    const resourcesDir = value("QUERYEER_RESOURCES_DIR") ?? resourcesPath;
    const backendDir = value("QUERYEER_BACKEND_DIR") ?? (resourcesDir ? join(resourcesDir, "backend") : undefined);
    const runtime = backendDir ? join(backendDir, "runtime") : undefined;
    if (javaBin) {
      // A bare name such as "java" is found on the PATH, which says nothing about where its home is
      home = /[\\/]/.test(javaBin) ? dirname(dirname(javaBin)) : undefined;
    } else if (runtime && existsSync(join(runtime, "bin"))) {
      home = runtime;
    }
  } else {
    home = value("QUERYEER_JLINK_HOME") ?? value("JAVA_HOME");
  }
  if (!home || !existsSync(join(home, "release"))) {
    return undefined;
  }
  try {
    return javaFeatureVersion(home);
  } catch {
    return undefined;
  }
}

/**
 * A plugin's id, version and ZIP sha256 compared with the catalog. Ids are compared as install folders compare them
 * (trimmed, without case), so a changed copy of a catalog plugin can't pass as another plugin by spelling
 * its id differently.
 */
function compareWithCatalog(catalog: PluginCatalog, zip: { pluginId: string; version: string; sha256: string }): InstalledPluginVerification {
  const plugin = catalog.plugins.find((candidate) => comparableId(candidate.id) === comparableId(zip.pluginId));
  if (plugin && plugin.id !== zip.pluginId) {
    return { outcome: "mismatch", reason: `Its id '${zip.pluginId}' is spelled differently from the plugin catalog's ${plugin.id}` };
  }
  const entry = plugin?.versions.find((candidate) => candidate.version === zip.version);
  if (!entry) {
    return { outcome: "unverified", reason: plugin ? `Version ${zip.version} of it isn't in the plugin catalog` : "It isn't in the plugin catalog" };
  }
  return entry.sha256.toLowerCase() === zip.sha256.toLowerCase()
    ? { outcome: "verified" }
    : { outcome: "mismatch", reason: `The plugin catalog has another file as ${zip.pluginId} ${zip.version}: this one was changed` };
}

/** Each installed plugin with a recorded ZIP sha256, compared with the catalog. */
function verifyInstalled(catalog: PluginCatalog, inventory: ManagedPluginInventory): Record<string, InstalledPluginVerification> {
  const result: Record<string, InstalledPluginVerification> = {};
  for (const plugin of inventory.plugins) {
    const archiveHash = plugin.integrity?.archiveHash;
    if (archiveHash) {
      result[plugin.id] = compareWithCatalog(catalog, { pluginId: plugin.id, version: plugin.version, sha256: archiveHash });
    }
  }
  return result;
}

/** A plugin id as install folders compare them, on any platform: trimmed, without case. */
function comparableId(pluginId: string): string {
  return pluginId.trim().toLowerCase();
}

/** Installed plugins by id; one waiting to be uninstalled, or whose files are gone, counts as not installed. */
function installedVersions(inventory: ManagedPluginInventory): Map<string, string> {
  return new Map(inventory.plugins.filter((plugin) => !plugin.uninstallPending && plugin.status !== "missing").map((plugin) => [plugin.id, plugin.version]));
}

/**
 * The catalog without entries it can't read: a plugin without an id or versions, a version without its version, url or
 * sha256. One bad entry leaves out that entry, not the whole catalog.
 */
function usableEntries(catalog: PluginCatalog): PluginCatalog {
  const isText = (value: unknown) => typeof value === "string" && value.length > 0;
  const plugins = catalog.plugins
    .filter((plugin) => typeof plugin === "object" && plugin !== null && isText(plugin.id) && Array.isArray(plugin.versions))
    .map((plugin) => ({
      ...plugin,
      versions: plugin.versions.filter(
        (entry) =>
          typeof entry === "object" && entry !== null && isText(entry.version) && isText(entry.url) && isText(entry.sha256) &&
          (entry.manifest === undefined || (typeof entry.manifest === "object" && entry.manifest !== null))
      )
    }));
  return { ...catalog, plugins };
}
