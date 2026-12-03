import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, extname, join, normalize } from "node:path";
import JSZip from "jszip";
import {
  type ManagedPluginInstallResult,
  type ManagedPluginInventory,
  type ManagedPluginInventoryEntry,
  type ManagedPluginOrigin,
  type ManagedPluginSetEnabledResult,
  type ManagedPluginSourceType,
  type ManagedPluginUninstallResult,
  type PluginCategory,
  parsePluginCategories
} from "@queryeer/api/plugin/PluginInventory.js";
import {
  BUNDLED_PLUGINS_LOCK_FILE,
  type BundledPluginEntry,
  type BundledPluginOutcome,
  type BundledPluginsLock,
  parseBundledPluginsLock,
  planBundledPlugin
} from "./bundled-plugins.js";
import { checkZipEntries, extractZip, loadZip, readZipFile, readZipManifest } from "./safe-zip.js";
import { metadataCacheFolderPath } from "./plugin-paths.js";

type PluginManifestV1 = {
  schemaVersion?: number;
  id?: string;
  name?: string;
  version?: string;
  description?: unknown;
  categories?: unknown;
  frontend?: { entryModule?: string };
  backend?: { entrypointClass?: string; factoryClass?: string };
};

type PluginLockDocument = {
  version: 1;
  plugins: PluginLockEntry[];
  /** Plugins the user uninstalled: a bundled copy never installs them again (`installBundled`). Installing one by hand removes it. */
  uninstalledIds?: string[];
  /**
   * The bundled version of each plugin last applied (installed, or deliberately left as it was), by id: a bundled
   * version is applied once, so a plugin the user changes afterwards stays as they left it. A failure isn't recorded,
   * so it is tried again on the next start.
   */
  bundledApplied?: Record<string, string>;
};

type PluginLockEntry = {
  id: string;
  name: string;
  version: string;
  enabled: boolean;
  source: {
    type: ManagedPluginSourceType;
    path: string;
  };
  installSourcePath?: string;
  integrity?: {
    algorithm: "sha256";
    archiveHash: string;
    installedAt: string;
  };
  uninstallPending?: boolean;
  restartRequired?: boolean;
  installPending?: {
    stagingDir: string;
  };
  /**
   * Where the installed files came from: installBundled records bundled, a ZIP the user installs records installed. Since
   * 0.25; an entry without it was written by 0.24 (originOf). Another value, from a later version, is read as unknown.
   */
  origin?: "bundled" | "installed";
};

type DiscoveredManagedPlugin = {
  id: string;
  name: string;
  version: string;
  description?: string;
  categories: PluginCategory[];
  sourcePath: string;
  sourceType: ManagedPluginSourceType;
  hasFrontend: boolean;
  hasBackend: boolean;
  lastError?: string;
};

const LOCKFILE_VERSION = 1;
const MANIFEST_FILE = "plugin.json";
const ZIP_EXTENSION = ".zip";
const STAGING_DIR = ".staging";

export class PluginInventoryService {
  private inventory: ManagedPluginInventory;
  private lockDocument: PluginLockDocument = { version: LOCKFILE_VERSION, plugins: [] };
  private readonly now: () => Date;

  public constructor(
    private readonly options: {
      pluginsDir: string;
      lockfilePath: string;
      isSafeMode: () => boolean;
      now?: () => Date;
      /** Where the backend keeps plugins' metadata caches: an uninstall deletes the plugin's cache too. */
      metadataCacheDir?: string;
    }
  ) {
    this.now = options.now ?? (() => new Date());
    this.inventory = {
      pluginsDir: options.pluginsDir,
      lockfilePath: options.lockfilePath,
      safeMode: options.isSafeMode(),
      plugins: []
    };
  }

  public async initialize(): Promise<void> {
    await this.refresh({ clearRestartRequired: true });
  }

  public async getInventory(): Promise<ManagedPluginInventory> {
    await this.refresh();
    return this.inventory;
  }

  public getDisabledPluginIds(): string[] {
    return this.lockDocument.plugins
      .filter((plugin) => !plugin.enabled)
      .map((plugin) => plugin.id)
      .sort((left, right) => left.localeCompare(right));
  }

