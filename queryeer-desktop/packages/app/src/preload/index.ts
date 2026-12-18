import { contextBridge, ipcRenderer } from "electron";
import { DEV_PLUGINS_WINDOW_ARG } from "../shared/dev-plugins.js";
import type {
  BackendGatewayStatus,
  FileChangeNotification,
  FileCloseParams,
  FileCloseResult,
  EngineInvokeParams,
  EngineInvokeResult,
  PluginInvokeParams,
  PluginInvokeResult,
  FileOpenParams,
  FileOpenResult,
  QueryCancelParams,
  QueryCancelResult,
  QueryExecuteParams,
  QueryExecuteResult,
  QueryLargeValueReadParams,
  QueryLargeValueReadResult,
  MetadataCacheChangedNotification,
  QueryOutputArtifact
} from "@queryeer/api/backend/index.js";
import type { QueryHistoryAppendParams, QueryHistoryLimits, QueryHistoryListEntry } from "@queryeer/api/shell/QueryHistory.js";
import type {
  FileWatcherEvent,
  FileWatcherWatchOptions
} from "@queryeer/api/files/FileWatcher.js";
import type { ExternalFrontendPluginManifest } from "@queryeer/api/plugin/ExternalFrontendPluginManifest.js";
import type {
  BundledPluginOutcome,
  ManagedPluginInstallResult,
  ManagedPluginInventory,
  ManagedPluginSetEnabledResult,
  ManagedPluginUninstallResult,
  ObservedPluginLoad,
  PluginUpgradeReport
} from "@queryeer/api/plugin/PluginInventory.js";
import type { MarketplaceState } from "@queryeer/api/plugin/PluginMarketplace.js";
import type { WorkspaceSnapshot } from "@queryeer/api/workspace/WorkspaceSnapshot.js";
import type { UserKeybindingsDocument } from "@queryeer/api/commands/Keybindings.js";
import type {
  SettingsIndexDocument,
  SettingsModuleDocument
} from "@queryeer/api/settings/SettingsDocuments.js";
import type {
  SecurityMasterPasswordStorage,
  SecurityStatus
} from "@queryeer/api/security/Security.js";
import type {
  AssistantChatRequest,
  AssistantChatResponse,
  AssistantListModelsRequest,
  AssistantListModelsResponse
} from "@queryeer/api/assistant/Assistant.js";
import type {
  JdbcDriverOperationResult,
  JdbcDriverBackendRestartResult,
  JdbcDriverStatus,
  RegisteredJdbcManagedDriverContribution
} from "@queryeer/api/queryengine/JdbcDriverExtension.js";

type DialogShowMessageOptions = {
  title: string;
  message: string;
  severity?: "info" | "warning" | "error";
  detail?: string;
  options?: { label: string; value: string }[];
};

type DialogShowOpenOptions = {
  title?: string;
  defaultPath?: string;
  filters?: { name: string; extensions: string[] }[];
  multiSelections?: boolean;
};

type DialogShowFolderOptions = {
  title?: string;
  defaultPath?: string;
};

type DialogShowSaveOptions = {
  title?: string;
  defaultPath?: string;
  filters?: { name: string; extensions: string[] }[];
};

type QueryEvent = { method: string; params: unknown };

type RecentFileEntry = {
  uri: string;
  lastOpenedAt: string;
};

