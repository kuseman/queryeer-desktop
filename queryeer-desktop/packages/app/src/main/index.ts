import { app, BrowserWindow, webContents, nativeImage, net, shell, screen, type Rectangle } from "electron";
import { join } from "node:path";
import { readFile, writeFile, readdir, stat, mkdir } from "node:fs/promises";
import { memoryUsage, versions } from "node:process";
import { ipcMain } from "electron";
import { installExtension, REACT_DEVELOPER_TOOLS } from "electron-devtools-installer";
import { fileUriToPath } from "@queryeer/api/files/Resolvers.js";
import { BackendGateway } from "./backend/backend-gateway.js";
import { DevBackendTransport } from "./backend/backend-transport-dev.js";
import { ProdBackendTransport } from "./backend/backend-transport-prod.js";
import type { BackendTransportFactory } from "./backend/backend-transport.js";
import { chokidarWatcherFactory } from "./file-watcher/chokidar-watcher-factory.js";
import { DEV_PLUGINS_WINDOW_ARG } from "../shared/dev-plugins.js";
import { FileWatcherMainService } from "./file-watcher/file-watcher-service.js";
import { DialogMainService } from "./dialog/dialog-service.js";
import { MenuService } from "./menu/menu-service.js";
import { discoverExternalFrontendPlugins, discoverFrontendPluginFolders } from "./plugins/frontend-plugin-discovery.js";
import { checkFrontendCompatibility } from "./plugins/frontend-compatibility.js";
import { isReleaseBuild } from "./release-build.js";
import { type BundledPluginOutcome, resolveBundledPluginsDir } from "./plugins/bundled-plugins.js";
import {
  defaultPluginLoadHistoryPath,
  installedPluginLoads,
  isFirstStartOfVersion,
  recordedAppVersion,
  recordPluginLoads
} from "./plugins/plugin-load-history.js";
import type { ObservedPluginLoad } from "@queryeer/api/plugin/PluginInventory.js";
import {
  DEV_PLUGINS_ENV,
  DevPluginShadowCopier,
  describeDevPluginFolders,
  loadableDevPlugins,
  parseDevPluginFolders
} from "./plugins/dev-plugin-folders.js";
import {
  defaultKeybindingsFilePath,
  KeybindingsStore
} from "./commands/keybindings-store.js";
import { BackupStore, defaultBackupsDir } from "./workspace/backup-store.js";
import { defaultExportsDir, QueryExportStore } from "./workspace/query-export-store.js";
import {
  defaultWorkspaceFilePath,
  WorkspaceStore
} from "./workspace/workspace-store.js";
import { defaultSettingsDirPath, SettingsStore } from "./settings/settings-store.js";
import { defaultRecentFilesPath, RecentFilesStore } from "./recent-files/recent-files-store.js";
import { defaultQueryHistoryDir, QueryHistoryStore } from "./query-history/query-history-store.js";
import { SecurityService } from "./security/security-service.js";
import { defaultSecurityDirPath, VaultStore } from "./security/vault-store.js";
import { AssistantHttpService } from "./assistant/assistant-http-service.js";
import { createBeforeQuitHandler } from "./app-shutdown.js";
import { wireExpressionEvaluatorIpc } from "./expressions/expression-evaluator.js";
import { defaultMetadataCacheDirPath, defaultPluginsDirPath } from "./plugins/plugin-paths.js";
import { defaultPluginsLockfilePath, PluginInventoryService } from "./plugins/plugin-inventory-service.js";
import { backendJavaFeatureVersion, installZipByHand, MarketplaceService } from "./plugins/marketplace-service.js";
import bundledPluginsConfig from "../../bundled-plugins.json";
import { defaultWindowStatePath, type WindowStateSnapshot, WindowStateStore } from "./window/window-state-store.js";
import { JdbcDriverArtifactService } from "./jdbc-drivers/jdbc-driver-artifact-service.js";

const isDev = !app.isPackaged;
const queryeerReleasesUrl = "https://api.github.com/repos/kuseman/queryeer-desktop/releases";

// Keep userData path stable when package name changes (e.g. @queryeer/app)
app.setName("queryeer-desktop");

function isPluginSafeMode(): boolean {
  return process.argv.includes("--safe-mode");
}