  public async setEnabled(pluginId: string, enabled: boolean): Promise<ManagedPluginSetEnabledResult> {
    await this.refresh();
    const lockEntry = this.lockDocument.plugins.find((plugin) => plugin.id === pluginId);
    if (!lockEntry) {
      return {
        accepted: false,
        restartRequired: false,
        reason: `Plugin '${pluginId}' is not installed`
      };
    }
    if (lockEntry.uninstallPending === true) {
      return {
        accepted: false,
        restartRequired: true,
        reason: `Plugin '${pluginId}' is pending uninstall and cannot be toggled`
      };
    }

    lockEntry.enabled = enabled;
    lockEntry.restartRequired = true;
    this.writeLockDocument();
    await this.refresh();

    return {
      accepted: true,
      restartRequired: true,
      plugin: this.inventory.plugins.find((plugin) => plugin.id === pluginId)
    };
  }

  /**
   * Installs a plugin ZIP, replacing the installed version, now or, when its files are in use, on the next start.
   * `sourceUrl`: where the ZIP was downloaded from, recorded instead of its local path (the marketplace's temporary file).
   * `expectedSha256`: the sha256 the ZIP was checked with; refused when the file read here is another.
   */
  public async installFromZip(zipFilePath: string, options: { sourceUrl?: string; expectedSha256?: string } = {}): Promise<ManagedPluginInstallResult> {
    const installSource = options.sourceUrl ?? zipFilePath;
    if (!zipFilePath || extname(zipFilePath).toLowerCase() !== ZIP_EXTENSION) {
      return {
        accepted: false,
        restartRequired: false,
        reason: "A .zip plugin package is required"
      };
    }

    let archive: JSZip;
    let archiveBytes: Buffer;
    try {
      ({ archive, bytes: archiveBytes } = await readZipFile(zipFilePath));
      // All of it, before anything is read from it or written
      checkZipEntries(archive);
    } catch (error) {
      return {
        accepted: false,
        restartRequired: false,
        reason: `Failed to read plugin archive '${zipFilePath}': ${errorMessage(error)}`
      };
    }

    let manifestText: string | undefined;
    try {
      manifestText = await readZipManifest(archive, MANIFEST_FILE);
    } catch (error) {
      return { accepted: false, restartRequired: false, reason: errorMessage(error) };
    }
    if (manifestText === undefined) {
      return {
        accepted: false,
        restartRequired: false,
        reason: "Plugin archive is missing plugin.json at the archive root"
      };
    }

    let parsedManifest: PluginManifestV1;
    try {
      parsedManifest = JSON.parse(manifestText) as PluginManifestV1;
    } catch {
      return {
        accepted: false,
        restartRequired: false,
        reason: "plugin.json in archive is not valid JSON"
      };
    }
    if (!isValidManifest(parsedManifest)) {
      return {
        accepted: false,
        restartRequired: false,
        reason: "plugin.json is missing required fields for schemaVersion 1"
      };
    }

    const pluginId = parsedManifest.id;
    const archiveHash = sha256(archiveBytes);
    if (options.expectedSha256 !== undefined && archiveHash !== options.expectedSha256.toLowerCase()) {
      return {
        accepted: false,
        restartRequired: false,
        reason: `'${zipFilePath}' changed after it was checked against the plugin catalog`
      };
    }
    await this.refresh();
    const existingLockEntry = this.lockDocument.plugins.find((plugin) => plugin.id === pluginId);
    const installDir = pluginInstallDir(this.options.pluginsDir, pluginId);
    const stagingRoot = join(this.options.pluginsDir, STAGING_DIR);
    const stagingDir = join(stagingRoot, `${pluginId}-${Date.now()}`);
    const backupDir = join(stagingRoot, `${pluginId}-backup-${Date.now()}`);

    try {
      mkdirSync(stagingDir, { recursive: true });
      await extractZip(archive, stagingDir);
      const stagedManifestPath = join(stagingDir, MANIFEST_FILE);
      if (!existsSync(stagedManifestPath)) {
        throw new Error("Extracted archive is missing plugin.json");
      }

      const stagedManifest = JSON.parse(readFileSync(stagedManifestPath, "utf8")) as PluginManifestV1;
      if (!isValidManifest(stagedManifest)) {
        throw new Error("Extracted plugin.json is invalid");
      }
      if (stagedManifest.id !== pluginId) {
        throw new Error("Plugin id changed between archive read and extraction");
      }

      if (existsSync(installDir)) {
        mkdirSync(stagingRoot, { recursive: true });
        try {
          renameSync(installDir, backupDir);
        } catch {
          // Plugin directory is locked (JVM has files open, typically on Windows).
          // Defer the swap to restart following the same pattern as uninstallPending.
          return await this.schedulePendingInstall(
            pluginId, parsedManifest, stagingDir, installSource, archiveHash
          );
        }
      } else if (existingLockEntry?.source.path && !isSamePath(existingLockEntry.source.path, installDir) && existsSync(existingLockEntry.source.path)) {
        rmSync(existingLockEntry.source.path, { recursive: true, force: true });
      }

      renameSync(stagingDir, installDir);
      if (existsSync(backupDir)) {
        rmSync(backupDir, { recursive: true, force: true });
      }
    } catch (error) {
      if (existsSync(backupDir) && !existsSync(installDir)) {
        try {
          renameSync(backupDir, installDir);
        } catch {
          // best effort rollback
        }
      }
      rmSync(stagingDir, { recursive: true, force: true });
      return {
        accepted: false,
        restartRequired: false,
        reason: error instanceof Error ? error.message : "Failed to install plugin package"
      };
    }

    await this.refresh();
    const lockEntry = this.lockDocument.plugins.find((plugin) => plugin.id === pluginId);
    if (lockEntry) {
      lockEntry.installSourcePath = installSource;
      lockEntry.integrity = {
        algorithm: "sha256",
        archiveHash,
        installedAt: this.now().toISOString()
      };
      lockEntry.restartRequired = true;
      // installBundled marks its own installs as bundled afterwards
      lockEntry.origin = "installed";
      // Installed again before the restart that would apply an uninstall: keep it, enabled
      if (lockEntry.uninstallPending) {
        delete lockEntry.uninstallPending;
        lockEntry.enabled = true;
      }
      // An install still waiting from before would overwrite this one at the next start
      if (lockEntry.installPending) {
        rmSync(lockEntry.installPending.stagingDir, { recursive: true, force: true });
        delete lockEntry.installPending;
      }
      this.forgetUninstall(pluginId);
      this.writeLockDocument();
      await this.refresh();
    }

    return {
      accepted: true,
      restartRequired: true,
      plugin: this.inventory.plugins.find((plugin) => plugin.id === pluginId)
    };
  }

