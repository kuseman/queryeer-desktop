import { beforeEach, describe, expect, it, vi } from "vitest";
import type { QueryOutputArtifact } from "@queryeer/api/backend/Types";
import type { FileEntity } from "@queryeer/api/files/FileEntity";
import type { LayoutToolbarMenuContribution, LayoutToolbarSelectContribution, TabHeaderStyleContribution } from "@queryeer/api/extensions/LayoutExtension";
import type { TooltipSectionContribution } from "@queryeer/api/extensions/TooltipExtension";
import type { PluginContext } from "@queryeer/api/plugin/Plugin";
import { getQueryPlanArtifactStore } from "./query-plan/artifact-store";
import { QUERY_VIEW_STATE_KEY } from "./QueryViewStateStore";

const registerQueryPlanOutputMock = vi.hoisted(() => vi.fn());

const mocks = vi.hoisted(() => ({
  initializeMock: vi.fn(),
  onQueryEventMock: vi.fn(),
  registerEngineResolverMock: vi.fn(),
  requestExecuteMock: vi.fn(),
  requestCancelMock: vi.fn(),
  requestScheduleMock: vi.fn(),
  onScheduleChangedMock: vi.fn(),
  setFilesRegistryMock: vi.fn()
}));

vi.mock("./QueryEngineService", () => ({
  getQueryEngineService: () => ({
    initialize: mocks.initializeMock,
    onQueryEvent: mocks.onQueryEventMock,
    registerEngineResolver: mocks.registerEngineResolverMock,
    registerExecutionContextProvider: () => () => undefined,
    requestExecute: mocks.requestExecuteMock,
    requestCancel: mocks.requestCancelMock,
    requestSchedule: mocks.requestScheduleMock,
    onScheduleChanged: mocks.onScheduleChangedMock
  })
}));

vi.mock("./QueryTextEditorRegistry", () => ({
  queryTextRegistry: {
    setFilesRegistry: mocks.setFilesRegistryMock
  }
}));

vi.mock("../../core/plugin-runtime/ExtensionRegistry", () => ({
  getEditorRegistryHost: () => ({
    getActiveEditor: () => null,
    onActiveEditorChanged: () => ({ dispose: () => {} }),
    setActiveEditor: () => {},
    registerContentRepository: () => () => {},
    resolveFileContent: () => undefined,
    broadcastContentUpdate: () => {},
    applyRecoveredContent: () => {},
    onContentDirty: () => () => {}
  }),
  getOutlineRegistry: () => ({
    registerOutlineProvider: () => {},
    registerSupplementaryOutlineProvider: () => {},
    hasProvider: () => false,
    getProvider: () => undefined,
    getSymbols: async () => []
  })
}));

vi.mock("./symbol-action-provider", () => ({
  createSymbolActionProvider: vi.fn(() => ({ id: "core.queryengine.symbolActions", getItems: async () => [] }))
}));

vi.mock("./symbol-action-registry", () => ({
  getSymbolActionRegistry: vi.fn(() => ({ getSymbolActions: () => [], setActions: vi.fn(), onDidChangeActions: vi.fn() }))
}));

vi.mock("./symbol-action-settings", () => ({
  SymbolActionsSettingsEditor: vi.fn(() => null)
}));

vi.mock("../core.settings/service", () => ({
  onCoreSettingsServiceInitialized: vi.fn()
}));

vi.mock("./query-plan/output", () => ({
  registerQueryPlanOutput: registerQueryPlanOutputMock
}));

import { coreQueryEnginePlugin } from "./plugin";

function createArtifact(id: string, capability: string, graphId: string): QueryOutputArtifact {
  return {
    id,
    capability,
    kind: "graph",
    title: `${capability}-${id}`,
    graph: {
      id: graphId,
      vertices: [{ id: "v1", label: "Node" }],
      edges: []
    }
  };
}

function makeFile(overrides: Partial<FileEntity> = {}): FileEntity {
  return {
    fileId: "file-1",
    version: 1,
    uri: "file:///C:/tmp/a.sql",
    mimeType: "application/sql",
    dirtyVsBackend: false,
    dirtyVsDisk: false,
    diskState: "inSync",
    openedAt: new Date().toISOString(),
    metadata: { keep: true },
    ...overrides
  };
}