/** Developer plugin folders (D1), loaded in place next to the managed plugins; none in safe mode. */
const devPluginFolders = isPluginSafeMode() ? [] : parseDevPluginFolders(process.env[DEV_PLUGINS_ENV]);
const devPluginShadowCopier = new DevPluginShadowCopier(
  () => loadableDevPlugins(devPluginFolders).map((plugin) => plugin.sourcePath),
  { root: join(app.getPath("userData"), "dev-plugin-copies"), log: (message) => console.warn(message) }
);

function createBackendFactory(): BackendTransportFactory {
  const appDir = app.getPath("userData");
  const settingsDirPath = defaultSettingsDirPath(appDir);
  const pluginsDirPath = defaultPluginsDirPath(appDir);
  const pluginsSafeMode = isPluginSafeMode();
  if (app.isPackaged) {
    return {
      mode: "prod-jar",
      create: (callbacks) =>
        new ProdBackendTransport(callbacks, {
          appDir,
          settingsDirPath,
          pluginsDirPath,
          pluginsSafeMode,
          getDisabledPluginIds: () => pluginInventoryService?.getDisabledPluginIds() ?? [],
          getJdbcDriverClassNames: () => jdbcDriverArtifactService?.managedDriverClassNames() ?? [],
          getDevPluginDirs: () => devPluginShadowCopier.prepare()
        })
    };
  }
  const devState = { dependenciesPrepared: false };
  return {
    mode: "dev-maven",
    create: (callbacks) =>
      new DevBackendTransport(callbacks, devState, {
        appDir,
        settingsDirPath,
        pluginsDirPath,
        pluginsSafeMode,
        getDisabledPluginIds: () => pluginInventoryService?.getDisabledPluginIds() ?? [],
        getJdbcDriverClassNames: () => jdbcDriverArtifactService?.managedDriverClassNames() ?? [],
        getDevPluginDirs: () => devPluginShadowCopier.prepare()
      })
  };
}

const backendGateway = new BackendGateway(createBackendFactory());
const dialogService = new DialogMainService();
const menuService = new MenuService();
const fileWatcherService = new FileWatcherMainService({
  watcherFactory: chokidarWatcherFactory,
  webContentsLookup: (id) => {
    const sink = webContents.fromId(id);
    return sink ?? null;
  }
});
let workspaceStore: WorkspaceStore | null = null;
let keybindingsStore: KeybindingsStore | null = null;
let settingsStore: SettingsStore | null = null;
let backupStore: BackupStore | null = null;
let queryExportStore: QueryExportStore | null = null;
let recentFilesStore: RecentFilesStore | null = null;
let queryHistoryStore: QueryHistoryStore | null = null;
let securityService: SecurityService | null = null;
let pluginInventoryService: PluginInventoryService | null = null;
/** What this start did with the bundled plugins; the post-upgrade notification reports the failures. */
let bundledPluginOutcomes: BundledPluginOutcome[] = [];
let jdbcDriverArtifactService: JdbcDriverArtifactService | null = null;
let windowStateStore: WindowStateStore | null = null;
let mainWindow: BrowserWindow | null = null;

const beforeQuitHandler = createBeforeQuitHandler({
  stopBackend: () => backendGateway.stop(),
  flushWorkspace: () => workspaceStore?.flush() ?? Promise.resolve(),
  flushWindowState: () => windowStateStore?.flush() ?? Promise.resolve(),
  requestQuit: () => app.quit()
});

const dockIconPath = join(__dirname, "../../resources/icons/icon-128.png");
const windowIconPath = join(
  __dirname,
  process.platform === "win32" ? "../../resources/icons/icon.ico" : "../../resources/icons/icon-256.png"
);
const dockIcon = nativeImage.createFromPath(dockIconPath);
const windowIcon = nativeImage.createFromPath(windowIconPath);

const MAIN_WINDOW_DEFAULT_WIDTH = 1280;
const MAIN_WINDOW_DEFAULT_HEIGHT = 800;
const MAIN_WINDOW_MIN_WIDTH = 1024;
const MAIN_WINDOW_MIN_HEIGHT = 640;

type MainWindowCreateState = {
  width: number;
  height: number;
  x?: number;
  y?: number;
  maximized: boolean;
};