  private async schedulePendingInstall(
    pluginId: string,
    manifest: PluginManifestV1,
    stagingDir: string,
    installSource: string,
    archiveHash: string
  ): Promise<ManagedPluginInstallResult> {
    await this.refresh();
    const lockEntry = this.lockDocument.plugins.find((p) => p.id === pluginId);
    const installDir = pluginInstallDir(this.options.pluginsDir, pluginId);

    // Clean up any previous pending staging directory for this plugin
    if (lockEntry?.installPending?.stagingDir && existsSync(lockEntry.installPending.stagingDir)) {
      try {
        rmSync(lockEntry.installPending.stagingDir, { recursive: true, force: true });
      } catch {
        // best effort cleanup
      }
    }

    const { name: pluginName, version: pluginVersion } = manifest as Required<Pick<PluginManifestV1, "name" | "version">>;

    if (lockEntry) {
      lockEntry.version = pluginVersion;
      lockEntry.installSourcePath = installSource;
      lockEntry.integrity = {
        algorithm: "sha256",
        archiveHash,
        installedAt: this.now().toISOString()
      };
      lockEntry.restartRequired = true;
      lockEntry.installPending = { stagingDir };
      lockEntry.origin = "installed";
      if (lockEntry.uninstallPending) {
        delete lockEntry.uninstallPending;
        lockEntry.enabled = true;
      }
    } else {
      this.lockDocument.plugins.push({
        id: pluginId,
        name: pluginName,
        version: pluginVersion,
        enabled: true,
        source: { type: "folder", path: installDir },
        installSourcePath: installSource,
        integrity: {
          algorithm: "sha256",
          archiveHash,
          installedAt: this.now().toISOString()
        },
        restartRequired: true,
        installPending: { stagingDir }
      });
    }
    this.forgetUninstall(pluginId);

    this.writeLockDocument();
    await this.refresh();

    return {
      accepted: true,
      restartRequired: true,
      plugin: this.inventory.plugins.find((p) => p.id === pluginId)
    };
  }

