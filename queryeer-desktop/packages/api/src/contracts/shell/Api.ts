import type { BackendGatewayStatus } from "../backend/index.js";
export type { BackendGatewayStatus };
import type { MetadataCacheChangedNotification, QueryExecuteOptions, QueryLargeValueReadParams, QueryLargeValueReadResult, QueryOutputArtifact } from "../backend/Types.js";
import type { QueryHistoryAppendParams, QueryHistoryLimits, QueryHistoryListEntry } from "./QueryHistory.js";
import type { WorkspaceSnapshot } from "../workspace/WorkspaceSnapshot.js";
import type { UserKeybindingsDocument } from "../commands/Keybindings.js";
import type { ExternalFrontendPluginManifest } from "../plugin/ExternalFrontendPluginManifest.js";
import type {
  BundledPluginOutcome,
  ManagedPluginInstallResult,
  ManagedPluginInventory,
  ManagedPluginSetEnabledResult,
  ManagedPluginUninstallResult,
  ObservedPluginLoad,
  PluginUpgradeReport
} from "../plugin/PluginInventory.js";
import type { MarketplaceState } from "../plugin/PluginMarketplace.js";
import type { FileWatcherEvent } from "../files/FileWatcher.js";
import type {
  SettingsIndexDocument,
  SettingsModuleDocument
} from "../settings/SettingsDocuments.js";
import type {
  SecurityMasterPasswordStorage,
  SecurityStatus
} from "../security/Security.js";
import type {
  AssistantChatRequest,
  AssistantChatResponse,
  AssistantListModelsRequest,
  AssistantListModelsResponse
} from "../assistant/Assistant.js";
import type {
  JdbcDriverBackendRestartResult,
  JdbcDriverOperationResult,
  JdbcDriverStatus,
  RegisteredJdbcManagedDriverContribution
} from "../queryengine/JdbcDriverExtension.js";
type RecentFileEntry = {
  uri: string;
  lastOpenedAt: string;
};

export type { RecentFileEntry };

