import { describe, expect, it, vi } from "vitest";
import { coreLayoutPlugin } from "./plugin";
import type { PluginContext } from "@queryeer/api/plugin/Plugin";
import type { FileEntity } from "@queryeer/api/files/FileEntity";
import { subscribeToggleMaximizeActiveEditorGroupRequests } from "../../renderer/shell/layout-editor-events";

function makeFile(overrides: Partial<FileEntity> = {}): FileEntity {
  return {
    fileId: "f-1",
    version: 1,
    uri: "file:///C:/tmp/a.sql",
    mimeType: "application/sql",
    dirtyVsBackend: false,
    dirtyVsDisk: false,
    diskState: "inSync",
    openedAt: new Date().toISOString(),
    ...overrides
  };
}

function createContext(file?: FileEntity) {
  type RegisteredCommand = Parameters<PluginContext["commands"]["registerCommand"]>[0];
  const commands = new Map<string, () => void | Promise<void>>();
  const registeredCommands = new Map<string, RegisteredCommand>();
  const registerKeybinding = vi.fn();
  const closeFile = vi.fn(async () => {});
  const showMessage = vi.fn(async () => ({ action: "discard" }));
  const closeActiveValuePreview = vi.fn(() => false);

  const context = {
    plugin: { id: "test.plugin", name: "Test plugin", version: "0.0.0" },
    isDependencyActive: () => false,
    services: { provide: () => ({ dispose: () => undefined }), get: () => undefined, require: () => { throw new Error("no services in this test"); } },
    backend: { invoke: async () => undefined as never, getState: async () => "healthy", onStateChanged: () => ({ dispose: () => undefined }) },
    metadataCache: { onChanged: () => ({ dispose: () => undefined }) },
    timeseries: { registerDashboard: () => ({ dispose: () => undefined }), openDashboard: async () => undefined },
    log: { info: () => undefined, warn: () => undefined, error: () => undefined },
    commands: {
      registerCommand: (command: RegisteredCommand) => {
        registeredCommands.set(command.id, command);
        commands.set(command.id, command.handler);
        return { dispose: vi.fn() };
      },
      executeCommand: vi.fn(async () => ({ commandId: "x", executed: true })),
      canExecuteCommand: vi.fn(() => true),
      getContext: vi.fn(() => ({})),
      onContextChanged: vi.fn(() => ({ dispose: vi.fn() })),
      createContextScope: vi.fn(() => ({ update: vi.fn(), activate: vi.fn(), dispose: vi.fn() }))
    },
    filesystems: { registerFileSystem: vi.fn() },
    graphNodeTypes: { registerNodeType: vi.fn(), unregisterNodeType: vi.fn(), getComponent: vi.fn(), getAll: vi.fn(() => new Map()) },
    graphs: { setGraph: vi.fn() },
    files: {
      capabilities: {
        registerCapabilities: vi.fn(),
        registerLabel: vi.fn(),
        registerPreferredNewFileMimeType: vi.fn(),
        listPreferredNewFileMimeTypes: vi.fn(() => []),
        getLabel: vi.fn(),
        hasCapability: vi.fn(() => true),
        listMimeTypesByCapability: vi.fn(() => []),
        listAllMimeTypes: vi.fn(() => []),
        registerContentCategory: vi.fn(),
        getContentCategory: vi.fn(() => "text" as const)
      },
      mimeIcons: {
        registerMimeIcon: vi.fn(),
        getMimeIcon: vi.fn(),
        listMimeIcons: vi.fn(() => [])
      },
      openFile: vi.fn(),
      closeFile: vi.fn(),
      getFile: vi.fn(() => file),
      listFiles: vi.fn(() => (file ? [file] : [])),
      updateFile: vi.fn(),
      subscribe: vi.fn(() => ({ dispose: vi.fn() })),
      registerMimeResolver: vi.fn(),
      registerEditorResolver: vi.fn(),
      classifyUri: vi.fn(() => "text/plain"),
      resolveEditor: vi.fn(),
      getEditorState: vi.fn(),
      setEditorState: vi.fn(),
      markDirty: vi.fn()
    },
    fileMediator: {
      openFile: vi.fn(),
      createUntitledFile: vi.fn(),
      getUntitledCounter: vi.fn(() => 0),
      setUntitledCounter: vi.fn(),
      closeFile,
      saveFile: vi.fn(),
      setActiveFileId: vi.fn(),
      getActiveFileId: vi.fn(() => file?.fileId ?? null),
      setContextFileId: vi.fn(),
      getContextFileId: vi.fn(() => null),
      bindEngine: vi.fn(),
      reloadFile: vi.fn(),
      acceptExternalChange: vi.fn(),
      discardExternalChange: vi.fn(),
      onActiveFileChanged: vi.fn(() => ({ dispose: vi.fn() }))
    },
    fileWatcher: {
      watch: vi.fn(),
      mutePath: vi.fn()
    },
    layout: {
      registerToolbarAction: vi.fn(),
      registerStatusItem: vi.fn(),
      registerView: vi.fn(),
      registerEditor: vi.fn(),
      registerWelcome: vi.fn(),
      registerTabContextMenu: vi.fn(),
      registerTabHeaderStyle: vi.fn(),
      registerTabTitle: vi.fn(),
      registerPanel: vi.fn(),
      setShellDefaults: vi.fn()
    },
    menu: { registerMenuItem: vi.fn(), rebuildMenu: vi.fn(), onRebuild: vi.fn() },
    keybindings: { registerKeybinding },
    dialog: {
      showMessage,
      showOpenDialog: vi.fn(),
      showOpenFolder: vi.fn(),
      showSaveDialog: vi.fn(),
      closeActiveValuePreview
    },
    tooltip: { registerTooltipSection: vi.fn() },
    fileState: { get: vi.fn(), set: vi.fn(), delete: vi.fn(), evict: vi.fn() },
    settings: {
      registerSettings: vi.fn(),
      registerAdvancedRenderer: vi.fn(),
      registerAdvancedValidator: vi.fn(),
      listSettingsContributions: vi.fn(() => []),
      listSettingsDefinitions: vi.fn(() => []),
      getAdvancedRenderer: vi.fn(),
      getAdvancedValidator: vi.fn(),
      getValue: vi.fn(),
      getAllValues: vi.fn(() => ({})),
      subscribe: vi.fn(() => ({ dispose: vi.fn() })),
      open: vi.fn(),
      setValue: vi.fn(async () => ({ ok: true as const })),
      readModuleValues: vi.fn(async () => ({})),
      runOnce: vi.fn(),
      copySecrets: async <T,>(value: T) => value,
      storeSecret: async () => ({ secretRef: "secret-1" })
    },
    quickcommand: { registerProvider: vi.fn(), open: vi.fn() },
    contextMenu: { registerProvider: vi.fn(), unregisterProvider: vi.fn() },
    tableOutputContextMenu: { registerProvider: vi.fn(), unregisterProvider: vi.fn() },
    jdbcTreeContextMenu: { registerContribution: vi.fn(), unregisterContribution: vi.fn(), getItemsForNode: vi.fn() },
    jdbcDrivers: {
      registerDriver: vi.fn(),
      listDrivers: vi.fn(() => []),
      getDriver: vi.fn(),
      subscribe: vi.fn(() => ({ dispose: vi.fn() })),
      getDriverState: vi.fn(() => "unmanaged" as const),
      subscribeToDriverStates: vi.fn(() => ({ dispose: vi.fn() })),
      offerInstall: vi.fn(),
      installDriver: vi.fn(async () => undefined),
      restartBackend: vi.fn(async () => undefined),
      openDriverSettings: vi.fn()
    },
    jdbcDialects: { registerDialect: vi.fn(() => ({ dispose: vi.fn() })) },
    jdbcTreeActions: { registerTemplate: vi.fn(() => ({ dispose: vi.fn() })) },
    symbolActions: { registerTemplate: vi.fn(() => ({ dispose: vi.fn() })) },
    tableActions: { registerTemplate: vi.fn(() => ({ dispose: vi.fn() })) },
    whenExpressions: {
      registerTemplates: vi.fn(() => ({ dispose: vi.fn() })),
      registerVariables: vi.fn(() => ({ dispose: vi.fn() }))
    },
    expressions: { registerNamespace: vi.fn(() => ({ dispose: vi.fn() })), evaluateWhen: vi.fn(() => true), renderTemplate: vi.fn(async (template: string) => template) },
    outline: {
      registerOutlineProvider: vi.fn(),
      registerSupplementaryOutlineProvider: vi.fn(),
      hasProvider: vi.fn(() => false),
      getProvider: vi.fn(),
      getSymbols: vi.fn()
    },
    editors: {
      getActiveEditor: vi.fn(() => null),
      setActiveEditor: vi.fn(),
      onActiveEditorChanged: vi.fn(() => ({ dispose: vi.fn() }))
    },
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    components: { FrameworkEditor: vi.fn() as any, PasswordFieldInput: vi.fn() as any, CollectionSettingsListEditor: vi.fn() as any, useCollectionSettingsPersistence: vi.fn() as any, TimeSeriesChart: vi.fn() as any, WhenExpressionEditor: vi.fn() as any, InlineCodeEditor: vi.fn() as any, ContextMenu: vi.fn() as any, GraphHandle: vi.fn() as any, Combobox: vi.fn() as any, Button: vi.fn() as any, Select: vi.fn() as any, TextField: vi.fn() as any },
    about: { registerChangelog: vi.fn() },
    notifications: {
      notify: vi.fn(),
      list: vi.fn(() => []),
      unreadCount: vi.fn(() => 0),
      markRead: vi.fn(),
      markAllRead: vi.fn(),
      dismissToast: vi.fn(),
      clear: vi.fn(),
      clearAll: vi.fn(),
      subscribe: vi.fn(() => ({ dispose: vi.fn() }))
    },
    queryEngines: { registerEngine: vi.fn(), invoke: vi.fn(), registerExecutionContextProvider: vi.fn(), onQueryEvent: vi.fn(), registerQueryPlanSupport: vi.fn(), registerEditorHeaderItem: vi.fn(), registerEditorStatusItem: vi.fn(), execute: vi.fn(), executeAndCollect: vi.fn(), getOutputs: vi.fn(() => []), readLargeValue: vi.fn() },
    editorLanguages: {
      registerMimeType: vi.fn(() => ({ dispose: vi.fn() })),
      registerLanguage: vi.fn(() => ({ dispose: vi.fn() })),
      registerCompletionProvider: vi.fn(() => ({ dispose: vi.fn() })),
      registerHoverProvider: vi.fn(() => ({ dispose: vi.fn() })),
      registerSignatureHelpProvider: vi.fn(() => ({ dispose: vi.fn() })),
      registerDiagnosticsProvider: vi.fn(() => ({ dispose: vi.fn() }))
    },
    assistant: {
      registerContextContribution: vi.fn(() => ({ dispose: vi.fn() })),
      registerToolContribution: vi.fn(() => ({ dispose: vi.fn() })),
      collectContext: vi.fn(async () => []),
      listTools: vi.fn(() => []),
      invokeTool: vi.fn(async () => ({ ok: false }))
    },
    payloadbuilderCatalog: { registerContribution: vi.fn() }
  } satisfies PluginContext;

  return {
    context,
    commands,
    registeredCommands,
    registerKeybinding,
    closeFile,
    showMessage,
    closeActiveValuePreview
  };
}