  public async uninstall(pluginId: string): Promise<ManagedPluginUninstallResult> {
    await this.refresh();
    const lockEntry = this.lockDocument.plugins.find((plugin) => plugin.id === pluginId);
    if (!lockEntry) {
      return {
        accepted: false,
        restartRequired: false,
        reason: `Plugin '${pluginId}' is not installed`
      };
    }

    lockEntry.enabled = false;
    lockEntry.uninstallPending = true;
    lockEntry.restartRequired = true;
    // An intentional uninstall: a later app version's bundled copy doesn't bring it back
    this.lockDocument.uninstalledIds = [...new Set([...(this.lockDocument.uninstalledIds ?? []), pluginId])];
    this.writeLockDocument();
    await this.refresh();

    const stillPresent = this.lockDocument.plugins.some((plugin) => plugin.id === pluginId);

    return {
      accepted: true,
      restartRequired: true,
      removedPluginId: pluginId,
      reason: stillPresent ? "Uninstall scheduled for restart because plugin files are in use" : undefined
    };
  }

  /**
   * Installs the plugins this app version bundles (`<resources>/plugins/bundled`) as ordinary installed plugins, so a
   * later version from the catalog can replace them. Runs at startup, before the backend starts and the frontends load.
   * A missing or older plugin is installed; a newer one, one the user uninstalled, and enabled/disabled are left as they
   * are. Each bundled version of a plugin is applied once (`bundledApplied`); a failure is tried again on the next
   * start. One plugin failing doesn't stop the others. Nothing in safe mode.
   */
  public async installBundled(bundledDir: string | undefined): Promise<BundledPluginOutcome[]> {
    if (!bundledDir || this.options.isSafeMode()) {
      return [];
    }
    const lockPath = join(bundledDir, BUNDLED_PLUGINS_LOCK_FILE);
    if (!existsSync(lockPath)) {
      return [];
    }
    let lock: BundledPluginsLock;
    try {
      lock = parseBundledPluginsLock(readFileSync(lockPath, "utf8"));
    } catch (error) {
      return [{ id: BUNDLED_PLUGINS_LOCK_FILE, version: "", result: "failed", reason: errorMessage(error) }];
    }
    await this.refresh();

    const outcomes: BundledPluginOutcome[] = [];
    const applied: Record<string, string> = {};
    for (const entry of lock.plugins) {
      if (this.lockDocument.bundledApplied?.[entry.id] === entry.version) {
        continue;
      }
      const outcome = await this.installBundledPlugin(bundledDir, entry);
      outcomes.push(outcome);
      if (outcome.result !== "failed" && outcome.result !== "pending") {
        applied[entry.id] = entry.version;
      }
    }
    if (outcomes.length === 0) {
      return [];
    }

    // Installed before anything loaded: no restart is needed. This also retries an install that had to wait.
    await this.refresh({ clearRestartRequired: true });
    for (const outcome of outcomes) {
      const lockEntry = this.lockDocument.plugins.find((plugin) => plugin.id === outcome.id);
      if (outcome.result === "pending" && !lockEntry?.installPending) {
        outcome.result = outcome.previousVersion ? "upgraded" : "installed";
        delete outcome.reason;
        applied[outcome.id] = outcome.version;
      }
    }
    if (Object.keys(applied).length > 0) {
      this.lockDocument.bundledApplied = { ...(this.lockDocument.bundledApplied ?? {}), ...applied };
      this.writeLockDocument();
    }
    return outcomes;
  }