function createContext(fileOrFiles: FileEntity | FileEntity[]): PluginContext {
  const files = Array.isArray(fileOrFiles) ? fileOrFiles : [fileOrFiles];
  const filesById = new Map<string, FileEntity>(files.map((file) => [file.fileId, file]));

  return {
    plugin: { id: "test.plugin", name: "Test plugin", version: "0.0.0" },
    isDependencyActive: () => false,
    services: { provide: () => ({ dispose: () => undefined }), get: () => undefined, require: () => { throw new Error("no services in this test"); } },
    backend: { invoke: async () => undefined as never, getState: async () => "healthy", onStateChanged: () => ({ dispose: () => undefined }) },
    metadataCache: { onChanged: () => ({ dispose: () => undefined }) },
    timeseries: { registerDashboard: () => ({ dispose: () => undefined }), openDashboard: async () => undefined },
    log: { info: () => undefined, warn: () => undefined, error: () => undefined },
    commands: {
      registerCommand: vi.fn(),
      executeCommand: vi.fn(async () => ({ commandId: "noop", executed: true })),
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
      getFile: vi.fn((fileId: string) => filesById.get(fileId)),
      listFiles: vi.fn(() => [...filesById.values()]),
      updateFile: vi.fn((fileId: string, update: Partial<FileEntity>) => {
        const existing = filesById.get(fileId);
        if (!existing) {
          return undefined;
        }
        const next = { ...existing, ...update };
        filesById.set(fileId, next);
        return next;
      }),
      subscribe: vi.fn(() => ({ dispose: vi.fn() })),
      registerMimeResolver: vi.fn(),
      registerEditorResolver: vi.fn(),
      classifyUri: vi.fn(() => "application/sql"),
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
      closeFile: vi.fn(),
      saveFile: vi.fn(),
      setActiveFileId: vi.fn(),
      getActiveFileId: vi.fn(() => null),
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
    menu: {
      registerMenuItem: vi.fn(),
      rebuildMenu: vi.fn(),
      onRebuild: vi.fn()
    },
    keybindings: { registerKeybinding: vi.fn() },
    dialog: {
      showMessage: vi.fn(),
      showOpenDialog: vi.fn(),
      showOpenFolder: vi.fn(),
      showSaveDialog: vi.fn(),
      showInputDialog: vi.fn(async () => ({ canceled: true, value: undefined }))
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
    notifications: createNotificationMock(),
    assistant: createAssistantRegistryMock(),
    queryEngines: { registerEngine: vi.fn(), invoke: vi.fn(), registerExecutionContextProvider: vi.fn(), onQueryEvent: vi.fn(), registerQueryPlanSupport: vi.fn(), registerEditorHeaderItem: vi.fn(), registerEditorStatusItem: vi.fn(), execute: vi.fn(), executeAndCollect: vi.fn(), getOutputs: vi.fn(() => []), readLargeValue: vi.fn() },
    editorLanguages: {
      registerMimeType: vi.fn(() => ({ dispose: vi.fn() })),
      registerLanguage: vi.fn(() => ({ dispose: vi.fn() })),
      registerCompletionProvider: vi.fn(() => ({ dispose: vi.fn() })),
      registerHoverProvider: vi.fn(() => ({ dispose: vi.fn() })),
      registerSignatureHelpProvider: vi.fn(() => ({ dispose: vi.fn() })),
      registerDiagnosticsProvider: vi.fn(() => ({ dispose: vi.fn() }))
    },
    payloadbuilderCatalog: { registerContribution: vi.fn() }
  };
}

function createAssistantRegistryMock() {
  return {
    registerContextContribution: vi.fn(() => ({ dispose: vi.fn() })),
    registerToolContribution: vi.fn(() => ({ dispose: vi.fn() })),
    collectContext: vi.fn(async () => []),
    listTools: vi.fn(() => []),
    invokeTool: vi.fn(async () => ({ ok: false }))
  };
}

function createNotificationMock() {
  return {
    notify: vi.fn(),
    list: vi.fn(() => []),
    unreadCount: vi.fn(() => 0),
    markRead: vi.fn(),
    markAllRead: vi.fn(),
    dismissToast: vi.fn(),
    clear: vi.fn(),
    clearAll: vi.fn(),
    subscribe: vi.fn(() => ({ dispose: vi.fn() }))
  };
}

describe("core.queryengine plugin", () => {
  beforeEach(() => {
    getQueryPlanArtifactStore().clear();
    registerQueryPlanOutputMock.mockReset();
    mocks.initializeMock.mockReset();
    mocks.onQueryEventMock.mockReset();
    mocks.registerEngineResolverMock.mockReset();
    mocks.requestExecuteMock.mockReset();
    mocks.requestCancelMock.mockReset();
    mocks.requestScheduleMock.mockReset();
    mocks.onScheduleChangedMock.mockReset();
    mocks.setFilesRegistryMock.mockReset();
  });

  it("registers a queryexecutable tab header style contribution", () => {
    const context = createContext(makeFile());

    coreQueryEnginePlugin.activate(context);

    expect(registerQueryPlanOutputMock).toHaveBeenCalledWith(context);

    expect(mocks.registerEngineResolverMock).toHaveBeenCalledTimes(1);

    const registerEditorMock = context.layout.registerEditor as ReturnType<typeof vi.fn>;
    expect(registerEditorMock).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "core.queryengine.editor",
        supportedContentCategories: ["text"],
        requiredCapabilities: ["queryexecutable"],
        canSplit: true
      })
    );

    const editorContribution = registerEditorMock.mock.calls[0]?.[0] as
      | { render?: (context?: { activeFile?: FileEntity; editorInstanceId?: string; editorGroupId?: string; isActiveEditorGroup?: boolean }) => unknown }
      | undefined;
    expect(typeof editorContribution?.render).toBe("function");
    const renderResult = editorContribution?.render?.({
      activeFile: makeFile(),
      editorInstanceId: "group-1:core.queryengine.editor",
      editorGroupId: "group-1",
      isActiveEditorGroup: true
    }) as {
      props?: {
        editorInstanceId?: string;
        editorGroupId?: string;
        isActiveEditorGroup?: boolean;
      }
    } | undefined;
    expect(renderResult?.props?.editorInstanceId).toBe("group-1:core.queryengine.editor");
    expect(renderResult?.props?.editorGroupId).toBe("group-1");
    expect(renderResult?.props?.isActiveEditorGroup).toBe(true);

    const registerTabHeaderStyleMock = context.layout.registerTabHeaderStyle as ReturnType<typeof vi.fn>;
    expect(registerTabHeaderStyleMock).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "core.queryengine.tabHeaderStyle.execution"
      })
    );
  });

  it("styles only the file whose tab metadata is running in the rendered group", () => {
    const context = createContext(makeFile());
    coreQueryEnginePlugin.activate(context);

    const registerTabHeaderStyleMock = context.layout.registerTabHeaderStyle as ReturnType<typeof vi.fn>;
    const contribution = registerTabHeaderStyleMock.mock.calls.find(
      (call) => call[0]?.id === "core.queryengine.tabHeaderStyle.execution"
    )?.[0] as TabHeaderStyleContribution | undefined;
    expect(contribution).toBeDefined();

    const runningFile = makeFile({
      metadata: {
        "core.queryengine.tabStateByGroup": { "group-1": "running" }
      }
    });
    const siblingFile = makeFile({ fileId: "file-2", metadata: {} });
    const baseContext = {
      isActive: false,
      editorGroupId: "group-1",
      hasCapability: () => true
    };

    expect(contribution?.render({ ...baseContext, file: runningFile })).toMatchObject({
      className: "queryengine-tab-state-running",
      indicatorClassName: "queryengine-tab-indicator-running"
    });
    expect(contribution?.render({ ...baseContext, file: siblingFile })).toBeNull();
    expect(contribution?.render({ ...baseContext, editorGroupId: "group-2", file: runningFile })).toBeNull();
  });

  it("updates tab metadata from running to cleared on completion", () => {
    const file = makeFile();
    const context = createContext(file);
    coreQueryEnginePlugin.activate(context);

    const listener = mocks.onQueryEventMock.mock.calls[0]?.[0] as
      | ((event: { method: string; params?: { queryExecutionId?: string } }, executeContext?: { fileId?: string; targetOutputSessionId?: string }) => void)
      | undefined;
    expect(listener).toBeTypeOf("function");

    listener?.(
      { method: "query.started", params: { queryExecutionId: "q-1" } },
      { fileId: "file-1", targetOutputSessionId: "core.queryengine:group-1" }
    );
    expect(context.files.updateFile).toHaveBeenCalledWith(
      "file-1",
      expect.objectContaining({
        metadata: expect.objectContaining({
          keep: true,
          "core.queryengine.tabStateByGroup": { "group-1": "running" },
          "core.queryengine.hasRunningQuery": true
        })
      })
    );

    listener?.({ method: "queryengine.completed", params: { queryExecutionId: "q-1" } }, { fileId: "file-1", targetOutputSessionId: "core.queryengine:group-1" });
    expect(context.files.updateFile).toHaveBeenLastCalledWith(
      "file-1",
      expect.objectContaining({
        metadata: expect.objectContaining({
          keep: true
        })
      })
    );
    const lastCallMetadata = (context.files.updateFile as ReturnType<typeof vi.fn>).mock.calls.at(-1)?.[1]
      ?.metadata as Record<string, unknown>;
    expect(lastCallMetadata["core.queryengine.tabStateByGroup"]).toBeUndefined();
    expect(lastCallMetadata["core.queryengine.hasRunningQuery"]).toBeUndefined();
  });

  it("keeps failed tab metadata until next execution", () => {
    const file = makeFile();
    const context = createContext(file);
    coreQueryEnginePlugin.activate(context);

    const listener = mocks.onQueryEventMock.mock.calls[0]?.[0] as
      | ((event: { method: string; params?: { queryExecutionId?: string } }, executeContext?: { fileId?: string; targetOutputSessionId?: string }) => void)
      | undefined;
    expect(listener).toBeTypeOf("function");

    listener?.(
      { method: "query.started", params: { queryExecutionId: "q-2" } },
      { fileId: "file-1", targetOutputSessionId: "core.queryengine:group-1" }
    );
    listener?.({ method: "queryengine.failed", params: { queryExecutionId: "q-2" } }, { fileId: "file-1", targetOutputSessionId: "core.queryengine:group-1" });

    expect(context.files.updateFile).toHaveBeenLastCalledWith(
      "file-1",
      expect.objectContaining({
        metadata: expect.objectContaining({
          "core.queryengine.tabStateByGroup": { "group-1": "failed" }
        })
      })
    );
    const lastCallMetadata = (context.files.updateFile as ReturnType<typeof vi.fn>).mock.calls.at(-1)?.[1]
      ?.metadata as Record<string, unknown>;
    expect(lastCallMetadata["core.queryengine.hasRunningQuery"]).toBeUndefined();
  });

  it("marks tab as failed when execute preflight emits queryengine.failed", () => {
    const file = makeFile();
    const context = createContext(file);
    coreQueryEnginePlugin.activate(context);

    const listener = mocks.onQueryEventMock.mock.calls[0]?.[0] as
      | ((event: { method: string; params?: { queryExecutionId?: string } }, executeContext?: { fileId?: string; targetOutputSessionId?: string }) => void)
      | undefined;
    expect(listener).toBeTypeOf("function");

    listener?.(
      { method: "query.started", params: { queryExecutionId: "q-3" } },
      { fileId: "file-1", targetOutputSessionId: "core.queryengine:group-1" }
    );
    listener?.({ method: "queryengine.failed", params: { queryExecutionId: "q-3" } }, { fileId: "file-1", targetOutputSessionId: "core.queryengine:group-1" });

    expect(context.files.updateFile).toHaveBeenLastCalledWith(
      "file-1",
      expect.objectContaining({
        metadata: expect.objectContaining({
          "core.queryengine.tabStateByGroup": { "group-1": "failed" }
        })
      })
    );
    const lastCallMetadata = (context.files.updateFile as ReturnType<typeof vi.fn>).mock.calls.at(-1)?.[1]
      ?.metadata as Record<string, unknown>;
    expect(lastCallMetadata["core.queryengine.hasRunningQuery"]).toBeUndefined();
  });

