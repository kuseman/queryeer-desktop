import { PluginHost } from "../../core/plugin-runtime/PluginHost";
import { FrameworkEditor } from "../../plugins/core.editor/texteditor/FrameworkEditor";
import { getNotificationService } from "../../plugins/core.notification/notification-service";
import type { FileBackendSync } from "../../core/plugin-runtime/FileMediator";
import type { FileEntity } from "@queryeer/api/files/FileEntity";
import { toPluginManifestFile } from "@queryeer/api/plugin/PluginManifestFile";
import type { CommandExecutionResult } from "@queryeer/api/plugin/Plugin";
import { RendererFileWatcherService } from "../file-watcher/file-watcher-service";
import { RendererWorkspaceService } from "../workspace/workspace-service";
import { OwnFileWriteTracker } from "../workspace/own-file-write-tracker";
import { discoverPluginModules } from "../../plugins/discovery";
import { setRuntimeDataSource } from "../../plugins/core.observability/runtime-data";
import { createKeybindingService } from "../../plugins/core.commands/keybinding-service";
import {
  resolveKeybindingState
} from "../../plugins/core.commands/keybinding-resolver";
import { setTextEditorContextChain } from "../../plugins/core.editor/texteditor/TextEditorRegistry";
import { setJdbcTreeContextChain } from "../../plugins/core.queryengine.jdbc/jdbc-tree-context-chain";
import { getEditorRegistryHost } from "../../core/plugin-runtime/ExtensionRegistry";
import { createBackendCommandContext } from "./backend-command-context";
import { filterMenuItemsByWhen } from "../../plugins/core.menu/menu-item-filter";
import type { FilesRegistry } from "@queryeer/api/files/FilesRegistry";
import { isPrimaryModifier } from "../../shared/platform-utils";
import type { FileMediator } from "@queryeer/api/files/FileMediator";
import { inflateDottedKeys } from "./context-value-flatten";
import { filesAreStructurallyIdentical } from "./file-entity-utils";
import { createContextChain } from "../../plugins/core.commands/context-chain";
import { ContextPriority } from "../../plugins/core.commands/context-priority";
import { createZoneFocusScope } from "../../plugins/core.commands/context-key-service";
import { initializeQuickCommandService } from "../../plugins/core.quickcommand/service";
import { setCommandContextChain } from "../../plugins/core.commands/command-context-accessor";
import { setKeybindingsRuntimeState } from "../../plugins/core.commands/keybindings-runtime-accessor";
import { requestMessageDialog } from "../../plugins/core.dialog/message-dialog-service";
import { getRegisteredQueryExecutableEngines } from "../../plugins/core.queryengine/engine-registration";
import { subscribeQueryPlanSupport, supportsQueryPlan } from "../../plugins/core.queryengine/query-plan/plan-support";
import {
  getCoreSettingsService,
  isCoreSettingsServiceReady,
  runPendingCoreSettingsTasks,
  setStartVersions
} from "../../plugins/core.settings/service";
import { deliverUpgradeReport, settleWhatsNewDecision } from "../../plugins/core.about/whats-new-service";
import {
  getJdbcDriverManagementService,
  JDBC_DRIVERS_SETTING_ID,
  JDBC_DRIVER_UPDATE_CHECK_SETTING_ID
} from "../jdbc-drivers/jdbc-driver-management-service";
import { describeJdbcDriverApproval } from "../jdbc-drivers/jdbc-driver-approval";
import { migrateJdbcDriverUpdateCheckSetting } from "../jdbc-drivers/jdbc-driver-settings-migration";
import { createPluginToastGate, watchPluginUpgrade } from "./plugin-upgrade-report";
import type { NotificationRequest } from "@queryeer/api/extensions/NotificationExtension";