  private async installBundledPlugin(bundledDir: string, entry: BundledPluginEntry): Promise<BundledPluginOutcome> {
    // A plugin whose files are gone counts as not installed
    const installed = this.inventory.plugins.find((plugin) => plugin.id === entry.id && plugin.status !== "missing");
    const uninstalledByUser = (this.lockDocument.uninstalledIds ?? []).includes(entry.id);
    const plan = planBundledPlugin(entry, installed && { version: installed.version, uninstallPending: installed.uninstallPending === true }, uninstalledByUser);
    if (plan !== "install" && plan !== "upgrade") {
      return plan;
    }
    const base = { id: entry.id, version: entry.version, ...(installed ? { previousVersion: installed.version } : {}) };
    try {
      const zipPath = join(bundledDir, entry.file);
      const bytes = readFileSync(zipPath);
      if (sha256(bytes) !== entry.sha256.toLowerCase()) {
        return { ...base, result: "failed", reason: `${entry.file} doesn't match its sha256 in ${BUNDLED_PLUGINS_LOCK_FILE}` };
      }
      // Checked before installing, so a wrong ZIP never replaces anything
      const manifestText = await readZipManifest(await loadZip(bytes), MANIFEST_FILE);
      const manifest = manifestText !== undefined ? (JSON.parse(manifestText) as PluginManifestV1) : undefined;
      if (manifest?.id !== entry.id || manifest.version !== entry.version) {
        return {
          ...base,
          result: "failed",
          reason: `${entry.file} holds ${manifest?.id ?? "no plugin.json"} ${manifest?.version ?? ""}`.trimEnd() + `, not ${entry.id} ${entry.version}`
        };
      }
      const result = await this.installFromZip(zipPath);
      if (!result.accepted) {
        return { ...base, result: "failed", reason: result.reason ?? "The install was refused" };
      }
      const installed = this.lockDocument.plugins.find((plugin) => plugin.id === entry.id);
      if (installed) {
        installed.origin = "bundled";
        this.writeLockDocument();
      }
      if (this.lockDocument.plugins.find((plugin) => plugin.id === entry.id)?.installPending) {
        return { ...base, result: "pending", reason: "Its files are in use; it is installed on the next start" };
      }
      return { ...base, result: plan === "install" ? "installed" : "upgraded" };
    } catch (error) {
      return { ...base, result: "failed", reason: errorMessage(error) };
    }
  }

  private forgetUninstall(pluginId: string): void {
    if (this.lockDocument.uninstalledIds?.includes(pluginId)) {
      this.lockDocument.uninstalledIds = this.lockDocument.uninstalledIds.filter((id) => id !== pluginId);
    }
  }

  private processPendingInstalls(): void {
    const stagingRoot = join(this.options.pluginsDir, STAGING_DIR);
    for (const lockEntry of this.lockDocument.plugins) {
      const pending = lockEntry.installPending;
      if (!pending || typeof pending.stagingDir !== "string") {
        continue;
      }

      if (!existsSync(pending.stagingDir)) {
        // Staging directory is gone — nothing to apply
        delete lockEntry.installPending;
        continue;
      }

      const installDir = pluginInstallDir(this.options.pluginsDir, lockEntry.id);
      const backupDir = join(stagingRoot, `${lockEntry.id}-backup-${Date.now()}`);

      try {
        if (existsSync(installDir)) {
          renameSync(installDir, backupDir);
        }
        renameSync(pending.stagingDir, installDir);
        if (existsSync(backupDir)) {
          rmSync(backupDir, { recursive: true, force: true });
        }
        delete lockEntry.installPending;
      } catch {
        // Still can't apply — keep pending for next restart
        // Rollback backup if we managed the first rename
        if (existsSync(backupDir) && !existsSync(installDir)) {
          try {
            renameSync(backupDir, installDir);
          } catch {
            // best effort rollback
          }
        }
      }
    }
  }