it("marks backend-dependent commands with backendHealthy enablement", () => {
    const context = createContext(makeFile());
    coreQueryEnginePlugin.activate(context);

    const registerCommandMock = context.commands.registerCommand as ReturnType<typeof vi.fn>;
    expect(registerCommandMock).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "core.queryengine.execute",
        enablement: "backendHealthy && hasActiveQueryExecutableFile && activeEditorGroupHasRunningQuery != true && activeEditorGroupHasQuerySchedule != true"
      })
    );
    expect(registerCommandMock).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "core.queryengine.cancel",
        enablement: "hasActiveQueryExecutableFile && (activeEditorGroupHasRunningQuery == true || activeEditorGroupHasQuerySchedule == true)"
      })
    );

    const registerKeybindingMock = context.keybindings.registerKeybinding as ReturnType<typeof vi.fn>;
    expect(registerKeybindingMock).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "core.queryengine.keybinding.execute",
        key: "F5",
        when: "global",
        scope: "global"
      })
    );
    expect(registerKeybindingMock).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "core.queryengine.keybinding.cancel",
        commandId: "core.queryengine.cancel",
        key: "Escape",
        when: "hasActiveQueryExecutableFile && (activeEditorGroupHasRunningQuery == true || activeEditorGroupHasQuerySchedule == true)",
        scope: "global"
      })
    );
  });

  it("registers output and text format toolbar select contributions", () => {
    const context = createContext(makeFile());

    coreQueryEnginePlugin.activate(context);

    const registerToolbarActionMock = context.layout.registerToolbarAction as ReturnType<typeof vi.fn>;
    expect(registerToolbarActionMock).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "core.queryengine.toolbar.output.select",
        type: "select",
        when: "hasActiveQueryExecutableFile"
      })
    );
    expect(registerToolbarActionMock).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "core.queryengine.toolbar.output.text.format",
        type: "select",
        when: "hasActiveQueryExecutableFile"
      })
    );
  });

  it("registers legacy interval commands and reflects schedules in the owning group tab", async () => {
    const file = makeFile();
    const context = createContext(file);
    let scheduleChanged: ((params: { fileId: string; outputSessionId: string; state?: { intervalSeconds: number; paused: boolean; consecutiveInfrastructureFailures: number } }) => void) | undefined;
    mocks.onScheduleChangedMock.mockImplementation((listener) => {
      scheduleChanged = listener;
      return () => {};
    });

    coreQueryEnginePlugin.activate(context);

    const commands = (context.commands.registerCommand as ReturnType<typeof vi.fn>).mock.calls.map((call) => call[0]);
    const intervalCommand = commands.find((command) => command.id === "core.queryengine.executeEvery5Seconds");
    expect(intervalCommand).toBeDefined();
    await intervalCommand.handler();
    expect(mocks.requestScheduleMock).toHaveBeenCalledWith({ intervalSeconds: 5 });

    scheduleChanged?.({
      fileId: file.fileId,
      outputSessionId: "core.queryengine:left",
      state: { intervalSeconds: 5, paused: false, consecutiveInfrastructureFailures: 0 }
    });
    const updated = context.files.getFile(file.fileId)!;
    const style = (context.layout.registerTabHeaderStyle as ReturnType<typeof vi.fn>).mock.calls[0]?.[0] as TabHeaderStyleContribution;
    expect(style.render({
      file: updated,
      isActive: true,
      editorGroupId: "left",
      hasCapability: () => true
    })).toEqual(expect.objectContaining({ statusIconTitle: "Executing every 5 seconds" }));
    expect(style.render({
      file: updated,
      isActive: false,
      editorGroupId: "right",
      hasCapability: () => true
    })).toBeNull();

    const tooltip = (context.tooltip.registerTooltipSection as ReturnType<typeof vi.fn>).mock.calls
      .map((call) => call[0])
      .find((contribution) => contribution.id === "core.queryengine.tooltip.schedule") as TooltipSectionContribution;
    expect(tooltip.render({ file: updated, editorGroupId: "left" })).toEqual({
      label: "Recurring execution",
      value: "Every 5 seconds"
    });
    expect(tooltip.render({ file: updated, editorGroupId: "right" })).toBeNull();
  });

  it("does not add execute commands to the application menu", () => {
    const context = createContext(makeFile());
    coreQueryEnginePlugin.activate(context);

    const menuIds = (context.menu.registerMenuItem as ReturnType<typeof vi.fn>).mock.calls
      .map((call) => call[0]?.id as string | undefined);
    expect(menuIds.some((id) => id?.startsWith("core.menu.tools.execute"))).toBe(false);
  });

  it("hides disabled schedule choices while keeping schedule stop available", () => {
    const file = makeFile();
    const context = createContext(file);
    (context.commands.canExecuteCommand as ReturnType<typeof vi.fn>).mockReturnValue(false);
    coreQueryEnginePlugin.activate(context);

    const toolbar = (context.layout.registerToolbarAction as ReturnType<typeof vi.fn>).mock.calls
      .map((call) => call[0])
      .find((action) => action.id === "core.queryengine.toolbar.execute") as LayoutToolbarMenuContribution;
    const toolbarContext = {
      activeFile: file,
      activeEditorGroupId: "left",
      editorGroupCount: 1,
      hasMultipleEditorGroups: false
    };

    expect(toolbar.getItems(toolbarContext)).toEqual([]);
    toolbar.onSelect("interval:5", toolbarContext);
    expect(mocks.requestScheduleMock).not.toHaveBeenCalled();

    const scheduledFile = context.files.updateFile(file.fileId, {
      metadata: {
        "core.queryengine.scheduleByGroup": {
          left: { intervalSeconds: 5, paused: false, consecutiveInfrastructureFailures: 0 }
        }
      }
    });
    expect(toolbar.getItems({ ...toolbarContext, activeFile: scheduledFile })).toEqual([
      { value: "stop", label: "Stop scheduled execution" }
    ]);
    toolbar.onSelect("stop", { ...toolbarContext, activeFile: scheduledFile });
    expect(mocks.requestCancelMock).toHaveBeenCalledWith({
      fileIdOverride: file.fileId,
      targetEditorGroupId: "left",
      targetOutputSessionId: "core.queryengine:left"
    });
  });

  it("schedules a custom whole-number interval from the toolbar", async () => {
    const file = makeFile();
    const context = createContext(file);
    context.dialog.showInputDialog = vi.fn(async () => ({ canceled: false, value: " 17 " }));
    coreQueryEnginePlugin.activate(context);

    const toolbar = (context.layout.registerToolbarAction as ReturnType<typeof vi.fn>).mock.calls
      .map((call) => call[0])
      .find((action) => action.id === "core.queryengine.toolbar.execute") as LayoutToolbarMenuContribution;
    const toolbarContext = {
      activeFile: file,
      activeEditorGroupId: "left",
      editorGroupCount: 1,
      hasMultipleEditorGroups: false
    };

    expect(toolbar.getItems(toolbarContext)).toContainEqual({ value: "custom", label: "Custom interval..." });
    await toolbar.onSelect("custom", toolbarContext);

    expect(context.dialog.showInputDialog).toHaveBeenCalledWith({
      title: "Custom Recurring Execution",
      message: "Interval in seconds (positive whole number)",
      placeholder: "60"
    });
    expect(mocks.requestScheduleMock).toHaveBeenCalledWith({
      fileIdOverride: file.fileId,
      targetEditorGroupId: "left",
      targetOutputSessionId: "core.queryengine:left",
      intervalSeconds: 17
    });
  });

  it("rejects an invalid custom interval", async () => {
    const file = makeFile();
    const context = createContext(file);
    context.dialog.showInputDialog = vi.fn(async () => ({ canceled: false, value: "1.5" }));
    coreQueryEnginePlugin.activate(context);

    const toolbar = (context.layout.registerToolbarAction as ReturnType<typeof vi.fn>).mock.calls
      .map((call) => call[0])
      .find((action) => action.id === "core.queryengine.toolbar.execute") as LayoutToolbarMenuContribution;
    await toolbar.onSelect("custom", {
      activeFile: file,
      activeEditorGroupId: "left",
      editorGroupCount: 1,
      hasMultipleEditorGroups: false
    });

    expect(mocks.requestScheduleMock).not.toHaveBeenCalled();
    expect(context.dialog.showMessage).toHaveBeenCalledWith({
      title: "Invalid Interval",
      message: "Enter a positive whole number of seconds.",
      severity: "warning"
    });
  });

  it("stores toolbar output selection under the active editor group session", () => {
    const file = makeFile();
    const context = createContext(file);
    coreQueryEnginePlugin.activate(context);

    const registerToolbarActionMock = context.layout.registerToolbarAction as ReturnType<typeof vi.fn>;
    const outputSelect = registerToolbarActionMock.mock.calls
      .map((call) => call[0])
      .find((action) => action.id === "core.queryengine.toolbar.output.select") as LayoutToolbarSelectContribution | undefined;
    expect(outputSelect).toBeDefined();

    outputSelect?.onChange("core.queryengine.output.text", {
      activeFile: file,
      activeEditorGroupId: "group-2",
      editorGroupCount: 2,
      hasMultipleEditorGroups: true
    });

    const latestFile = context.files.getFile("file-1") as FileEntity;
    const persisted = latestFile.persistentViewState?.[QUERY_VIEW_STATE_KEY] as {
      version: number;
      sessions: Record<string, { executionTargetOutputId?: string }>;
    };

    expect(persisted.version).toBe(2);
    expect(persisted.sessions["core.queryengine:group-2"]?.executionTargetOutputId).toBe("core.queryengine.output.text");
    expect(persisted.sessions["core.queryengine:group-1"]).toBeUndefined();
  });

  it("stores plan artifacts on completion and prunes stale files", () => {
    const context = createContext(makeFile());
    coreQueryEnginePlugin.activate(context);

    const listener = mocks.onQueryEventMock.mock.calls[0]?.[0] as
      | ((event: { method: string; params?: { queryExecutionId?: string; artifacts?: unknown[] } }, executeContext?: { fileId?: string }) => void)
      | undefined;
    expect(listener).toBeTypeOf("function");

    listener?.(
      { method: "query.started", params: { queryExecutionId: "q-plan-1" } },
      { fileId: "file-1" }
    );
    listener?.({
      method: "queryengine.completed",
      params: {
        queryExecutionId: "q-plan-1",
        artifacts: [
          createArtifact("rows-1", "rows", "rows-graph"),
          createArtifact("plan-1", "plan", "plan-graph")
        ]
      }
    }, {});

    const store = getQueryPlanArtifactStore();
    expect(store.list("file-1").map((artifact) => artifact.id)).toEqual(["plan-1"]);

    store.rememberArtifacts("file-zombie", [createArtifact("plan-z", "plan", "graph-z")]);
    expect(store.list("file-zombie").map((artifact) => artifact.id)).toEqual(["plan-z"]);

    const filesSubscription = (context.files.subscribe as ReturnType<typeof vi.fn>).mock.calls[0]?.[0] as
      | ((files: FileEntity[]) => void)
      | undefined;
    expect(filesSubscription).toBeTypeOf("function");
    filesSubscription?.([makeFile({ fileId: "file-1" })]);

expect(store.list("file-zombie")).toEqual([]);
    expect(store.list("file-1").map((artifact) => artifact.id)).toEqual(["plan-1"]);
  });

  describe("split pane tab indicator isolation", () => {
    it("does not mutate tab state shared by cloned file metadata", () => {
      const sharedTabState = { "group-1": "failed" as const };
      const sourceFile = makeFile({
        metadata: { "core.queryengine.tabStateByGroup": sharedTabState }
      });
      const clonedFile = makeFile({
        fileId: "file-2",
        uri: "untitled:Untitled1.sql",
        metadata: { "core.queryengine.tabStateByGroup": sharedTabState }
      });
      const context = createContext([sourceFile, clonedFile]);
      coreQueryEnginePlugin.activate(context);

      const listener = mocks.onQueryEventMock.mock.calls[0]?.[0] as
        | ((event: { method: string; params?: { queryExecutionId?: string } }, executeContext?: { fileId?: string; targetOutputSessionId?: string }) => void)
        | undefined;

      listener?.(
        { method: "query.started", params: { queryExecutionId: "q-cloned-file" } },
        { fileId: "file-2", targetOutputSessionId: "core.queryengine:group-2" }
      );

      expect(sharedTabState).toEqual({ "group-1": "failed" });
      expect(context.files.getFile("file-1")?.metadata?.["core.queryengine.tabStateByGroup"]).toEqual({
        "group-1": "failed"
      });
      expect(context.files.getFile("file-2")?.metadata?.["core.queryengine.tabStateByGroup"]).toEqual({
        "group-1": "failed",
        "group-2": "running"
      });
    });

    it("only marks tab as running for the session that started the query", () => {
      const file = makeFile();
      const context = createContext(file);
      coreQueryEnginePlugin.activate(context);

      const listener = mocks.onQueryEventMock.mock.calls[0]?.[0] as
        | ((event: { method: string; params?: { queryExecutionId?: string } }, executeContext?: { fileId?: string; targetOutputSessionId?: string }) => void)
        | undefined;
      expect(listener).toBeTypeOf("function");

      listener?.(
        { method: "query.started", params: { queryExecutionId: "q-split-1" } },
        { fileId: "file-1", targetOutputSessionId: "core.queryengine:group-1" }
      );

      expect(context.files.updateFile).toHaveBeenCalledWith(
        "file-1",
        expect.objectContaining({
          metadata: expect.objectContaining({
            "core.queryengine.tabStateByGroup": { "group-1": "running" }
          })
        })
      );

      const group2StartCall = (context.files.updateFile as ReturnType<typeof vi.fn>).mock.calls.find(
        (call) =>
          call[1]?.metadata?.["core.queryengine.tabStateByGroup"]?.["group-2"] === "running"
      );
      expect(group2StartCall).toBeUndefined();
    });

    it("preserves tab state in one group when another group completes", () => {
      const file = makeFile();
      const context = createContext(file);
      coreQueryEnginePlugin.activate(context);

      const listener = mocks.onQueryEventMock.mock.calls[0]?.[0] as
        | ((event: { method: string; params?: { queryExecutionId?: string } }, executeContext?: { fileId?: string; targetOutputSessionId?: string }) => void)
        | undefined;
      expect(listener).toBeTypeOf("function");

      listener?.(
        { method: "query.started", params: { queryExecutionId: "q-split-1" } },
        { fileId: "file-1", targetOutputSessionId: "core.queryengine:group-1" }
      );
      listener?.(
        { method: "query.started", params: { queryExecutionId: "q-split-2" } },
        { fileId: "file-1", targetOutputSessionId: "core.queryengine:group-2" }
      );

      expect(context.files.updateFile).toHaveBeenCalledWith(
        "file-1",
        expect.objectContaining({
          metadata: expect.objectContaining({
            "core.queryengine.tabStateByGroup": { "group-1": "running", "group-2": "running" }
          })
        })
      );

      listener?.(
        { method: "queryengine.completed", params: { queryExecutionId: "q-split-1" } },
        { fileId: "file-1", targetOutputSessionId: "core.queryengine:group-1" }
      );

      expect(context.files.updateFile).toHaveBeenLastCalledWith(
        "file-1",
        expect.objectContaining({
          metadata: expect.objectContaining({
            "core.queryengine.tabStateByGroup": { "group-2": "running" }
          })
        })
      );
    });

    it("marks only the failed group's tab state to failed", () => {
      const file = makeFile();
      const context = createContext(file);
      coreQueryEnginePlugin.activate(context);

      const listener = mocks.onQueryEventMock.mock.calls[0]?.[0] as
        | ((event: { method: string; params?: { queryExecutionId?: string } }, executeContext?: { fileId?: string; targetOutputSessionId?: string }) => void)
        | undefined;
      expect(listener).toBeTypeOf("function");

      listener?.(
        { method: "query.started", params: { queryExecutionId: "q-split-1" } },
        { fileId: "file-1", targetOutputSessionId: "core.queryengine:group-1" }
      );
      listener?.(
        { method: "query.started", params: { queryExecutionId: "q-split-2" } },
        { fileId: "file-1", targetOutputSessionId: "core.queryengine:group-2" }
      );

      (context.files.updateFile as ReturnType<typeof vi.fn>).mockClear();

      listener?.(
        { method: "queryengine.failed", params: { queryExecutionId: "q-split-1" } },
        { fileId: "file-1", targetOutputSessionId: "core.queryengine:group-1" }
      );

      expect(context.files.updateFile).toHaveBeenCalledWith(
        "file-1",
        expect.objectContaining({
          metadata: expect.objectContaining({
            "core.queryengine.tabStateByGroup": { "group-1": "failed", "group-2": "running" }
          })
        })
      );
    });
  });
});