function intersectsRect(a: Rectangle, b: Rectangle): boolean {
  return a.x < b.x + b.width
    && a.x + a.width > b.x
    && a.y < b.y + b.height
    && a.y + a.height > b.y;
}

function isVisibleOnAnyDisplay(bounds: Rectangle): boolean {
  const displays = screen.getAllDisplays();
  return displays.some((display) => intersectsRect(bounds, display.workArea));
}

function resolveMainWindowCreateState(restoredState: WindowStateSnapshot | null): MainWindowCreateState {
  const fallback: MainWindowCreateState = {
    width: MAIN_WINDOW_DEFAULT_WIDTH,
    height: MAIN_WINDOW_DEFAULT_HEIGHT,
    maximized: false
  };

  if (!restoredState) {
    return fallback;
  }

  const width = Math.max(MAIN_WINDOW_MIN_WIDTH, Math.round(restoredState.bounds.width));
  const height = Math.max(MAIN_WINDOW_MIN_HEIGHT, Math.round(restoredState.bounds.height));
  const x = Math.round(restoredState.bounds.x);
  const y = Math.round(restoredState.bounds.y);
  const candidate: Rectangle = { x, y, width, height };

  if (!isVisibleOnAnyDisplay(candidate)) {
    return {
      ...fallback,
      maximized: restoredState.maximized === true
    };
  }

  return {
    width,
    height,
    x,
    y,
    maximized: restoredState.maximized === true
  };
}