  private processPendingUninstalls(): void {
    const retained: PluginLockEntry[] = [];
    for (const lockEntry of this.lockDocument.plugins) {
      if (lockEntry.uninstallPending !== true) {
        retained.push(lockEntry);
        continue;
      }

      const paths = new Set<string>([
        pluginInstallDir(this.options.pluginsDir, lockEntry.id),
        lockEntry.source.path
      ]);
      let fullyRemoved = true;
      for (const targetPath of paths) {
        if (!targetPath || !existsSync(targetPath)) {
          continue;
        }
        try {
          rmSync(targetPath, { recursive: true, force: true });
        } catch {
          fullyRemoved = false;
        }
      }

      if (fullyRemoved) {
        // Its metadata cache too, before the backend opens it. Best effort: a folder left behind shows in the Metadata panel with Clear
        if (this.options.metadataCacheDir) {
          try {
            rmSync(metadataCacheFolderPath(this.options.metadataCacheDir, lockEntry.id), { recursive: true, force: true });
          } catch (error) {
            console.warn(`[plugins] The metadata cache of the uninstalled plugin ${lockEntry.id} was not deleted`, error);
          }
        }
        continue;
      }

      lockEntry.enabled = false;
      lockEntry.restartRequired = true;
      retained.push(lockEntry);
    }

    this.lockDocument.plugins = retained;
  }

  private async refresh(options: { clearRestartRequired?: boolean } = {}): Promise<void> {
    mkdirSync(this.options.pluginsDir, { recursive: true });
    this.lockDocument = this.readLockDocument();
    if (options.clearRestartRequired) {
      for (const plugin of this.lockDocument.plugins) {
        plugin.restartRequired = false;
      }
    }

    if (options.clearRestartRequired) {
      this.processPendingInstalls();
      this.processPendingUninstalls();
    }

    const discovered = await this.discoverManagedPlugins();
    const discoveredById = new Map<string, DiscoveredManagedPlugin>();
    const duplicates = new Set<string>();
    for (const plugin of discovered) {
      if (discoveredById.has(plugin.id)) {
        duplicates.add(plugin.id);
        continue;
      }
      discoveredById.set(plugin.id, plugin);
    }

    const lockById = new Map(this.lockDocument.plugins.map((plugin) => [plugin.id, plugin]));
    for (const plugin of discoveredById.values()) {
      const existing = lockById.get(plugin.id);
      if (existing) {
        existing.name = plugin.name;
        existing.version = plugin.version;
        existing.source = { type: plugin.sourceType, path: plugin.sourcePath };
        continue;
      }

      const next: PluginLockEntry = {
        id: plugin.id,
        name: plugin.name,
        version: plugin.version,
        enabled: true,
        source: { type: plugin.sourceType, path: plugin.sourcePath },
        restartRequired: false
      };
      this.lockDocument.plugins.push(next);
      lockById.set(plugin.id, next);
    }

    this.lockDocument.plugins.sort((left, right) => left.id.localeCompare(right.id));
    this.writeLockDocument();

    const plugins: ManagedPluginInventoryEntry[] = [];
    for (const lockEntry of this.lockDocument.plugins) {
      const discoveredPlugin = discoveredById.get(lockEntry.id);
      if (!discoveredPlugin) {
        plugins.push({
          id: lockEntry.id,
          name: lockEntry.name,
          version: lockEntry.version,
          enabled: lockEntry.enabled,
          sourcePath: lockEntry.source.path,
          sourceType: lockEntry.source.type,
          status: "missing",
          categories: [],
          origin: this.originOf(lockEntry),
          hasFrontend: false,
          hasBackend: false,
          lastError: "Plugin source is no longer present",
          restartRequired: lockEntry.restartRequired === true,
          uninstallPending: lockEntry.uninstallPending === true,
          integrity: lockEntry.integrity,
          installSourcePath: lockEntry.installSourcePath
        });
        continue;
      }

      plugins.push({
          id: discoveredPlugin.id,
          name: discoveredPlugin.name,
          version: discoveredPlugin.version,
          ...(discoveredPlugin.description !== undefined ? { description: discoveredPlugin.description } : {}),
          categories: discoveredPlugin.categories,
          origin: this.originOf(lockEntry),
          enabled: lockEntry.enabled,
          sourcePath: discoveredPlugin.sourcePath,
          sourceType: discoveredPlugin.sourceType,
          status: duplicates.has(discoveredPlugin.id) ? "invalid" : "available",
          hasFrontend: discoveredPlugin.hasFrontend,
          hasBackend: discoveredPlugin.hasBackend,
          lastError: duplicates.has(discoveredPlugin.id) ? "Duplicate plugin id discovered in managed plugins directory" : discoveredPlugin.lastError,
          restartRequired: lockEntry.restartRequired === true,
          uninstallPending: lockEntry.uninstallPending === true,
          integrity: lockEntry.integrity,
          installSourcePath: lockEntry.installSourcePath
      });
    }

    this.inventory = {
      pluginsDir: this.options.pluginsDir,
      lockfilePath: this.options.lockfilePath,
      safeMode: this.options.isSafeMode(),
      plugins
    };
  }