type AppShellApi = {
  platform: NodeJS.Platform;
  version: string;
  readFile: (uri: string) => Promise<{ success: boolean; content: string }>;
  writeFile: (uri: string, content: string) => Promise<{ success: boolean }>;
  getBackendStatus: () => Promise<BackendGatewayStatus>;
  toggleBackendTrace: (enabled: boolean) => Promise<void>;
  setLogFlow: (enabled: boolean) => Promise<void>;
  clearBackendLogs: () => Promise<void>;
  getMemoryUsage: () => Promise<{ heapUsed: number; heapTotal: number; rss: number }>;
  getAboutMetadata: () => Promise<{
    appVersion: string;
    electronVersion: string;
    chromiumVersion: string;
    nodeVersion: string;
    platform: string;
    arch: string;
  }>;
  getDesktopChangelog: () => Promise<string | null>;
  fetchQueryeerReleases: () => Promise<{ ok: boolean; releases: unknown }>;
  fetchBackendPluginChangelogs: () => Promise<{ plugins: Array<{ pluginId: string; pluginName: string; version: string; changelog: string }> }>;
  getExternalFrontendPlugins: () => Promise<ExternalFrontendPluginManifest[]>;
  getPluginInventory: () => Promise<ManagedPluginInventory>;
  setPluginEnabled: (params: { pluginId: string; enabled: boolean }) => Promise<ManagedPluginSetEnabledResult>;
  installPluginFromZip: (params: { zipFilePath: string; confirmedSha256?: string }) => Promise<ManagedPluginInstallResult>;
  uninstallPlugin: (params: { pluginId: string }) => Promise<ManagedPluginUninstallResult>;
  recordPluginLoads: (observed: ObservedPluginLoad[]) => Promise<PluginUpgradeReport | null>;
  isPluginUpgradeReportPending: () => Promise<boolean>;
  getStartVersions: () => Promise<{ currentVersion: string; lastRecordedVersion?: string }>;
  getBundledPluginOutcomes: () => Promise<BundledPluginOutcome[]>;
  getMarketplaceState: () => Promise<MarketplaceState>;
  checkMarketplace: (params?: { force?: boolean }) => Promise<MarketplaceState>;
  installFromMarketplace: (params: { pluginId: string }) => Promise<ManagedPluginInstallResult>;
  listJdbcDrivers: (contributions: RegisteredJdbcManagedDriverContribution[]) => Promise<JdbcDriverStatus[]>;
  checkJdbcDrivers: (contributions: RegisteredJdbcManagedDriverContribution[]) => Promise<JdbcDriverStatus[]>;
  /** Records that the user approved core installing this plugin driver. Install and update refuse an unapproved one. */
  approveJdbcDriver: (contribution: RegisteredJdbcManagedDriverContribution) => Promise<JdbcDriverOperationResult>;
  installJdbcDriver: (contribution: RegisteredJdbcManagedDriverContribution, artifactId?: string) => Promise<JdbcDriverOperationResult>;
  updateJdbcDriver: (contribution: RegisteredJdbcManagedDriverContribution, artifactId?: string) => Promise<JdbcDriverOperationResult>;
  removeJdbcDriver: (contribution: RegisteredJdbcManagedDriverContribution, artifactId?: string) => Promise<JdbcDriverOperationResult>;
  restoreJdbcDriver: (contribution: RegisteredJdbcManagedDriverContribution, disabledSetId: string) => Promise<JdbcDriverOperationResult>;
  discardJdbcDriverRetainedSet: (contribution: RegisteredJdbcManagedDriverContribution, disabledSetId: string) => Promise<JdbcDriverOperationResult>;
  restartBackendForJdbcDrivers: () => Promise<JdbcDriverBackendRestartResult>;
  restartBackend: () => Promise<JdbcDriverBackendRestartResult>;
  hasDevelopmentPlugins: boolean;
  executeBackendQuery: (params: QueryExecuteParams) => Promise<QueryExecuteResult>;
  cancelBackendQuery: (params: QueryCancelParams) => Promise<QueryCancelResult>;
  readBackendLargeValue: (params: QueryLargeValueReadParams) => Promise<QueryLargeValueReadResult>;
  invokeBackendEngine: (params: EngineInvokeParams) => Promise<EngineInvokeResult>;
  invokeBackendPlugin: (params: PluginInvokeParams, options?: { timeoutMs?: number }) => Promise<PluginInvokeResult>;
  /** The Metadata panel's requests (`metadataCache.*`). Since 0.26.0. */
  requestMetadataCache: (
    method: "metadataCache.list" | "metadataCache.refresh" | "metadataCache.clear" | "metadataCache.setPaused",
    params?: unknown
  ) => Promise<{ result?: unknown; error?: { code: string; message: string } }>;
  /** `metadataCache.changed` notifications of every plugin's cache. Since 0.26.0. */
  onMetadataCacheChanged: (listener: (notification: MetadataCacheChangedNotification) => void) => () => void;
  openBackendFile: (params: FileOpenParams) => Promise<FileOpenResult>;
  closeBackendFile: (params: FileCloseParams) => Promise<FileCloseResult>;
  notifyBackendFileChange: (params: FileChangeNotification) => Promise<void>;
  notifyBackendSettingsModuleChanged: (params: { moduleId: string; version: number }) => Promise<void>;
  getWorkspace: () => Promise<WorkspaceSnapshot>;
  saveWorkspace: (snapshot: WorkspaceSnapshot) => Promise<{ accepted: boolean }>;
  getUserKeybindings: () => Promise<UserKeybindingsDocument>;
  saveUserKeybindings: (document: UserKeybindingsDocument) => Promise<{ accepted: boolean }>;
  getSettingsIndex: () => Promise<SettingsIndexDocument>;
  getSettingsModule: (params: { moduleId: string; strict?: boolean }) => Promise<SettingsModuleDocument>;
  saveSettingsIndex: (document: SettingsIndexDocument) => Promise<{ accepted: boolean }>;
  saveSettingsModule: (params: { moduleId: string; document: SettingsModuleDocument }) => Promise<{ accepted: boolean }>;
  getSecurityStatus: () => Promise<SecurityStatus>;
  unlockSecurity: (params: {
    masterPassword: string;
    masterPasswordStorage: SecurityMasterPasswordStorage;
  }) => Promise<{ accepted: boolean; reason?: string }>;
  unlockSecurityWithStored: () => Promise<{ accepted: boolean; reason?: string }>;
  lockSecurity: () => Promise<{ accepted: boolean }>;
  storeSecret: (params: { plaintext: string; secretRef?: string }) => Promise<{ secretRef: string }>;
  resolveSecret: (params: { secretRef: string }) => Promise<{ found: boolean; plaintext?: string }>;
  deleteSecret: (params: { secretRef: string }) => Promise<{ deleted: boolean }>;
  copySecret: (params: { secretRef: string }) => Promise<{ found: boolean; secretRef?: string }>;
  rotateSecurityMasterPassword: (params: {
    oldMasterPassword: string;
    newMasterPassword: string;
    masterPasswordStorage: SecurityMasterPasswordStorage;
  }) => Promise<{ accepted: boolean; reason?: string }>;
  listAssistantModels: (params: AssistantListModelsRequest) => Promise<AssistantListModelsResponse>;
  completeAssistantChat: (params: AssistantChatRequest) => Promise<AssistantChatResponse>;
  saveWorkspaceBackup: (params: {
    fileId: string;
    text: string;
  }) => Promise<{ backupUri: string }>;
  purgeWorkspaceBackups: (params: { fileId: string }) => Promise<{ purged: number }>;
  listWorkspaceBackups: (params: {
    fileId: string;
  }) => Promise<{ backupPaths: string[] }>;
  readLatestWorkspaceBackup: (params: {
    fileId: string;
  }) => Promise<{ text: string; savedAt: string; backupUri: string } | null>;
  readDir: (params: {
    uri: string;
  }) => Promise<{
    success: boolean;
    items: { name: string; isDirectory: boolean; isFile: boolean; size: number; modified: string }[];
  }>;
  getStat: (params: {
    uri: string;
  }) => Promise<{
    success: boolean;
    stat: { isDirectory: boolean; isFile: boolean; size: number; modified: string } | null;
  }>;
  watchFile: (params: {
    uri: string;
    options: FileWatcherWatchOptions;
  }) => Promise<{ subscriptionId: string }>;
  unwatchFile: (params: { subscriptionId: string }) => Promise<{ removed: boolean }>;
  muteFileWatcherPath: (params: { uri: string; durationMs: number }) => Promise<{ muted: boolean }>;
  onFileWatcherEvent: (
    listener: (params: { subscriptionId: string; event: FileWatcherEvent }) => void
  ) => () => void;
  onMenuExecuteCommand: (listener: (commandId: string) => void) => () => void;
  onQueryEvent: (listener: (event: QueryEvent) => void) => () => void;
  onBackendStatusChanged: (listener: (status: BackendGatewayStatus) => void) => () => void;
  showDialogMessage: (options: DialogShowMessageOptions) => Promise<{ action: string }>;
  showDialogOpen: (options: DialogShowOpenOptions) => Promise<{ canceled: boolean; filePaths: string[] }>;
  showOpenFolder: (options?: DialogShowFolderOptions) => Promise<{ canceled: boolean; folderPath?: string }>;
  showDialogSave: (options: DialogShowSaveOptions) => Promise<{ canceled: boolean; filePath?: string }>;
  buildMenu: (menuItems: unknown[], commands: unknown[]) => Promise<{ success: boolean }>;
  rebuildMenu: () => Promise<{ success: boolean }>;
  windowMinimize: () => void;
  windowMaximize: () => void;
  windowClose: () => void;
  isWindowMaximized: () => Promise<boolean>;
  isDev: () => Promise<boolean>;
  onWindowStateChanged: (listener: (state: { maximized: boolean }) => void) => () => void;
  zoomIn: () => Promise<void>;
  zoomOut: () => Promise<void>;
  zoomReset: () => Promise<void>;
  undo: () => Promise<void>;
  redo: () => Promise<void>;
  cut: () => Promise<void>;
  copy: () => Promise<void>;
  paste: () => Promise<void>;
  selectAll: () => Promise<void>;
  reloadWindow: () => Promise<void>;
  forceReloadWindow: () => Promise<void>;
  toggleFullScreen: () => Promise<void>;
  toggleDevTools: () => Promise<void>;
  showItemInFolder: (uri: string) => Promise<{ success: boolean }>;
  openPath: (uri: string) => Promise<{ success: boolean; error?: string }>;
  getAppDir: () => Promise<string>;
  openExternal: (url: string) => Promise<void>;
  getRecentFiles: () => Promise<RecentFileEntry[]>;
  addRecentFile: (uri: string, maxCount?: number) => Promise<{ accepted: boolean }>;
  removeRecentFile: (uri: string) => Promise<{ removed: boolean }>;
  clearRecentFiles: () => Promise<{ cleared: boolean }>;
  appendQueryHistory: (params: QueryHistoryAppendParams) => Promise<{ accepted: boolean }>;
  listQueryHistory: () => Promise<QueryHistoryListEntry[]>;
  getQueryHistoryPlans: (entryId: string) => Promise<QueryOutputArtifact[] | null>;
  removeQueryHistory: (entryIds: string[]) => Promise<{ removed: boolean }>;
  clearQueryHistory: () => Promise<{ cleared: boolean }>;
  configureQueryHistory: (limits: QueryHistoryLimits) => Promise<{ applied: boolean }>;
  openExportStream: (params: { executionId: string; resultSetIndex: number; targetPath?: string }) => Promise<void>;
  appendExportChunk: (params: {
    executionId: string;
    resultSetIndex: number;
    rows: unknown[][];
  }) => Promise<void>;
  appendExportText: (params: {
    executionId: string;
    resultSetIndex: number;
    text: string;
  }) => Promise<void>;
  finalizeExportStream: (params: {
    executionId: string;
    resultSetIndex: number;
  }) => Promise<{ exportPath: string }>;
  discardExportStream: (params: { executionId: string; resultSetIndex: number }) => Promise<void>;
  evaluateExpression: (params: {
    expression: string;
    context: Record<string, unknown>;
    functions: Record<string, unknown>;
    timeoutMs: number;
    source?: string;
  }) => Promise<unknown>;
  evaluateExpressionSync: (params: {
    expression: string;
    context: Record<string, unknown>;
    functions: Record<string, unknown>;
    timeoutMs: number;
    source?: string;
  }) => { ok: true; result: unknown } | { ok: false; message: string };
};