export async function bootstrapShell() {
  const chain = createContextChain();

  // Fallback scope — provides default "inactive" values for all standard when-expression
  // variables so that getEffectiveContext() always returns them. Active scopes (editor,
  // backend, file, etc.) override these at higher priority levels.
  chain.register({
    id: "defaults",
    priority: 0,
    context: {
      languageId: undefined,
      "activeFile.mimeType": undefined,
      selectedText: "",
      hasSelection: false,
      activeFileId: null,
      hasActiveFile: false,
      hasActiveTextEditor: false,
      editorTextFocus: false,
      hasActiveQueryExecutableFile: false,
      hasActiveQueryPlanDialect: false,
      activeEditorGroupHasRunningQuery: false,
      activeEditorGroupHasQuerySchedule: false,
      backendHealthy: false,
    }
  });

  // Backend health context as the base workbench scope.
  const commandContext = createBackendCommandContext();
  chain.register({ id: "backend", priority: ContextPriority.WORKBENCH, context: {} });
  await commandContext.initialize();
  chain.update("backend", commandContext.snapshot());
  let previousBackendHealthy = commandContext.snapshot().backendHealthy === true;
  commandContext.onDidChange(() => {
    const snapshot = commandContext.snapshot();
    chain.update("backend", snapshot);
    if (!previousBackendHealthy && snapshot.backendHealthy) {
      void syncOpenBackendFiles();
    }
    previousBackendHealthy = snapshot.backendHealthy === true;
  });

  // Active-file context scope — updated reactively whenever the active file or its metadata changes.
  chain.register({ id: "activeFile", priority: ContextPriority.ACTIVE_FILE, context: {} });

  // UI zone focus tracking (editorFocus, terminalFocus, inputFocus, …).
  createZoneFocusScope(chain);

  // Wire all TextEditorRegistry instances so they can register EDITOR_INSTANCE scopes.
  setTextEditorContextChain(chain);

  // Wire JDBC tree so it can register a TREE_NODE scope on click.
  setJdbcTreeContextChain(chain);

  const resolveEffectiveEngineBinding = (file: FileEntity): FileEntity["engineBinding"] => {
    if (file.engineBinding?.engineId) {
      return file.engineBinding;
    }
    const inferred = getRegisteredQueryExecutableEngines().find((entry) =>
      entry.mimeTypes.includes(file.mimeType)
    );
    if (!inferred) {
      return undefined;
    }
    return { engineId: inferred.engineId };
  };

  const backendSync: FileBackendSync = {
    openFile: async (file, initialText) => {
      if (!file.engineBinding) {
        return;
      }
      await openBackendFileIfReady(file, initialText);
    },
    closeFile: async (file) => {
      if (!backendOpenedFileIds.has(file.fileId) || !isBackendHealthy()) {
        backendOpenedFileIds.delete(file.fileId);
        return;
      }
      await window.appShell.closeBackendFile({ fileId: file.fileId });
      backendOpenedFileIds.delete(file.fileId);
    },
    changeFile: async (file, text) => {
      const engineBinding = resolveEffectiveEngineBinding(file);
      if (!engineBinding || !isBackendHealthy()) {
        return;
      }
      if (!backendOpenedFileIds.has(file.fileId)) {
        const opened = await openBackendFileIfReady({ ...file, engineBinding }, text);
        if (!opened) {
          return;
        }
      }
      await window.appShell.notifyBackendFileChange({
        fileId: file.fileId,
        version: file.version,
        text,
        uri: file.uri,
        mimeType: file.mimeType,
        engineBinding
      });
    }
  };

  const resolveFileContent = (fileId: string, uri: string): string | undefined => {
    return getEditorRegistryHost().resolveFileContent(fileId, uri);
  };

  const fileWatcher = new RendererFileWatcherService({
    watchFile: (params) => window.appShell.watchFile(params),
    unwatchFile: (params) => window.appShell.unwatchFile(params),
    muteFileWatcherPath: (params) => window.appShell.muteFileWatcherPath(params),
    onFileWatcherEvent: (listener) => window.appShell.onFileWatcherEvent(listener)
  });
  const ownFileWriteTracker = new OwnFileWriteTracker();

  let workspaceService: RendererWorkspaceService | null = null;
  let filesRegistry: FilesRegistry | null = null;
  let fileMediator: FileMediator | null = null;
  const pendingBackendFileChangeTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const backendFileChangeDebounceMs = 175;
  const backendOpenedFileIds = new Set<string>();

  function isBackendHealthy(): boolean {
    return commandContext.snapshot().backendHealthy === true;
  }

  async function openBackendFileIfReady(file: FileEntity, initialText?: string): Promise<boolean> {
    if (!file.engineBinding || !isBackendHealthy()) {
      return false;
    }
    try {
      await window.appShell.openBackendFile({
        fileId: file.fileId,
        uri: file.uri,
        mimeType: file.mimeType,
        engineBinding: file.engineBinding,
        initialText
      });
      backendOpenedFileIds.add(file.fileId);
      return true;
    } catch {
      backendOpenedFileIds.delete(file.fileId);
      return false;
    }
  }

  async function syncOpenBackendFiles(): Promise<void> {
    if (!filesRegistry || !isBackendHealthy()) {
      return;
    }
    for (const file of filesRegistry.listFiles()) {
      const engineBinding = resolveEffectiveEngineBinding(file);
      if (!engineBinding) {
        continue;
      }
      const initialText = resolveFileContent(file.fileId, file.uri);
      await openBackendFileIfReady({ ...file, engineBinding }, initialText);
    }
  }

  const onFileChanged = (file: FileEntity, text: string): void => {
    getEditorRegistryHost().broadcastContentUpdate(file.uri, text);
    workspaceService?.handleFileChanged(file, text);
  };

  setCommandContextChain(chain);

  const host = new PluginHost({
    fileWatcher,
    backendSync,
    onFileChanged,
    writeFile: (uri, text) => ownFileWriteTracker.write(
      uri,
      text,
      () => window.appShell.writeFile(uri, text)
    ),
    readFile: (uri) => window.appShell.readFile(uri),
    muteFileWatcherPath: (uri, durationMs) => fileWatcher.mutePath(uri, durationMs),
    resolveFileContent,
    showSaveDialog: (options) => window.appShell.showDialogSave(options),
    getCommandContextValues: () => chain.getEffectiveContext(),
    frameworkEditor: FrameworkEditor
  });

  filesRegistry = host.getFilesRegistry();
  fileMediator = host.getFileMediator();

  const updateActiveFileScope = (): void => {
    const activeFileId = fileMediator!.getActiveFileId() ?? null;
    const activeFile = activeFileId ? filesRegistry!.getFile(activeFileId) : undefined;
    const isQueryExecutable = activeFile
      ? filesRegistry!.capabilities.hasCapability(activeFile.mimeType, "queryexecutable") === true
      : false;
    chain.update("activeFile", {
      activeFileId,
      hasActiveFile: activeFile != null,
      activeFile: activeFile
        ? {
            fileId: activeFile.fileId,
            uri: activeFile.uri,
            editorId: activeFile.editorId,
            mimeType: activeFile.mimeType,
            metadata: inflateDottedKeys(activeFile.metadata ?? {}),
            engineBinding: activeFile.engineBinding,
          }
        : null,
      hasActiveQueryExecutableFile: isQueryExecutable,
      hasActiveQueryPlanDialect: supportsQueryPlan(activeFile),
    });
  };
  fileMediator.onActiveFileChanged(() => updateActiveFileScope());
  subscribeQueryPlanSupport(() => updateActiveFileScope());
  let previousFiles: readonly FileEntity[] = [];
  filesRegistry.subscribe((next) => {
    if (filesAreStructurallyIdentical(previousFiles, next)) return;
    previousFiles = next;
    updateActiveFileScope();
  });
  updateActiveFileScope();

  const externalFrontendPlugins = await window.appShell.getExternalFrontendPlugins();
  // A frontend that can't run on this Queryeer (frontend.apiVersion) is reported, not loaded
  const skipped = externalFrontendPlugins
    .filter((plugin) => plugin.skipReason !== undefined)
    .map((plugin) => ({ pluginId: plugin.id, modulePath: plugin.modulePath, message: plugin.skipReason as string, skipped: true }));
  const externalManifests = externalFrontendPlugins.filter((plugin) => plugin.skipReason === undefined).map(toPluginManifestFile);

  // This start's toasts about each plugin wait for the post-upgrade report on a new version's first start, so the
  // report doesn't repeat them
  const recordsLoads = typeof window.appShell.recordPluginLoads === "function";
  const upgradeReportPending = recordsLoads && typeof window.appShell.isPluginUpgradeReportPending === "function"
    ? await window.appShell.isPluginUpgradeReportPending().catch(() => false)
    : false;
  const pluginToastGate = createPluginToastGate({
    hold: upgradeReportPending,
    notify: (notification) => getNotificationService()?.notify(notification),
    dismissToast: (notificationId) => getNotificationService()?.dismissToast(notificationId)
  });
  const notifyAboutPlugin = (pluginId: string, notification: NotificationRequest) => pluginToastGate.notifyAboutPlugin(pluginId, notification);
  const discovery = await discoverPluginModules(externalManifests);
  for (const err of skipped) {
    notifyAboutPlugin(err.pluginId, {
      title: `Plugin skipped: ${err.pluginId}`,
      message: err.message,
      severity: "warning"
    });
  }
  for (const err of discovery.loadErrors) {
    notifyAboutPlugin(err.pluginId, {
      title: `Plugin failed to load: ${err.pluginId}`,
      message: err.message,
      severity: "error"
    });
  }
  discovery.loadErrors.push(...skipped);
  for (const pluginModule of discovery.modules) {
    host.register(pluginModule.plugin);
  }

  await host.start(discovery.manifests);
  host.setExternalLoadErrors(discovery.loadErrors);
  for (const problem of host.getPluginProblems()) {
    if (problem.state !== "warning") {
      notifyAboutPlugin(problem.pluginId, {
        title: problem.state === "failed" ? `Plugin failed to activate: ${problem.pluginId}` : `Plugin skipped: ${problem.pluginId}`,
        message: problem.message,
        severity: "error"
      });
    }
  }
  // After the frontends loaded: on the first start of a new version, report the installed plugins it broke
  if (recordsLoads) {
    watchPluginUpgrade({
      getStatus: () => window.appShell.getBackendStatus(),
      onStatusChanged: (listener) => window.appShell.onBackendStatusChanged(listener),
      getDiagnostics: () => host.getDiagnostics(),
      recordPluginLoads: (observed) => window.appShell.recordPluginLoads(observed),
      onRecorded: (report) => pluginToastGate.release(report),
      notify: (notification) => getNotificationService()?.notify(notification),
      // After an upgrade What's New lists the plugins it broke, while it is open
      showInstead: (report) => deliverUpgradeReport(report),
      openObservability: () => {
        host.executeCommand("core.observability.openPluginProblems").catch(() => undefined);
      }
    });
  }

  const settings = getCoreSettingsService();
  settings?.refreshSchemaFromRegistry();
  await settings?.syncRegistryModules();
  // Settings are loaded: plugins' one-time tasks (e.g. migrations) can run, and the per-version ones such as What's New
  setStartVersions(await window.appShell.getStartVersions().catch(() => ({ currentVersion: "" })));
  // Before the one-time tasks start, so their writes don't interleave, and before the driver service reads the setting
  if (settings && isCoreSettingsServiceReady()) {
    await migrateJdbcDriverUpdateCheckSetting(settings);
  }
  void runPendingCoreSettingsTasks().finally(() => settleWhatsNewDecision(false));
  // What's New decides as its task runs; should the tasks before it take long, the upgrade report doesn't wait for them
  setTimeout(() => settleWhatsNewDecision(false), 30_000);
  await getJdbcDriverManagementService().initialize({
    contributions: host.getJdbcDrivers(),
    shell: window.appShell,
    notifications: getNotificationService(),
    openSettings: () => {
      settings?.openModalForSetting(JDBC_DRIVERS_SETTING_ID);
    },
    confirmOperation: async (operation, contribution, artifact) => {
      if (operation === "approve") {
        const approval = describeJdbcDriverApproval(contribution);
        const result = await requestMessageDialog({
          ...approval,
          severity: "warning",
          options: [
            { label: "Install", value: "confirm" },
            { label: "Cancel", value: "cancel" }
          ]
        });
        return result.action === "confirm";
      }
      const verb = `${operation[0].toUpperCase()}${operation.slice(1)}`;
      const selectedName = artifact.managedWithPrimary ? `${contribution.displayName} package` : artifact.displayName;
      const result = await requestMessageDialog({
        title: `${verb} database driver`,
        message: artifact.managedWithPrimary ? `${verb} ${selectedName}?` : `${verb} ${selectedName} for ${contribution.displayName}?`,
        severity: "warning",
        detail: operation === "remove"
          ? "The managed artifact will be removed after the Java backend restarts. Manually supplied files are not deleted."
          : operation === "discard"
          ? artifact.warning
          : operation === "activate"
          ? "This retained version will become active after the Java backend restarts. The current active version will move to retained storage for rollback; the two versions are never loaded together."
          : "This downloads executable code from its trusted source and activates it after the Java backend restarts.",
        options: [
          { label: verb, value: "confirm" },
          { label: "Cancel", value: "cancel" }
        ]
      });
      return result.action === "confirm";
    },
    updateChecksEnabled: () => settings?.getValue(JDBC_DRIVER_UPDATE_CHECK_SETTING_ID) !== false,
    storage: window.localStorage,
    windowTarget: window,
    documentTarget: document
  });
  let driverUpdateChecksEnabled = settings?.getValue(JDBC_DRIVER_UPDATE_CHECK_SETTING_ID) !== false;
  settings?.subscribe(() => {
    const enabled = settings.getValue(JDBC_DRIVER_UPDATE_CHECK_SETTING_ID) !== false;
    if (enabled === driverUpdateChecksEnabled) return;
    driverUpdateChecksEnabled = enabled;
    getJdbcDriverManagementService().updateCheckPreferenceChanged();
  });

  initializeQuickCommandService(host.getQuickCommandProviders(), () => chain.getEffectiveContext());

  const rebuildNativeMenu = async (): Promise<void> => {
    const extensions = host.getExtensions();
    const menuItems = filterMenuItemsByWhen(extensions.menu.items, commandContext.snapshot()).map((item) => ({
      id: item.id,
      label: item.label,
      type: item.type,
      order: item.order,
      commandId: item.commandId,
      parentId: item.parentId,
      when: item.when,
      icon: item.icon,
      mimeType: item.mimeType,
      accelerator: item.accelerator,
      role: item.role
    }));
    const fallbackMenuAccelerators = new Map<string, string>();
    const keybindingState = resolveKeybindingState(
      extensions,
      await window.appShell.getUserKeybindings()
    );
    for (const contribution of [...keybindingState.resolved].sort((a, b) => (a.order ?? 0) - (b.order ?? 0))) {
      const isGlobalScope = (contribution.scope ?? "global") === "global";
      const isGlobalWhen = contribution.when === undefined || contribution.when === "global";
      if (!isGlobalScope || !isGlobalWhen) {
        continue;
      }
      if (!fallbackMenuAccelerators.has(contribution.commandId)) {
        fallbackMenuAccelerators.set(contribution.commandId, contribution.key);
      }
    }
    const commands = extensions.commands.map((cmd) => ({
      id: cmd.id,
      accelerator: fallbackMenuAccelerators.get(cmd.id)
    }));
    await window.appShell.buildMenu(menuItems, commands);
  };

  const extensions = host.getExtensions();
  const menuExt = extensions.menu as unknown as { onRebuild: (fn: () => Promise<void>) => void };
  menuExt.onRebuild(rebuildNativeMenu);

  await host.rebuildMenu();
  await rebuildNativeMenu();

  const executeCommand = async (commandId: string): Promise<CommandExecutionResult> => {
    const result = await host.executeCommand(commandId);
    if (result.executed) {
      return result;
    }
    if (result.reason === "disabled-by-enablement" && !commandContext.snapshot().backendHealthy) {
      await requestMessageDialog({
        title: "Backend not ready",
        message: "Backend is not up and running yet. Please wait a moment and try again.",
        severity: "warning"
      });
    }
    return result;
  };

  const keybindingService = createKeybindingService({
    executeCommand: async (commandId): Promise<CommandExecutionResult> => {
      return executeCommand(commandId);
    },
    canExecuteCommand: (commandId) => host.canExecuteCommand(commandId),
    getUserKeybindings: () => window.appShell.getUserKeybindings(),
    contextChain: chain
  });
  await keybindingService.initialize(host.getExtensions());
  setKeybindingsRuntimeState({
    getExtensions: () => host.getExtensions(),
    refresh: async () => {
      await keybindingService.updateExtensions(host.getExtensions());
    }
  });

  workspaceService = new RendererWorkspaceService({
    bridge: {
      getWorkspace: () => window.appShell.getWorkspace(),
      saveWorkspace: (snapshot) => window.appShell.saveWorkspace(snapshot),
      saveBackup: (fileId, text) =>
        window.appShell.saveWorkspaceBackup({ fileId, text }),
      purgeBackups: (fileId) => window.appShell.purgeWorkspaceBackups({ fileId }),
      listBackups: (fileId) => window.appShell.listWorkspaceBackups({ fileId }),
      readLatestBackup: (fileId) =>
        window.appShell.readLatestWorkspaceBackup({ fileId })
    },
    filesRegistry: filesRegistry!,
    fileMediator: fileMediator!,
    fileWatcher,
    isOwnFileWrite: (uri) => ownFileWriteTracker.matchesCurrentDiskContent(
      uri,
      () => window.appShell.readFile(uri)
    ),
    editorRegistryHost: getEditorRegistryHost(),
    showDialog: (options) => window.appShell.showDialogMessage(options),
    applyRecoveredContent: (fileId, text) => {
      getEditorRegistryHost().applyRecoveredContent(fileId, text);
    }
  });
  await workspaceService.hydrate();
  updateActiveFileScope();

  getEditorRegistryHost().onContentDirty((fileId, text) => {
    const file = filesRegistry!.getFile(fileId);
    if (file) {
      workspaceService?.handleFileChanged(file, text);
      const engineBinding = resolveEffectiveEngineBinding(file);
      if (!engineBinding) {
        return;
      }
      const existingTimer = pendingBackendFileChangeTimers.get(fileId);
      if (existingTimer) {
        clearTimeout(existingTimer);
      }
      const timer = setTimeout(() => {
        pendingBackendFileChangeTimers.delete(fileId);
        const latest = filesRegistry!.getFile(fileId);
        if (!latest) {
          return;
        }
        const latestBinding = resolveEffectiveEngineBinding(latest);
        if (!latestBinding) {
          return;
        }
        void backendSync.changeFile?.({ ...latest, engineBinding: latestBinding }, text);
      }, backendFileChangeDebounceMs);
      pendingBackendFileChangeTimers.set(fileId, timer);
    }
  });

  window.appShell.onMenuExecuteCommand((commandId: string) => {
    void executeCommand(commandId);
  });

  const handleZoomKeyboard = (event: KeyboardEvent) => {
    const isCtrlOrMeta = isPrimaryModifier(event);
    if (!isCtrlOrMeta) {
      return;
    }
    if (event.key === "=" || event.key === "+") {
      event.preventDefault();
      void window.appShell.zoomIn();
    } else if (event.key === "-" || event.key === "_") {
      event.preventDefault();
      void window.appShell.zoomOut();
    } else if (event.key === "0") {
      event.preventDefault();
      void window.appShell.zoomReset();
    }
  };
  document.addEventListener("keydown", handleZoomKeyboard);

  setRuntimeDataSource({
    getHostState: () => host.getState(),
    getDiagnostics: () => host.getDiagnostics(),
    getExtensions: () => host.getExtensions(),
    getKeybindingDiagnostics: () => keybindingService.diagnostics(),
    getContributionOwners: () => host.getContributionOwners()
  });

  return {
    hostState: host.getState(),
    extensions: host.getExtensions(),
    filesRegistry,
    fileMediator,
    workspaceService,
    commandExecution: { commandId: "", executed: false },
    executeCommand,
    canExecuteCommand: (commandId: string) => host.canExecuteCommand(commandId),
    onCommandContextChanged: (listener: () => void) => chain.onDidChange(listener),
    contextChain: chain,
    diagnostics: host.getDiagnostics(),
    getExtensions: () => host.getExtensions(),
    onMenuRebuild: (fn: () => void) => {
      const fresh = host.getExtensions();
      const menuExt = fresh.menu as unknown as { onRebuild: (fn: () => Promise<void>) => void };
      menuExt.onRebuild(async () => fn());
    }
  };
}