  /**
   * What the lock records; for a plugin installed before 0.25 recorded it, bundled when its version is the bundled one
   * applied and it was installed from that bundled ZIP.
   */
  private originOf(lockEntry: PluginLockEntry): ManagedPluginOrigin {
    if (lockEntry.origin !== undefined) {
      return lockEntry.origin;
    }
    const fromBundledZip = lockEntry.installSourcePath !== undefined && basename(lockEntry.installSourcePath) === `${lockEntry.id}-${lockEntry.version}.zip`;
    return this.lockDocument.bundledApplied?.[lockEntry.id] === lockEntry.version && fromBundledZip ? "bundled" : "installed";
  }

  private readLockDocument(): PluginLockDocument {
    if (!existsSync(this.options.lockfilePath)) {
      return { version: LOCKFILE_VERSION, plugins: [] };
    }

    try {
      const parsed = JSON.parse(readFileSync(this.options.lockfilePath, "utf8")) as Partial<PluginLockDocument>;
      if (parsed.version !== LOCKFILE_VERSION || !Array.isArray(parsed.plugins)) {
        return { version: LOCKFILE_VERSION, plugins: [] };
      }
      return {
        version: LOCKFILE_VERSION,
        plugins: parsed.plugins.filter(isLockEntry).map(withKnownOrigin),
        ...(Array.isArray(parsed.uninstalledIds)
          ? { uninstalledIds: parsed.uninstalledIds.filter((id): id is string => typeof id === "string") }
          : {}),
        ...(isStringRecord(parsed.bundledApplied) ? { bundledApplied: parsed.bundledApplied } : {})
      };
    } catch {
      return { version: LOCKFILE_VERSION, plugins: [] };
    }
  }

  private writeLockDocument(): void {
    mkdirSync(dirname(this.options.lockfilePath), { recursive: true });
    writeFileSync(this.options.lockfilePath, `${JSON.stringify(this.lockDocument, null, 2)}\n`, "utf8");
  }

  private async discoverManagedPlugins(): Promise<DiscoveredManagedPlugin[]> {
    if (!existsSync(this.options.pluginsDir)) {
      return [];
    }

    const entries = readdirSync(this.options.pluginsDir)
      .sort((left, right) => left.localeCompare(right))
      .map((name) => join(this.options.pluginsDir, name));
    const plugins: DiscoveredManagedPlugin[] = [];

    for (const entry of entries) {
      try {
        const stats = statSync(entry);
        if (stats.isDirectory()) {
          const plugin = this.loadFolderPlugin(entry);
          if (plugin) {
            plugins.push(plugin);
          }
        } else if (stats.isFile() && entry.toLowerCase().endsWith(ZIP_EXTENSION)) {
          const plugin = await this.loadZipPlugin(entry);
          if (plugin) {
            plugins.push(plugin);
          }
        }
      } catch {
        // ignore unreadable plugin entries; install validation will surface detailed errors later
      }
    }

    return plugins;
  }

  private loadFolderPlugin(folderPath: string): DiscoveredManagedPlugin | null {
    const manifestPath = join(folderPath, MANIFEST_FILE);
    if (!existsSync(manifestPath)) {
      return null;
    }
    const parsed = JSON.parse(readFileSync(manifestPath, "utf8")) as PluginManifestV1;
    return toDiscoveredPlugin(parsed, folderPath, "folder");
  }

  private async loadZipPlugin(zipPath: string): Promise<DiscoveredManagedPlugin | null> {
    const { archive } = await readZipFile(zipPath);
    const manifest = await readZipManifest(archive, MANIFEST_FILE);
    if (manifest === undefined) {
      return null;
    }
    const parsed = JSON.parse(manifest) as PluginManifestV1;
    return toDiscoveredPlugin(parsed, zipPath, "zip");
  }
}