function createMainWindow(restoredState: WindowStateSnapshot | null = null): void {
  const isDarwin = process.platform === "darwin";
  const initialState = resolveMainWindowCreateState(restoredState);

  const window = new BrowserWindow({
    width: initialState.width,
    height: initialState.height,
    ...(initialState.x !== undefined ? { x: initialState.x } : {}),
    ...(initialState.y !== undefined ? { y: initialState.y } : {}),
    minWidth: MAIN_WINDOW_MIN_WIDTH,
    minHeight: MAIN_WINDOW_MIN_HEIGHT,
    show: false,
    frame: isDarwin,
    ...(isDarwin ? { titleBarStyle: "hiddenInset" as const } : {}),
    icon: windowIcon.isEmpty() ? undefined : windowIcon,
    webPreferences: {
      preload: join(__dirname, "../preload/index.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      additionalArguments: devPluginFolders.length > 0 ? [DEV_PLUGINS_WINDOW_ARG] : []
    }
  });

  mainWindow = window;

  if (!windowIcon.isEmpty()) {
    window.setIcon(windowIcon);
  }

  const scheduleWindowStateSave = (): void => {
    if (!windowStateStore || window.isDestroyed() || window.isMinimized()) {
      return;
    }
    const bounds = window.isMaximized() ? window.getNormalBounds() : window.getBounds();
    windowStateStore.scheduleSave({
      bounds,
      maximized: window.isMaximized()
    });
  };

  window.on("move", scheduleWindowStateSave);
  window.on("resize", scheduleWindowStateSave);
  window.on("maximize", scheduleWindowStateSave);
  window.on("unmaximize", scheduleWindowStateSave);
  window.on("close", scheduleWindowStateSave);

  if (initialState.maximized) {
    window.maximize();
  }

  window.once("ready-to-show", () => {
    window.show();
  });

  if (isDev) {
    window.loadURL("http://localhost:5173");
    window.webContents.openDevTools({ mode: "detach" });
    return;
  }

  window.loadFile(join(__dirname, "../renderer/index.html"));
}

app.disableHardwareAcceleration();

app.whenReady().then(async () => {
  const appDataDir = app.getPath("userData");
  const settingsDirPath = defaultSettingsDirPath(appDataDir);
  const pluginsDirPath = defaultPluginsDirPath(appDataDir);
  await Promise.all([
    mkdir(settingsDirPath, { recursive: true }),
    mkdir(join(appDataDir, "libShared"), { recursive: true }),
    mkdir(join(appDataDir, "libNative"), { recursive: true }),
    mkdir(pluginsDirPath, { recursive: true })
  ].map((operation) => operation.catch(() => undefined)));

  // Before this start records its plugin loads: the version the last recorded start ran
  const startVersions = {
    currentVersion: app.getVersion(),
    lastRecordedVersion: recordedAppVersion(defaultPluginLoadHistoryPath(settingsDirPath))
  };
  ipcMain.handle("app:get-start-versions", () => startVersions);

  backendGateway.wireIpc();
  dialogService.wireIpc();
  menuService.wireIpc();
  menuService.setExecuteCommand(async (commandId: string) => {
    if (mainWindow) {
      mainWindow.webContents.send("menu:execute-command", commandId);
    }
  });
  fileWatcherService.wireIpc();
  ipcMain.on("window:minimize", () => mainWindow?.minimize());
  ipcMain.on("window:maximize", () => {
    if (mainWindow?.isMaximized()) {
      mainWindow.unmaximize();
    } else {
      mainWindow?.maximize();
    }
  });
  ipcMain.on("window:close", () => mainWindow?.close());
  ipcMain.handle("window:is-maximized", () => mainWindow?.isMaximized() ?? false);
  ipcMain.handle("app:is-dev", () => isDev);
  ipcMain.handle("window:zoom-in", () => {
    const window = BrowserWindow.getFocusedWindow();
    if (window) {
      const wc = window.webContents;
      wc.setZoomLevel(wc.getZoomLevel() + 1);
    }
  });
  ipcMain.handle("window:zoom-out", () => {
    const window = BrowserWindow.getFocusedWindow();
    if (window) {
      const wc = window.webContents;
      wc.setZoomLevel(wc.getZoomLevel() - 1);
    }
  });
  ipcMain.handle("window:zoom-reset", () => {
    const window = BrowserWindow.getFocusedWindow();
    if (window) {
      window.webContents.setZoomLevel(0);
    }
  });
  ipcMain.handle("window:undo", () => {
    const window = BrowserWindow.getFocusedWindow();
    window?.webContents.undo();
  });
  ipcMain.handle("window:redo", () => {
    const window = BrowserWindow.getFocusedWindow();
    window?.webContents.redo();
  });
  ipcMain.handle("window:cut", () => {
    const window = BrowserWindow.getFocusedWindow();
    window?.webContents.cut();
  });
  ipcMain.handle("window:copy", () => {
    const window = BrowserWindow.getFocusedWindow();
    window?.webContents.copy();
  });
  ipcMain.handle("window:paste", () => {
    const window = BrowserWindow.getFocusedWindow();
    window?.webContents.paste();
  });
  ipcMain.handle("window:select-all", () => {
    const window = BrowserWindow.getFocusedWindow();
    window?.webContents.selectAll();
  });
  ipcMain.handle("window:reload", (event) => {
    // The window that asked, also when it isn't focused (Restart Backend and Reload reloads after a restart that takes seconds)
    const window = BrowserWindow.fromWebContents(event.sender) ?? BrowserWindow.getFocusedWindow();
    if (window) {
      window.reload();
    }
  });
  ipcMain.handle("window:force-reload", () => {
    const window = BrowserWindow.getFocusedWindow();
    if (window) {
      window.webContents.reloadIgnoringCache();
    }
  });
  ipcMain.handle("window:toggle-full-screen", () => {
    const window = BrowserWindow.getFocusedWindow();
    if (window) {
      window.setFullScreen(!window.isFullScreen());
    }
  });
  ipcMain.handle("window:toggle-dev-tools", () => {
    const window = BrowserWindow.getFocusedWindow();
    if (window) {
      if (window.webContents.isDevToolsOpened()) {
        window.webContents.closeDevTools();
      } else {
        window.webContents.openDevTools({ mode: "detach" });
      }
    }
  });
  ipcMain.handle("shell:show-item-in-folder", async (_event, { uri }: { uri: string }) => {
    try {
      const filePath = fileUriToPath(uri);
      shell.showItemInFolder(filePath);
      return { success: true };
    } catch {
      return { success: false };
    }
  });
  ipcMain.handle("shell:open-path", async (_event, { uri }: { uri: string }) => {
    try {
      const filePath = fileUriToPath(uri);
      const result = await shell.openPath(filePath);
      if (result) {
        return { success: false, error: result };
      }
      return { success: true };
    } catch (err) {
      return { success: false, error: String(err) };
    }
  });
  ipcMain.handle("app:get-dir", () => app.getPath("userData"));
  ipcMain.handle("app:get-memory-usage", () => {
    const usage = memoryUsage();
    return { heapUsed: usage.heapUsed, heapTotal: usage.heapTotal, rss: usage.rss };
  });
  ipcMain.handle("app:get-about-metadata", () => {
    return {
      appVersion: app.getVersion(),
      electronVersion: versions.electron,
      chromiumVersion: versions.chrome,
      nodeVersion: versions.node,
      platform: process.platform,
      arch: process.arch
    };
  });
  ipcMain.handle("app:get-desktop-changelog", async () => {
    try {
      const changelogPath = join(app.getAppPath(), "CHANGELOG.md");
      return await readFile(changelogPath, "utf8");
    } catch {
      return app.isPackaged ? null : developmentChangelog(app.getAppPath());
    }
  });
  ipcMain.handle("app:fetch-queryeer-releases", async () => {
    try {
      const response = await fetch(queryeerReleasesUrl, {
        headers: {
          Accept: "application/vnd.github+json",
          "User-Agent": `Queryeer/${app.getVersion()}`
        }
      });
      if (!response.ok) {
        return { ok: false, releases: [] };
      }
      return { ok: true, releases: await response.json() };
    } catch {
      return { ok: false, releases: [] };
    }
  });
  ipcMain.handle("shell:open-external", async (_event, { url }: { url: string }) => {
    await shell.openExternal(url);
  });
  wireExpressionEvaluatorIpc(ipcMain);

  const sendWindowState = () => {
    if (!mainWindow) {
      return;
    }
    mainWindow.webContents.send("window:state-changed", {
      maximized: mainWindow.isMaximized()
    });
  };

  app.on("browser-window-created", (_event, window) => {
    if (window !== mainWindow) {
      return;
    }
    window.on("maximize", sendWindowState);
    window.on("unmaximize", sendWindowState);
  });
  workspaceStore = new WorkspaceStore({
    workspaceFilePath: defaultWorkspaceFilePath(app.getPath("userData"))
  });
  workspaceStore.wireIpc();
  keybindingsStore = new KeybindingsStore({
    keybindingsFilePath: defaultKeybindingsFilePath(app.getPath("userData"))
  });
  keybindingsStore.wireIpc();
  settingsStore = new SettingsStore({
    settingsDirPath
  });
  settingsStore.wireIpc();
  windowStateStore = new WindowStateStore({
    windowStatePath: defaultWindowStatePath(app.getPath("userData"))
  });
  backupStore = new BackupStore({
    backupsDir: defaultBackupsDir(app.getPath("userData"))
  });
  backupStore.wireIpc();
  queryExportStore = new QueryExportStore(defaultExportsDir(app.getPath("userData")));
  queryExportStore.wireIpc();
  recentFilesStore = new RecentFilesStore({
    recentFilesPath: defaultRecentFilesPath(app.getPath("userData"))
  });
  recentFilesStore.wireIpc();
  queryHistoryStore = new QueryHistoryStore({
    historyDir: defaultQueryHistoryDir(app.getPath("userData"))
  });
  queryHistoryStore.wireIpc();
  securityService = new SecurityService(
    new VaultStore({
      securityDirPath: defaultSecurityDirPath(app.getPath("userData"))
    }),
    {
      onSessionOpen: async (params) => {
        await backendGateway.notifySecuritySessionOpen(params);
      },
      onSessionClose: async (params) => {
        await backendGateway.notifySecuritySessionClose(params);
      },
      onVaultChanged: async (params) => {
        await backendGateway.notifySecurityVaultChanged(params);
      }
    }
  );
  backendGateway.setOnTransportDiedHook(() => {
    return securityService?.invalidateBackendSession();
  });
  securityService.wireIpc();
  const assistantHttpService = new AssistantHttpService({
    resolveSecret: (secretRef) => securityService!.resolveSecret(secretRef)
  });
  assistantHttpService.wireIpc();
  pluginInventoryService = new PluginInventoryService({
    pluginsDir: pluginsDirPath,
    lockfilePath: defaultPluginsLockfilePath(settingsDirPath),
    isSafeMode: isPluginSafeMode,
    metadataCacheDir: defaultMetadataCacheDirPath(appDataDir)
  });
  await pluginInventoryService.initialize();
  // Before the backend starts and the frontends load, so the bundled versions are the ones that run
  try {
    const resourcesPath = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
    bundledPluginOutcomes = await pluginInventoryService.installBundled(resolveBundledPluginsDir(resourcesPath, app.isPackaged));
    for (const outcome of bundledPluginOutcomes) {
      if (outcome.result === "failed") {
        console.warn(`[plugins] Bundled plugin ${outcome.id} ${outcome.version} was not installed: ${outcome.reason}`);
      }
    }
  } catch (error) {
    console.error("[plugins] Installing the bundled plugins failed", error);
  }
  ipcMain.handle("plugins:get-inventory", async () => ({
    ...(await pluginInventoryService!.getInventory()),
    developmentPlugins: describeDevPluginFolders(devPluginFolders)
  }));
  ipcMain.handle("plugins:set-enabled", async (_event, params: { pluginId: string; enabled: boolean }) => {
    return pluginInventoryService!.setEnabled(params.pluginId, params.enabled);
  });
  ipcMain.handle("plugins:uninstall", async (_event, params: { pluginId: string }) => {
    return pluginInventoryService!.uninstall(params.pluginId);
  });
  // The plugin catalog the release bundles from; QUERYEER_PLUGIN_CATALOG_URL reads another, e.g. a local test catalog
  let backendJava: { version: number | undefined } | undefined;
  const marketplaceService = new MarketplaceService({
    catalogUrl: process.env.QUERYEER_PLUGIN_CATALOG_URL?.trim() || bundledPluginsConfig.catalogUrl,
    cacheDir: join(app.getPath("userData"), "plugin-catalog"),
    appVersion: app.getVersion(),
    javaFeatureVersion: () => {
      backendJava ??= {
        version: backendJavaFeatureVersion(app.isPackaged, (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath)
      };
      return backendJava.version;
    },
    // With the developer folders: a plugin from one meets a catalog plugin's dependency, as it replaces the installed one
    inventory: {
      getInventory: async () => ({ ...(await pluginInventoryService!.getInventory()), developmentPlugins: describeDevPluginFolders(devPluginFolders) }),
      installFromZip: (zipFilePath, options) => pluginInventoryService!.installFromZip(zipFilePath, options)
    },
    fetch: (url, init) => net.fetch(url, init)
  });
  ipcMain.handle("plugins:install-from-zip", async (_event, params: { zipFilePath: string; confirmedSha256?: string }) => {
    return installZipByHand(
      {
        verify: (zipFilePath) => marketplaceService.verifyZip(zipFilePath),
        install: (zipFilePath, options) => pluginInventoryService!.installFromZip(zipFilePath, options)
      },
      {
        zipFilePath: String(params?.zipFilePath ?? ""),
        ...(typeof params?.confirmedSha256 === "string" ? { confirmedSha256: params.confirmedSha256 } : {})
      }
    );
  });
  ipcMain.handle("marketplace:get-state", async () => marketplaceService.getState());
  ipcMain.handle("marketplace:check", async (_event, params?: { force?: boolean }) => marketplaceService.check({ force: params?.force === true }));
  ipcMain.handle("marketplace:install", async (_event, params: { pluginId: string }) => {
    return marketplaceService.install(String(params?.pluginId ?? ""));
  });
  // Nothing installed loads in safe mode, so it would look like everything broke. A development run shares the app
  // data with the installed app but reports the last release's version, so switching between them would look like
  // upgrades; it records only when trying a bundle (QUERYEER_BUNDLED_PLUGINS_DIR).
  const recordsPluginLoads = () => !isPluginSafeMode() && (app.isPackaged || Boolean(process.env.QUERYEER_BUNDLED_PLUGINS_DIR));
  // What this start's bundled plugins did: installed, upgraded, or left as they were
  ipcMain.handle("plugins:get-bundled-outcomes", () => bundledPluginOutcomes);
  ipcMain.handle("plugins:upgrade-report-pending", async () => {
    return recordsPluginLoads() && isFirstStartOfVersion(defaultPluginLoadHistoryPath(settingsDirPath), app.getVersion());
  });
  ipcMain.handle("plugins:record-loads", async (_event, observed: ObservedPluginLoad[]) => {
    if (!recordsPluginLoads() || !Array.isArray(observed)) {
      return null;
    }
    const inventory = await pluginInventoryService!.getInventory();
    const developmentIds = new Set(loadableDevPlugins(devPluginFolders).map((plugin) => plugin.id));
    return recordPluginLoads({
      historyPath: defaultPluginLoadHistoryPath(settingsDirPath),
      appVersion: app.getVersion(),
      loads: installedPluginLoads(inventory.plugins, observed, developmentIds),
      bundled: bundledPluginOutcomes
    });
  });
  ipcMain.handle("plugins:get-frontend-targets", async () => {
    if (isPluginSafeMode()) {
      return [];
    }
    const inventory = await pluginInventoryService!.getInventory();
    const enabledPluginIds = new Set(inventory.plugins.filter((plugin) => plugin.enabled).map((plugin) => plugin.id));
    // A developer folder replaces an installed plugin with the same id, both halves, even when it has only one of them;
    // the backend does the same from the same plugin.json ids. It is always enabled.
    const loadable = loadableDevPlugins(devPluginFolders);
    const development = discoverFrontendPluginFolders(loadable.map((plugin) => plugin.sourcePath));
    const developmentIds = new Set(loadable.map((plugin) => plugin.id));
    const managed = (await discoverExternalFrontendPlugins(pluginsDirPath))
      .filter((plugin) => enabledPluginIds.has(plugin.id) && !developmentIds.has(plugin.id));
    return checkFrontendCompatibility([...development, ...managed], app.getVersion(), isReleaseBuild(app.getAppPath(), app.isPackaged));
  });
  const driverService = new JdbcDriverArtifactService({
    appDir: appDataDir,
    settingsDir: settingsDirPath,
    trashArtifact: (path) => shell.trashItem(path)
  });
  await driverService.initialize();
  jdbcDriverArtifactService = driverService;
  ipcMain.handle("jdbc-drivers:list", async (_event, contributions: unknown) => {
    return driverService.list(contributions);
  });
  ipcMain.handle("jdbc-drivers:check", async (_event, contributions: unknown) => {
    return driverService.check(contributions);
  });
  ipcMain.handle("jdbc-drivers:approve", async (_event, contribution: unknown) => {
    return driverService.approve(contribution);
  });
  ipcMain.handle("jdbc-drivers:install", async (_event, contribution: unknown, artifactId?: unknown) => {
    return driverService.install(contribution, artifactId);
  });
  ipcMain.handle("jdbc-drivers:update", async (_event, contribution: unknown, artifactId?: unknown) => {
    return driverService.update(contribution, artifactId);
  });
  ipcMain.handle("jdbc-drivers:remove", async (_event, contribution: unknown, artifactId?: unknown) => {
    return driverService.remove(contribution, artifactId);
  });
  ipcMain.handle("jdbc-drivers:restore", async (_event, contribution: unknown, disabledSetId: unknown) => {
    return driverService.restore(contribution, disabledSetId);
  });
  ipcMain.handle("jdbc-drivers:discard-retained", async (_event, contribution: unknown, disabledSetId: unknown) => {
    return driverService.discardRetainedSet(contribution, disabledSetId);
  });
  ipcMain.handle("jdbc-drivers:restart-backend", async () => {
    return backendGateway.restart(() => driverService.applyPending());
  });
  // The public restart (D2): also applies pending driver changes, and re-copies developer plugin folders on start
  ipcMain.handle("backend:restart", async () => {
    return backendGateway.restart(() => driverService.applyPending());
  });
  ipcMain.handle("file:read", async (_event, { uri }: { uri: string }) => {
    try {
      const filePath = fileUriToPath(uri);
      const MAX_FILE_SIZE_BYTES = 512 * 1024 * 1024;
      const stats = await stat(filePath);
      if (stats.size > MAX_FILE_SIZE_BYTES) {
        return { success: false, content: "", tooLarge: true, fileSizeBytes: stats.size };
      }
      const content = await readFile(filePath, "utf8");
      return { success: true, content };
    } catch {
      return { success: false, content: "" };
    }
  });
  ipcMain.handle("file:write", async (_event, { uri, content }: { uri: string; content: string }) => {
    try {
      const filePath = fileUriToPath(uri);
      await writeFile(filePath, content, "utf8");
      return { success: true };
    } catch {
      return { success: false };
    }
  });
  ipcMain.handle("fs:read-dir", async (_event, { uri }: { uri: string }) => {
    try {
      const dirPath = fileUriToPath(uri);
      const entries = await readdir(dirPath, { withFileTypes: true });
      const items = await Promise.all(
        entries.map(async (entry) => {
          const fullPath = join(dirPath, entry.name);
          try {
            const stats = await stat(fullPath);
            return {
              name: entry.name,
              isDirectory: entry.isDirectory(),
              isFile: entry.isFile(),
              size: stats.size,
              modified: stats.mtime.toISOString()
            };
          } catch {
            return null;
          }
        })
      );
      return { success: true, items: items.filter(Boolean) };
    } catch {
      return { success: false, items: [] };
    }
  });
  ipcMain.handle("fs:get-stat", async (_event, { uri }: { uri: string }) => {
    try {
      const filePath = fileUriToPath(uri);
      const stats = await stat(filePath);
      return {
        success: true,
        stat: {
          isDirectory: stats.isDirectory(),
          isFile: stats.isFile(),
          size: stats.size,
          modified: stats.mtime.toISOString()
        }
      };
    } catch {
      return { success: false, stat: null };
    }
  });
  void backendGateway.start();

  if (process.platform === "darwin" && app.dock && !dockIcon.isEmpty()) {
    app.dock.setIcon(dockIcon);
  } else if (process.platform === "win32") {
    app.setAppUserModelId("com.queryeer.desktop");
  }

  if (isDev) {
    void installExtension(REACT_DEVELOPER_TOOLS)
      .then((extension) => console.log(`Added Extension: ${extension.name}`))
      .catch((error: unknown) => console.log("An error occurred:", error));
  }

  const persistedWindowState = await windowStateStore.read();
  createMainWindow(persistedWindowState);
  sendWindowState();

  if (mainWindow) {
    const win = mainWindow;
    backendGateway.setRendererSink((method, params) => {
      if (!win.isDestroyed()) {
        win.webContents.send("query:event", { method, params });
      }
    });
    backendGateway.setMetadataCacheChangedSink((notification) => {
      if (!win.isDestroyed()) {
        win.webContents.send("backend:metadata-cache-changed", notification);
      }
    });
    backendGateway.setStatusChangedSink((status) => {
      if (!win.isDestroyed()) {
        win.webContents.send("backend:status-changed", status);
      }
    });
  }

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      void (async () => {
        const persistedState = await windowStateStore?.read() ?? null;
        createMainWindow(persistedState);
      })();
    }
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") {
    app.quit();
  }
});