const appShellApi: AppShellApi = {
  platform: process.platform,
  version: "0.1.0",
  readFile: async (uri: string) => {
    return ipcRenderer.invoke("file:read", { uri });
  },
  writeFile: async (uri: string, content: string) => {
    return ipcRenderer.invoke("file:write", { uri, content });
  },
  getBackendStatus: async () => {
    return ipcRenderer.invoke("backend:get-status");
  },
  toggleBackendTrace: async (enabled: boolean) => {
    return ipcRenderer.invoke("backend:toggle-trace", enabled);
  },
  setLogFlow: async (enabled: boolean) => {
    return ipcRenderer.invoke("backend:set-log-flow", enabled);
  },
  clearBackendLogs: async () => {
    return ipcRenderer.invoke("backend:clear-logs");
  },
  getMemoryUsage: async () => {
    return ipcRenderer.invoke("app:get-memory-usage");
  },
  getAboutMetadata: async () => {
    return ipcRenderer.invoke("app:get-about-metadata");
  },
  getDesktopChangelog: async () => {
    return ipcRenderer.invoke("app:get-desktop-changelog");
  },
  fetchQueryeerReleases: async () => {
    return ipcRenderer.invoke("app:fetch-queryeer-releases");
  },
  fetchBackendPluginChangelogs: async () => {
    return ipcRenderer.invoke("backend:fetch-plugin-changelogs");
  },
  getExternalFrontendPlugins: async () => {
    return ipcRenderer.invoke("plugins:get-frontend-targets");
  },
  getPluginInventory: async () => {
    return ipcRenderer.invoke("plugins:get-inventory");
  },
  setPluginEnabled: async (params) => {
    return ipcRenderer.invoke("plugins:set-enabled", params);
  },
  installPluginFromZip: async (params) => {
    return ipcRenderer.invoke("plugins:install-from-zip", params);
  },
  uninstallPlugin: async (params) => {
    return ipcRenderer.invoke("plugins:uninstall", params);
  },
  recordPluginLoads: async (observed) => {
    return ipcRenderer.invoke("plugins:record-loads", observed);
  },
  isPluginUpgradeReportPending: async () => {
    return ipcRenderer.invoke("plugins:upgrade-report-pending");
  },
  getStartVersions: async () => {
    return ipcRenderer.invoke("app:get-start-versions");
  },
  getBundledPluginOutcomes: async () => {
    return ipcRenderer.invoke("plugins:get-bundled-outcomes");
  },
  getMarketplaceState: async () => {
    return ipcRenderer.invoke("marketplace:get-state");
  },
  checkMarketplace: async (params) => {
    return ipcRenderer.invoke("marketplace:check", params);
  },
  installFromMarketplace: async (params) => {
    return ipcRenderer.invoke("marketplace:install", params);
  },
  listJdbcDrivers: async (contributions) => {
    return ipcRenderer.invoke("jdbc-drivers:list", contributions);
  },
  checkJdbcDrivers: async (contributions) => {
    return ipcRenderer.invoke("jdbc-drivers:check", contributions);
  },
  approveJdbcDriver: async (contribution) => {
    return ipcRenderer.invoke("jdbc-drivers:approve", contribution);
  },
  installJdbcDriver: async (contribution, artifactId) => {
    return ipcRenderer.invoke("jdbc-drivers:install", contribution, artifactId);
  },
  updateJdbcDriver: async (contribution, artifactId) => {
    return ipcRenderer.invoke("jdbc-drivers:update", contribution, artifactId);
  },
  removeJdbcDriver: async (contribution, artifactId) => {
    return ipcRenderer.invoke("jdbc-drivers:remove", contribution, artifactId);
  },
  restoreJdbcDriver: async (contribution, disabledSetId) => {
    return ipcRenderer.invoke("jdbc-drivers:restore", contribution, disabledSetId);
  },
  discardJdbcDriverRetainedSet: async (contribution, disabledSetId) => {
    return ipcRenderer.invoke("jdbc-drivers:discard-retained", contribution, disabledSetId);
  },
  restartBackendForJdbcDrivers: async () => {
    return ipcRenderer.invoke("jdbc-drivers:restart-backend");
  },
  restartBackend: async () => {
    return ipcRenderer.invoke("backend:restart");
  },
  hasDevelopmentPlugins: process.argv.includes(DEV_PLUGINS_WINDOW_ARG),
  executeBackendQuery: async (params) => {
    return ipcRenderer.invoke("backend:execute-query", params);
  },
  cancelBackendQuery: async (params) => {
    return ipcRenderer.invoke("backend:cancel-query", params);
  },
  readBackendLargeValue: async (params) => {
    return ipcRenderer.invoke("backend:read-large-value", params);
  },
  invokeBackendEngine: async (params) => {
    return ipcRenderer.invoke("backend:engine-invoke", params);
  },
  invokeBackendPlugin: async (params, options) => {
    return ipcRenderer.invoke("backend:plugin-invoke", params, options);
  },
  requestMetadataCache: async (method, params) => {
    return ipcRenderer.invoke("backend:metadata-cache", method, params);
  },
  onMetadataCacheChanged: (listener) => {
    const channel = "backend:metadata-cache-changed";
    const wrapped = (_event: Electron.IpcRendererEvent, payload: MetadataCacheChangedNotification): void => {
      listener(payload);
    };
    ipcRenderer.on(channel, wrapped);
    return () => {
      ipcRenderer.off(channel, wrapped);
    };
  },
  openBackendFile: async (params) => {
    return ipcRenderer.invoke("backend:file-open", params);
  },
  closeBackendFile: async (params) => {
    return ipcRenderer.invoke("backend:file-close", params);
  },
  notifyBackendFileChange: async (params) => {
    return ipcRenderer.invoke("backend:file-change", params);
  },
  notifyBackendSettingsModuleChanged: async (params) => {
    return ipcRenderer.invoke("backend:settings-module-changed", params);
  },
  getWorkspace: async () => {
    return ipcRenderer.invoke("workspace:get");
  },
  saveWorkspace: async (snapshot) => {
    return ipcRenderer.invoke("workspace:save", snapshot);
  },
  getUserKeybindings: async () => {
    return ipcRenderer.invoke("keybindings:get");
  },
  saveUserKeybindings: async (document) => {
    return ipcRenderer.invoke("keybindings:save", document);
  },
  getSettingsIndex: async () => {
    return ipcRenderer.invoke("settings:get-index");
  },
  getSettingsModule: async (params) => {
    return ipcRenderer.invoke("settings:get-module", params);
  },
  saveSettingsIndex: async (document) => {
    return ipcRenderer.invoke("settings:save-index", document);
  },
  saveSettingsModule: async (params) => {
    return ipcRenderer.invoke("settings:save-module", params);
  },
  getSecurityStatus: async () => {
    return ipcRenderer.invoke("security:get-status");
  },
  unlockSecurity: async (params) => {
    return ipcRenderer.invoke("security:unlock", params);
  },
  unlockSecurityWithStored: async () => {
    return ipcRenderer.invoke("security:unlock-with-stored");
  },
  lockSecurity: async () => {
    return ipcRenderer.invoke("security:lock");
  },
  storeSecret: async (params) => {
    return ipcRenderer.invoke("security:store-secret", params);
  },
  resolveSecret: async (params) => {
    return ipcRenderer.invoke("security:resolve-secret", params);
  },
  deleteSecret: async (params) => {
    return ipcRenderer.invoke("security:delete-secret", params);
  },
  copySecret: async (params) => {
    return ipcRenderer.invoke("security:copy-secret", params);
  },
  rotateSecurityMasterPassword: async (params) => {
    return ipcRenderer.invoke("security:rotate-master-password", params);
  },
  listAssistantModels: async (params) => {
    return ipcRenderer.invoke("assistant:list-models", params);
  },
  completeAssistantChat: async (params) => {
    return ipcRenderer.invoke("assistant:chat-completion", params);
  },
  saveWorkspaceBackup: async (params) => {
    return ipcRenderer.invoke("workspace:save-backup", params);
  },
  purgeWorkspaceBackups: async (params) => {
    return ipcRenderer.invoke("workspace:purge-backups", params);
  },
  listWorkspaceBackups: async (params) => {
    return ipcRenderer.invoke("workspace:list-backups", params);
  },
  readLatestWorkspaceBackup: async (params) => {
    return ipcRenderer.invoke("workspace:read-backup", params);
  },
  readDir: async (params) => {
    return ipcRenderer.invoke("fs:read-dir", params);
  },
  getStat: async (params) => {
    return ipcRenderer.invoke("fs:get-stat", params);
  },
  watchFile: async (params) => {
    return ipcRenderer.invoke("file-watcher:watch", params);
  },
  unwatchFile: async (params) => {
    return ipcRenderer.invoke("file-watcher:unwatch", params);
  },
  muteFileWatcherPath: async (params) => {
    return ipcRenderer.invoke("file-watcher:mute", params);
  },
  onFileWatcherEvent: (listener) => {
    const channel = "file-watcher:event";
    const wrapped = (
      _event: Electron.IpcRendererEvent,
      payload: { subscriptionId: string; event: FileWatcherEvent }
    ): void => {
      listener(payload);
    };
    ipcRenderer.on(channel, wrapped);
    return () => {
      ipcRenderer.off(channel, wrapped);
    };
  },
  onMenuExecuteCommand: (listener: (commandId: string) => void) => {
    const channel = "menu:execute-command";
    const wrapped = (_event: Electron.IpcRendererEvent, commandId: string): void => {
      listener(commandId);
    };
    ipcRenderer.on(channel, wrapped);
    return () => {
      ipcRenderer.off(channel, wrapped);
    };
  },
  onQueryEvent: (listener: (event: QueryEvent) => void) => {
    const channel = "query:event";
    const wrapped = (_event: Electron.IpcRendererEvent, payload: QueryEvent): void => {
      listener(payload);
    };
    ipcRenderer.on(channel, wrapped);
    return () => {
      ipcRenderer.off(channel, wrapped);
    };
  },
  onBackendStatusChanged: (listener: (status: BackendGatewayStatus) => void) => {
    const channel = "backend:status-changed";
    const wrapped = (_event: Electron.IpcRendererEvent, payload: BackendGatewayStatus): void => {
      listener(payload);
    };
    ipcRenderer.on(channel, wrapped);
    return () => {
      ipcRenderer.off(channel, wrapped);
    };
  },
  showDialogMessage: async (options) => {
    return ipcRenderer.invoke("dialog:show-message", options);
  },
  showDialogOpen: async (options) => {
    return ipcRenderer.invoke("dialog:show-open", options);
  },
  showOpenFolder: async (options) => {
    return ipcRenderer.invoke("dialog:show-open-folder", options);
  },
  showDialogSave: async (options) => {
    return ipcRenderer.invoke("dialog:show-save", options);
  },
  buildMenu: async (menuItems: unknown[], commands: unknown[]) => {
    return ipcRenderer.invoke("menu:build", menuItems, commands);
  },
  rebuildMenu: async () => {
    return ipcRenderer.invoke("menu:rebuild");
  },
  windowMinimize: () => ipcRenderer.send("window:minimize"),
  windowMaximize: () => ipcRenderer.send("window:maximize"),
  windowClose: () => ipcRenderer.send("window:close"),
  isWindowMaximized: async () => {
    return ipcRenderer.invoke("window:is-maximized");
  },
  isDev: async () => {
    return ipcRenderer.invoke("app:is-dev");
  },
  zoomIn: async () => {
    return ipcRenderer.invoke("window:zoom-in");
  },
  zoomOut: async () => {
    return ipcRenderer.invoke("window:zoom-out");
  },
  zoomReset: async () => {
    return ipcRenderer.invoke("window:zoom-reset");
  },
  undo: async () => {
    return ipcRenderer.invoke("window:undo");
  },
  redo: async () => {
    return ipcRenderer.invoke("window:redo");
  },
  cut: async () => {
    return ipcRenderer.invoke("window:cut");
  },
  copy: async () => {
    return ipcRenderer.invoke("window:copy");
  },
  paste: async () => {
    return ipcRenderer.invoke("window:paste");
  },
  selectAll: async () => {
    return ipcRenderer.invoke("window:select-all");
  },
  reloadWindow: async () => {
    return ipcRenderer.invoke("window:reload");
  },
  forceReloadWindow: async () => {
    return ipcRenderer.invoke("window:force-reload");
  },
  toggleFullScreen: async () => {
    return ipcRenderer.invoke("window:toggle-full-screen");
  },
  toggleDevTools: async () => {
    return ipcRenderer.invoke("window:toggle-dev-tools");
  },
  showItemInFolder: async (uri: string) => {
    return ipcRenderer.invoke("shell:show-item-in-folder", { uri });
  },
  openPath: async (uri: string) => {
    return ipcRenderer.invoke("shell:open-path", { uri });
  },
  getAppDir: async () => {
    return ipcRenderer.invoke("app:get-dir");
  },
  openExternal: async (url: string) => {
    return ipcRenderer.invoke("shell:open-external", { url });
  },
  getRecentFiles: async () => {
    return ipcRenderer.invoke("recent:get");
  },
  addRecentFile: async (uri: string, maxCount?: number) => {
    return ipcRenderer.invoke("recent:add", { uri, maxCount });
  },
  removeRecentFile: async (uri: string) => {
    return ipcRenderer.invoke("recent:remove", { uri });
  },
  clearRecentFiles: async () => {
    return ipcRenderer.invoke("recent:clear");
  },
  appendQueryHistory: async (params) => {
    return ipcRenderer.invoke("queryHistory:append", params);
  },
  listQueryHistory: async () => {
    return ipcRenderer.invoke("queryHistory:list");
  },
  getQueryHistoryPlans: async (entryId: string) => {
    return ipcRenderer.invoke("queryHistory:getPlans", { entryId });
  },
  removeQueryHistory: async (entryIds: string[]) => {
    return ipcRenderer.invoke("queryHistory:remove", { entryIds });
  },
  clearQueryHistory: async () => {
    return ipcRenderer.invoke("queryHistory:clear");
  },
  configureQueryHistory: async (limits: QueryHistoryLimits) => {
    return ipcRenderer.invoke("queryHistory:configure", limits);
  },
  openExportStream: async (params) => {
    return ipcRenderer.invoke("workspace:export-open", params);
  },
  appendExportChunk: async (params) => {
    return ipcRenderer.invoke("workspace:export-append", params);
  },
  appendExportText: async (params) => {
    return ipcRenderer.invoke("workspace:export-append-text", params);
  },
  finalizeExportStream: async (params) => {
    return ipcRenderer.invoke("workspace:export-finalize", params);
  },
  discardExportStream: async (params) => {
    return ipcRenderer.invoke("workspace:export-discard", params);
  },
  evaluateExpression: async (params) => {
    return ipcRenderer.invoke("expressions:evaluate", params);
  },
  evaluateExpressionSync: (params) => {
    return ipcRenderer.sendSync("expressions:evaluate-sync", params);
  },
  onWindowStateChanged: (listener) => {
    const channel = "window:state-changed";
    const wrapped = (_event: Electron.IpcRendererEvent, payload: { maximized: boolean }): void => {
      listener(payload);
    };
    ipcRenderer.on(channel, wrapped);
    return () => {
      ipcRenderer.off(channel, wrapped);
    };
  }
};

contextBridge.exposeInMainWorld("appShell", appShellApi);