function toDiscoveredPlugin(parsed: PluginManifestV1, sourcePath: string, sourceType: ManagedPluginSourceType): DiscoveredManagedPlugin | null {
  if (!isValidManifest(parsed)) {
    return null;
  }
  return {
    id: parsed.id,
    name: parsed.name,
    version: parsed.version,
    ...(typeof parsed.description === "string" ? { description: parsed.description } : {}),
    categories: parsePluginCategories(parsed.categories),
    sourcePath,
    sourceType,
    hasFrontend: parsed.frontend != null,
    hasBackend: parsed.backend != null
  };
}

function isValidManifest(parsed: PluginManifestV1): parsed is Required<Pick<PluginManifestV1, "schemaVersion" | "id" | "name" | "version">> & PluginManifestV1 {
  return (
    parsed.schemaVersion === 1 &&
    typeof parsed.id === "string" &&
    parsed.id.length > 0 &&
    typeof parsed.name === "string" &&
    parsed.name.length > 0 &&
    typeof parsed.version === "string" &&
    parsed.version.length > 0 &&
    (parsed.frontend != null || parsed.backend != null)
  );
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isStringRecord(value: unknown): value is Record<string, string> {
  return value !== null && typeof value === "object" && !Array.isArray(value) && Object.values(value).every((entry) => typeof entry === "string");
}

/** The entry without an origin this version doesn't know, rather than dropping the entry and its settings. */
function withKnownOrigin(entry: PluginLockEntry): PluginLockEntry {
  if (entry.origin === undefined || entry.origin === "bundled" || entry.origin === "installed") {
    return entry;
  }
  const { origin: _unknown, ...rest } = entry;
  return rest;
}

function isLockEntry(value: unknown): value is PluginLockEntry {
  const candidate = value as Partial<PluginLockEntry>;
  const integrity = candidate.integrity as Partial<PluginLockEntry["integrity"]> | undefined;
  const integrityValid =
    integrity === undefined ||
    (integrity.algorithm === "sha256" &&
      typeof integrity.archiveHash === "string" &&
      integrity.archiveHash.length > 0 &&
      typeof integrity.installedAt === "string" &&
      integrity.installedAt.length > 0);
  return (
    typeof candidate.id === "string" &&
    candidate.id.length > 0 &&
    typeof candidate.name === "string" &&
    typeof candidate.version === "string" &&
    typeof candidate.enabled === "boolean" &&
    (candidate.uninstallPending === undefined || typeof candidate.uninstallPending === "boolean") &&
    (candidate.installPending === undefined ||
      (typeof candidate.installPending.stagingDir === "string" && candidate.installPending.stagingDir.length > 0)) &&
    candidate.source != null &&
    (candidate.source.type === "folder" || candidate.source.type === "zip") &&
    typeof candidate.source.path === "string" &&
    (candidate.installSourcePath === undefined || typeof candidate.installSourcePath === "string") &&
    integrityValid
  );
}

export function defaultPluginsLockfilePath(settingsDirPath: string): string {
  return join(settingsDirPath, "plugins-lock.json");
}

export function managedPluginDisplayPath(entry: ManagedPluginInventoryEntry): string {
  return entry.sourceType === "zip" ? basename(entry.sourcePath) : entry.sourcePath;
}

function pluginInstallDir(pluginsDir: string, pluginId: string): string {
  return join(pluginsDir, toPluginFolderName(normalizePluginId(pluginId)));
}

function normalizePluginId(pluginId: string): string {
  const trimmed = pluginId.trim();
  if (process.platform === "win32") {
    return trimmed.toLowerCase();
  }
  return trimmed;
}

function isSamePath(left: string, right: string): boolean {
  if (process.platform === "win32") {
    return normalize(left).toLowerCase() === normalize(right).toLowerCase();
  }
  return normalize(left) === normalize(right);
}

function toPluginFolderName(pluginId: string): string {
  return pluginId.replace(/[\\/:*?"<>|]/g, "_");
}

function sha256(content: Buffer): string {
  return createHash("sha256").update(content).digest("hex");
}