app.on("before-quit", (event) => {
  beforeQuitHandler(event);
});

/**
 * A development run has no CHANGELOG.md next to the app (the release generates it): one made of the hand-written release
 * notes (`queryeer-desktop/release-notes/<version>.md`), newest first, which are always current; else the one
 * `npm run dist:dir` last generated. So About and What's New show something.
 */
async function developmentChangelog(appPath: string): Promise<string | null> {
  return (await releaseNotesChangelog(appPath)) ?? (await readFile(join(appPath, "dist", "generated", "CHANGELOG.md"), "utf8").catch(() => null));
}

async function releaseNotesChangelog(appPath: string): Promise<string | null> {
  const notesDir = join(appPath, "..", "..", "release-notes");
  try {
    const versions = (await readdir(notesDir))
      .map((file) => /^(\d+\.\d+\.\d+)\.md$/.exec(file)?.[1])
      .filter((version): version is string => version !== undefined)
      .sort((left, right) => right.localeCompare(left, undefined, { numeric: true }));
    const sections = await Promise.all(versions.map(async (version) => `## v${version}\n\n${(await readFile(join(notesDir, `${version}.md`), "utf8")).trim()}\n`));
    return sections.length > 0 ? `# Queryeer Changelog\n\n${sections.join("\n")}` : null;
  } catch {
    return null;
  }
}