describe("core.layout close editor", () => {
  it("registers CmdOrCtrl+W keybinding", () => {
    const { context, registerKeybinding } = createContext();
    coreLayoutPlugin.activate(context);

    expect(registerKeybinding).toHaveBeenCalledWith(
      expect.objectContaining({
        commandId: "core.closeActive",
        key: "CmdOrCtrl+W"
      })
    );
  });

  it("requests active editor close without direct file closure", async () => {
    const file = makeFile({ dirtyVsDisk: false, dirtyVsBackend: false });
    const { context, commands, closeFile, showMessage } = createContext(file);
    const listener = vi.fn();
    window.addEventListener("shell:closeActiveEditor", listener);
    coreLayoutPlugin.activate(context);

    const handler = commands.get("core.closeActive");
    expect(handler).toBeTruthy();
    await handler?.();

    expect(showMessage).not.toHaveBeenCalled();
    expect(closeFile).not.toHaveBeenCalled();
    expect(listener).toHaveBeenCalledTimes(1);
    window.removeEventListener("shell:closeActiveEditor", listener);
  });

  it("registers tab move actions", () => {
    const { context } = createContext();
    coreLayoutPlugin.activate(context);

    expect(context.layout.registerTabContextMenu).toHaveBeenCalledWith(
      expect.objectContaining({
        actions: expect.arrayContaining([
          expect.objectContaining({
            id: "core.layout.tab.moveLeft",
            label: "Move to Left Group",
            enabledWhen: "canMoveToLeftGroup"
          }),
          expect.objectContaining({
            id: "core.layout.tab.moveRight",
            label: "Move to Right Group",
            enabledWhen: "canMoveToRightGroup"
          })
        ])
      })
    );
  });

  it("registers a command to toggle maximize state for the active editor group", async () => {
    const { context, commands, registeredCommands } = createContext();
    const listener = vi.fn();
    const unsubscribe = subscribeToggleMaximizeActiveEditorGroupRequests(listener);
    coreLayoutPlugin.activate(context);

    const command = registeredCommands.get("core.layout.toggleMaximizeActiveEditorGroup");
    expect(command).toMatchObject({
      title: "Toggle Maximize Active Editor Group",
      category: "View",
      enablement: "hasMultipleEditorGroups"
    });

    await commands.get("core.layout.toggleMaximizeActiveEditorGroup")?.();

    expect(listener).toHaveBeenCalledTimes(1);
    unsubscribe();
  });

  it("closes focused value preview before closing files", async () => {
    const file = makeFile({ dirtyVsDisk: false, dirtyVsBackend: false });
    const { context, commands, closeFile, closeActiveValuePreview } = createContext(file);
    closeActiveValuePreview.mockReturnValueOnce(true);
    coreLayoutPlugin.activate(context);

    const handler = commands.get("core.closeActive");
    await handler?.();

    expect(closeActiveValuePreview).toHaveBeenCalledTimes(1);
    expect(closeFile).not.toHaveBeenCalled();
  });

  it("leaves dirty confirmation to the shell close handler", async () => {
    const file = makeFile({ uri: "untitled:Query.sql", dirtyVsDisk: true });
    const { context, commands, closeFile, showMessage } = createContext(file);
    showMessage.mockResolvedValueOnce({ action: "cancel" });
    const listener = vi.fn();
    window.addEventListener("shell:closeActiveEditor", listener);
    coreLayoutPlugin.activate(context);

    const handler = commands.get("core.closeActive");
    await handler?.();

    expect(showMessage).not.toHaveBeenCalled();
    expect(closeFile).not.toHaveBeenCalled();
    expect(listener).toHaveBeenCalledTimes(1);
    window.removeEventListener("shell:closeActiveEditor", listener);
  });
});