export interface ShellApi {
  platform: string;
  version: string;
  readFile: (uri: string) => Promise<{ success: boolean; content: string }>;
  writeFile: (uri: string, content: string) => Promise<{ success: boolean }>;
  getBackendStatus: () => Promise<BackendGatewayStatus>;
  toggleBackendTrace: (enabled: boolean) => Promise<void>;
  setLogFlow: (enabled: boolean) => Promise<void>;
  clearBackendLogs: () => Promise<void>;
  getMemoryUsage: () => Promise<{ heapUsed: number; heapTotal: number; rss: number }>;
  getAboutMetadata: () => Promise<{ appVersion: string; electronVersion: string; chromiumVersion: string; nodeVersion: string; platform: string; arch: string }>;
  getDesktopChangelog: () => Promise<string | null>;
  fetchQueryeerReleases: () => Promise<{ ok: boolean; releases: unknown }>;
  fetchBackendPluginChangelogs: () => Promise<{ plugins: Array<{ pluginId: string; pluginName: string; version: string; changelog: string }> }>;
  getExternalFrontendPlugins: () => Promise<ExternalFrontendPluginManifest[]>;
  getPluginInventory: () => Promise<ManagedPluginInventory>;
  setPluginEnabled: (params: { pluginId: string; enabled: boolean }) => Promise<ManagedPluginSetEnabledResult>;
  /**
   * Installs a plugin ZIP after comparing it with the signed plugin catalog (`verification` in the result): a verified
   * ZIP installs, a mismatch never does, and an unverified one only with `confirmedSha256`, the sha256 the user was shown and
   * confirmed, when the file still has it (since 0.26); else the result
   * has `confirmationRequired`.
   */
  installPluginFromZip: (params: { zipFilePath: string; confirmedSha256?: string }) => Promise<ManagedPluginInstallResult>;
  uninstallPlugin: (params: { pluginId: string }) => Promise<ManagedPluginUninstallResult>;
  /**
   * Records which installed plugins loaded on this start. On the first start of a new Queryeer version, returns those
   * that stopped loading with it, and the bundled plugins it couldn't install; otherwise null. Since 0.24
   */
  recordPluginLoads: (observed: ObservedPluginLoad[]) => Promise<PluginUpgradeReport | null>;
  /**
   * Whether this start's {@link recordPluginLoads} may report an upgrade: the first start of a new Queryeer version,
   * when loads are recorded at all. The window then holds back its per-plugin toasts until the report is known. Since 0.25
   */
  isPluginUpgradeReportPending: () => Promise<boolean>;
  /**
   * The app's version, and the version the last recorded start ran (read before this start records it; recorded by
   * packaged runs since 0.24). Differing, this is the first start after an upgrade. Since 0.26
   */
  getStartVersions: () => Promise<{ currentVersion: string; lastRecordedVersion?: string }>;
  /** What this start did with each plugin the release bundles: installed, upgraded, or why not. Since 0.26 */
  getBundledPluginOutcomes: () => Promise<BundledPluginOutcome[]>;
  /** What the plugin catalog has, compared with the installed plugins; from the last catalog read. Since 0.26 */
  getMarketplaceState: () => Promise<MarketplaceState>;
  /** Reads the plugin catalog again, unless it was read within the hour; `force` reads it anyway. Since 0.26 */
  checkMarketplace: (params?: { force?: boolean }) => Promise<MarketplaceState>;
  /**
   * Installs a plugin from the catalog, or updates the installed one: the newest version this Queryeer can use, checked
   * against the catalog's sha256. Applied on restart, like a ZIP installed by hand. Since 0.26
   */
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
  /**
   * Restarts the backend: plugin discovery runs again, developer plugin folders are copied again, and pending JDBC
   * driver changes are applied. Refused while queries run. Plugins use the command `core.backend.restartAndReload`, which also
   * reloads the window so both halves of a plugin are the same build.
   */
  restartBackend: () => Promise<JdbcDriverBackendRestartResult>;
  /** True when developer plugin folders (`QUERYEER_DEV_PLUGINS`) are set and the app isn't in safe mode. */
  hasDevelopmentPlugins: boolean;
  executeBackendQuery: (params: {
    queryExecutionId: string;
    engineId: string;
    fileId: string;
    text: string;
    engineState?: unknown;
    options?: QueryExecuteOptions;
  }) => Promise<{ accepted: boolean; queryExecutionId: string }>;
  cancelBackendQuery: (params: {
    queryExecutionId: string;
    reason?: string;
  }) => Promise<{ accepted: boolean; queryExecutionId: string }>;
  readBackendLargeValue: (params: QueryLargeValueReadParams) => Promise<QueryLargeValueReadResult>;
  invokeBackendEngine: (params: {
    engineId: string;
    fileId?: string;
    action: string;
    payload?: unknown;
  }) => Promise<{ result?: unknown; error?: { code: string; message: string } }>;
  /** Calls a backend action of the plugin `pluginId` (`plugin.invoke`). Since 0.23.0. */
  invokeBackendPlugin: (
    params: {
      pluginId: string;
      action: string;
      payload?: unknown;
    },
    options?: { timeoutMs?: number }
  ) => Promise<{ result?: unknown; error?: { code: string; message: string } }>;
  /** The Metadata panel's requests (`metadataCache.*`). Since 0.26.0. */
  requestMetadataCache: (
    method: "metadataCache.list" | "metadataCache.refresh" | "metadataCache.clear" | "metadataCache.setPaused",
    params?: unknown
  ) => Promise<{ result?: unknown; error?: { code: string; message: string } }>;
  /** `metadataCache.changed` notifications of every plugin's cache. Since 0.26.0. */
  onMetadataCacheChanged: (listener: (notification: MetadataCacheChangedNotification) => void) => () => void;
  getWorkspace: () => Promise<WorkspaceSnapshot>;
  saveWorkspace: (snapshot: WorkspaceSnapshot) => Promise<{ accepted: boolean }>;
  getUserKeybindings: () => Promise<UserKeybindingsDocument>;
  saveUserKeybindings: (document: UserKeybindingsDocument) => Promise<{ accepted: boolean }>;
  getSettingsIndex: () => Promise<SettingsIndexDocument>;
  /** `strict` (since 0.21): throw when the file exists but can't be read or parsed, instead of returning an empty document. */
  getSettingsModule: (params: { moduleId: string; strict?: boolean }) => Promise<SettingsModuleDocument>;
  saveSettingsIndex: (document: SettingsIndexDocument) => Promise<{ accepted: boolean }>;
  saveSettingsModule: (params: { moduleId: string; document: SettingsModuleDocument }) => Promise<{ accepted: boolean }>;
  getSecurityStatus: () => Promise<SecurityStatus>;
  unlockSecurity: (params: { masterPassword: string; masterPasswordStorage: SecurityMasterPasswordStorage }) => Promise<{ accepted: boolean; reason?: string }>;
  unlockSecurityWithStored: () => Promise<{ accepted: boolean; reason?: string }>;
  lockSecurity: () => Promise<{ accepted: boolean }>;
  storeSecret: (params: { plaintext: string; secretRef?: string }) => Promise<{ secretRef: string }>;
  resolveSecret: (params: { secretRef: string }) => Promise<{ found: boolean; plaintext?: string }>;
  deleteSecret: (params: { secretRef: string }) => Promise<{ deleted: boolean }>;
  /**
   * A copy of a stored secret under a new `secretRef`, e.g. when migrating a connection to another settings module:
   * two settings must never share a ref. Works while the vault is locked; `found` is false for an unknown ref. Since 0.21.
   */
  copySecret: (params: { secretRef: string }) => Promise<{ found: boolean; secretRef?: string }>;
  rotateSecurityMasterPassword: (params: {
    oldMasterPassword: string;
    newMasterPassword: string;
    masterPasswordStorage: SecurityMasterPasswordStorage;
  }) => Promise<{ accepted: boolean; reason?: string }>;
  listAssistantModels: (params: AssistantListModelsRequest) => Promise<AssistantListModelsResponse>;
  completeAssistantChat: (params: AssistantChatRequest) => Promise<AssistantChatResponse>;
  saveWorkspaceBackup: (params: { fileId: string; text: string }) => Promise<{ backupUri: string }>;
  purgeWorkspaceBackups: (params: { fileId: string }) => Promise<{ purged: number }>;
  listWorkspaceBackups: (params: { fileId: string }) => Promise<{ backupPaths: string[] }>;
  readLatestWorkspaceBackup: (params: { fileId: string }) => Promise<{ text: string; savedAt: string; backupUri: string } | null>;
  readDir: (params: { uri: string }) => Promise<{ success: boolean; items: { name: string; isDirectory: boolean; isFile: boolean; size: number; modified: string }[] }>;
  getStat: (params: { uri: string }) => Promise<{ success: boolean; stat: { isDirectory: boolean; isFile: boolean; size: number; modified: string } | null }>;
  showDialogMessage: (options: { title: string; message: string; severity?: "info" | "warning" | "error"; detail?: string; options?: { label: string; value: string }[] }) => Promise<{ action: string }>;
  showDialogOpen: (options?: { title?: string; defaultPath?: string; filters?: { name: string; extensions: string[] }[]; multiSelections?: boolean }) => Promise<{ canceled: boolean; filePaths: string[] }>;
  showOpenFolder: (options?: { title?: string; defaultPath?: string }) => Promise<{ canceled: boolean; folderPath?: string }>;
  showDialogSave: (options?: { title?: string; defaultPath?: string; filters?: { name: string; extensions: string[] }[] }) => Promise<{ canceled: boolean; filePath?: string }>;
  openBackendFile: (params: { fileId: string; uri: string; mimeType: string; engineBinding?: { engineId: string; connectionId?: string }; initialText?: string }) => Promise<{ fileId: string; backendVersion: number }>;
  closeBackendFile: (params: { fileId: string }) => Promise<{ fileId: string; accepted: boolean }>;
  notifyBackendFileChange: (params: { fileId: string; version: number; text: string, uri: string, mimeType: string, engineBinding?: { engineId: string; connectionId?: string }  }) => Promise<void>;
  notifyBackendSettingsModuleChanged: (params: { moduleId: string; version: number }) => Promise<void>;
  watchFile: (params: { uri: string; options: { recursive?: boolean } }) => Promise<{ subscriptionId: string }>;
  unwatchFile: (params: { subscriptionId: string }) => Promise<{ removed: boolean }>;
  muteFileWatcherPath: (params: { uri: string; durationMs: number }) => Promise<{ muted: boolean }>;
  onFileWatcherEvent: (listener: (params: { subscriptionId: string; event: FileWatcherEvent }) => void) => () => void;
  onMenuExecuteCommand: (listener: (commandId: string) => void) => () => void;
  onQueryEvent: (listener: (event: { method: string; params: unknown }) => void) => () => void;
  onBackendStatusChanged: (listener: (status: BackendGatewayStatus) => void) => () => void;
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
  /**
   * Opens an export stream. With `targetPath` the stream is written next to that file and
   * finalizing replaces it; otherwise it is a temporary NDJSON row file.
   */
  openExportStream: (params: { executionId: string; resultSetIndex: number; targetPath?: string }) => Promise<void>;
  appendExportChunk: (params: { executionId: string; resultSetIndex: number; rows: unknown[][] }) => Promise<void>;
  /** Appends already-formatted text to an export stream verbatim. */
  appendExportText: (params: { executionId: string; resultSetIndex: number; text: string }) => Promise<void>;
  /** Waits for the stream's pending writes and returns the finished file's URL. */
  finalizeExportStream: (params: { executionId: string; resultSetIndex: number }) => Promise<{ exportPath: string }>;
  /** Abandons an export stream and deletes what it wrote. */
  discardExportStream: (params: { executionId: string; resultSetIndex: number }) => Promise<void>;
  getRecentFiles: () => Promise<RecentFileEntry[]>;
  addRecentFile: (uri: string, maxCount?: number) => Promise<{ accepted: boolean }>;
  removeRecentFile: (uri: string) => Promise<{ removed: boolean }>;
  clearRecentFiles: () => Promise<{ cleared: boolean }>;
  /** Records a run in the query history (core's recorder only). */
  appendQueryHistory: (params: QueryHistoryAppendParams) => Promise<{ accepted: boolean }>;
  /** The query history, newest first. */
  listQueryHistory: () => Promise<QueryHistoryListEntry[]>;
  /** A history entry's plans, or null when it has none (any more). */
  getQueryHistoryPlans: (entryId: string) => Promise<QueryOutputArtifact[] | null>;
  removeQueryHistory: (entryIds: string[]) => Promise<{ removed: boolean }>;
  clearQueryHistory: () => Promise<{ cleared: boolean }>;
  /** Sets the history's limits; the store trims to them at the next run. */
  configureQueryHistory: (limits: QueryHistoryLimits) => Promise<{ applied: boolean }>;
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
}

declare global {
  interface Window {
    appShell: ShellApi;
  }
}
