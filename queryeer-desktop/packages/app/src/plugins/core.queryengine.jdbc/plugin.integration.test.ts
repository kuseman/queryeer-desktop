import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PluginContext } from "@queryeer/api/plugin/Plugin";
import { JDBC_SERVICE } from "@queryeer/api/queryengine/JdbcService";
import { PluginServiceHost } from "../../core/plugin-runtime/plugin-services";
import { getJdbcDialect } from "./jdbc-dialect-registry";
import {
  registerJdbcQueryPlanDialectSupport,
  unregisterJdbcQueryPlanDialectSupport
} from "../core.queryengine/query-plan/supported-dialects";
import {
  clearFlowNodeTypeContributionsForTests,
  getFlowNodeTypeContribution
} from "../core.flow/flow-node-type-contributions";
import { getJdbcTreeContextMenuRegistry, resetJdbcTreeContextMenuRegistry } from "./jdbc-tree-context-menu-registry";
import type { JdbcTreeNode } from "./jdbc-navigation-types";
import { getGraphDocumentRepository } from "../core.graph/GraphDocumentRepository";
import {
  JDBC_SCHEMA_GRAPH_EXTENSION,
  JDBC_SCHEMA_GRAPH_MIME_TYPE
} from "./jdbc-schema-graph-constants";
import { createContextChain } from "../core.commands/context-chain";
import { setCommandContextChain } from "../core.commands/command-context-accessor";
import { ContextPriority } from "../core.commands/context-priority";

const mocks = vi.hoisted(() => ({
  registerExecutionContextProviderMock: vi.fn(),
  registerEngineResolverMock: vi.fn(),
  onQueryEventMock: vi.fn(),
  requestExecuteMock: vi.fn(),
  executeQueryForFlowMock: vi.fn(),
  invokeMock: vi.fn(async (): Promise<unknown> => []),
  getConfiguredJdbcConnectionsMock: vi.fn<() => unknown[]>(() => []),
  loadConnectionRootsMock: vi.fn(),
  openQuickCommandMock: vi.fn(),
  readViewStateMock: vi.fn(() => ({})),
  setIncludeActualPlanMock: vi.fn(),
  getCoreSettingsServiceMock: vi.fn<() => unknown | null>(() => null),
  onSettingsInitializedMock: vi.fn<(listener: (service: unknown) => void) => () => void>(() => () => {})
}));

vi.mock("../core.queryengine/QueryEngineService", () => ({
  getQueryEngineService: () => ({
    registerExecutionContextProvider: mocks.registerExecutionContextProviderMock,
    registerEngineResolver: mocks.registerEngineResolverMock,
    onQueryEvent: mocks.onQueryEventMock,
    requestExecute: mocks.requestExecuteMock,
    invoke: mocks.invokeMock
  })
}));

vi.mock("../core.queryengine/QueryViewStateStore", () => ({
  getQueryViewStateStore: () => ({
    read: mocks.readViewStateMock,
    setIncludeActualPlan: mocks.setIncludeActualPlanMock
  })
}));

vi.mock("../core.queryengine/flow-query-execution", () => ({
  executeQueryForFlow: mocks.executeQueryForFlowMock
}));

vi.mock("../core.settings/service", () => ({
  getCoreSettingsService: () => mocks.getCoreSettingsServiceMock(),
  onCoreSettingsServiceInitialized: (listener: (service: unknown) => void) =>
    mocks.onSettingsInitializedMock(listener)
}));

vi.mock("./jdbc-navigation-store", () => ({
  getJdbcNavigationStore: () => ({
    loadConnectionRoots: mocks.loadConnectionRootsMock
  })
}));

vi.mock("./jdbc-settings", () => ({
  getConfiguredJdbcConnections: mocks.getConfiguredJdbcConnectionsMock,
  parseJdbcConnectionDefinitions: vi.fn((v: unknown[]) => v),
  JDBC_CONNECTIONS_SETTING_ID: "core.queryengine.jdbc.connections"
}));

vi.mock("../core.quickcommand/service", () => ({
  getQuickCommandService: () => ({ open: mocks.openQuickCommandMock })
}));

import { coreQueryEngineJdbcPlugin } from "./plugin";

import type { FileEntity } from "@queryeer/api/files/FileEntity";

const defaultJdbcConnections = [
  { connectionId: "conn-a", title: "DB Alpha", dialectId: "jdbc", enabled: true, url: "jdbc:a" },
  { connectionId: "conn-b", title: "DB Beta", dialectId: "jdbc", enabled: true, url: "jdbc:b" }
];

function createContext(): PluginContext {
  const filesById = new Map<string, FileEntity>([
    [
      "file-1",
      {
        fileId: "file-1",
        version: 1,
        uri: "file:///file-1.sql",
        mimeType: "application/sql",
        dirtyVsBackend: false,
        dirtyVsDisk: false,
        diskState: "inSync",
        openedAt: new Date().toISOString(),
        metadata: {}
      }
    ]
  ]);

  return {
    plugin: { id: "test.plugin", name: "Test plugin", version: "0.0.0" },
    isDependencyActive: () => false,
    services: { provide: () => ({ dispose: () => undefined }), get: () => undefined, require: () => { throw new Error("no services in this test"); } },
    backend: { invoke: async () => undefined as never },
    metadataCache: { onChanged: () => ({ dispose: () => undefined }) },
    timeseries: { registerDashboard: () => ({ dispose: () => undefined }), openDashboard: async () => undefined },
    commands: {
      registerCommand: vi.fn(),
      executeCommand: vi.fn(async () => ({ commandId: "noop", executed: true })),
      canExecuteCommand: vi.fn(() => true)
    },
    filesystems: { registerFileSystem: vi.fn() },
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
        if (!existing) return undefined;
        const next = { ...existing, ...update } as FileEntity;
        filesById.set(fileId, next);
        return next;
      }),
      subscribe: vi.fn(() => ({ dispose: vi.fn() })),
      registerMimeResolver: vi.fn(),
      registerEditorResolver: vi.fn(),
      classifyUri: vi.fn(() => "application/sql"),
      resolveEditor: vi.fn(),
      getEditorState: vi.fn((fileId: string, key: string) => {
        const file = filesById.get(fileId);
        return file?.persistentViewState?.[key];
      }),
      setEditorState: vi.fn((fileId: string, key: string, value: unknown) => {
        const file = filesById.get(fileId);
        if (!file) return;
        file.persistentViewState = { ...(file.persistentViewState ?? {}), [key]: value };
      }),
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
      showSaveDialog: vi.fn()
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
    quickcommand: { registerProvider: vi.fn() },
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
    whenExpressions: {
      registerTemplates: vi.fn(() => ({ dispose: vi.fn() })),
      registerVariables: vi.fn(() => ({ dispose: vi.fn() }))
    },
    expressions: { registerNamespace: vi.fn(() => ({ dispose: vi.fn() })) },
    graphNodeTypes: { registerNodeType: vi.fn(), unregisterNodeType: vi.fn(), getComponent: vi.fn(), getAll: vi.fn(() => new Map()) },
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
    components: { FrameworkEditor: vi.fn() as any, PasswordFieldInput: vi.fn() as any, CollectionSettingsListEditor: vi.fn() as any, useCollectionSettingsPersistence: vi.fn() as any, TimeSeriesChart: vi.fn() as any },
    about: { registerChangelog: vi.fn() },
    notifications: createNotificationMock(),
    assistant: createAssistantRegistryMock(),
    queryEngines: {
      registerEngine: vi.fn(() => ({ dispose: vi.fn() })),
      invoke: mocks.invokeMock as unknown as PluginContext["queryEngines"]["invoke"],
      registerExecutionContextProvider: mocks.registerExecutionContextProviderMock,
      onQueryEvent: mocks.onQueryEventMock,
      registerEditorHeaderItem: vi.fn(() => ({ dispose: vi.fn() })),
      registerEditorStatusItem: vi.fn(() => ({ dispose: vi.fn() })),
      execute: vi.fn(),
      readLargeValue: vi.fn()
    },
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

describe("core.queryengine.jdbc plugin integration", () => {
  beforeEach(() => {
    mocks.registerExecutionContextProviderMock.mockReset();
    mocks.registerEngineResolverMock.mockReset();
    mocks.onQueryEventMock.mockReset();
    mocks.requestExecuteMock.mockReset();
    mocks.executeQueryForFlowMock.mockReset();
    mocks.invokeMock.mockReset();
    mocks.invokeMock.mockResolvedValue([]);
    mocks.loadConnectionRootsMock.mockReset();
    mocks.getConfiguredJdbcConnectionsMock.mockReset();
    mocks.getConfiguredJdbcConnectionsMock.mockReturnValue(defaultJdbcConnections);
    mocks.getCoreSettingsServiceMock.mockReset();
    mocks.onSettingsInitializedMock.mockReset();
    mocks.readViewStateMock.mockReset();
    mocks.readViewStateMock.mockReturnValue({});
    mocks.setIncludeActualPlanMock.mockReset();
    mocks.getCoreSettingsServiceMock.mockReturnValue(null);
    mocks.onSettingsInitializedMock.mockReturnValue(() => {});
    mocks.executeQueryForFlowMock.mockResolvedValue({ rowsAffected: 1, rows: [{ ok: true }], preview: "select 1" });
    setCommandContextChain(createContextChain());
    clearFlowNodeTypeContributionsForTests();
    resetJdbcTreeContextMenuRegistry();
    getGraphDocumentRepository().clearForTests();
  });

  it("offers dialect plugins its registries as JDBC_SERVICE", () => {
    const services = new PluginServiceHost();
    const provider = { id: "core.queryengine.jdbc", name: "JDBC", version: "0.1.0" };
    coreQueryEngineJdbcPlugin.activate({ ...createContext(), services: services.forPlugin(provider, () => false) });

    const jdbc = services
      .forPlugin({ id: "dialect", name: "Dialect", version: "1.0.0" }, (id) => id === provider.id)
      .require(JDBC_SERVICE);
    expect(Object.keys(jdbc).sort()).toEqual(["dialects", "treeActions", "treeContextMenu"]);
    // The same registry as the deprecated context.jdbcDialects
    const registration = jdbc.dialects.registerDialect({ dialectId: "service-test" });
    expect(getJdbcDialect("service-test")).toEqual({ dialectId: "service-test" });
    registration.dispose();
    expect(getJdbcDialect("service-test")).toBeUndefined();
    expect(jdbc.treeActions.registerTemplate).toBeTypeOf("function");
  });

  it("registers its settings, without the driver settings core's core.jdbcdrivers registers", () => {
    const context = createContext();
    coreQueryEngineJdbcPlugin.activate(context);

    expect(context.queryEngines.registerEngine).toHaveBeenCalledWith({
      engineId: "jdbc",
      mimeTypes: ["application/sql"]
    });
    expect(context.queryEngines.registerEditorStatusItem).toHaveBeenCalledWith(
      expect.objectContaining({ id: "core.queryengine.jdbc.connectionStatus" })
    );

    const contribution = vi.mocked(context.settings.registerSettings).mock.calls[0][0];
    expect(contribution.settings.find((setting) => setting.title === "Database Connections")?.sectionPath)
      .toEqual(["Query Engine", "SQL Databases"]);
    expect(contribution.settings.some((setting) => setting.sectionPath?.includes("Drivers"))).toBe(false);
  });

  it("contributes JDBC flow query node type", () => {
    mocks.getConfiguredJdbcConnectionsMock.mockReturnValue([
      { connectionId: "conn-a", title: "Orders", dialectId: "sqlserver", enabled: true, url: "jdbc:a" },
      { connectionId: "conn-disabled", title: "Disabled", dialectId: "jdbc", enabled: false, url: "jdbc:b" }
    ]);

    coreQueryEngineJdbcPlugin.activate(createContext());

    const contribution = getFlowNodeTypeContribution("jdbc.query");
    expect(contribution?.title).toBe("SQL Query");
    expect(contribution?.getSummary?.({
      node: {
        index: 0,
        action: "select 1",
        range: { metadataStartLine: 1, metadataEndLine: 4, actionStartLine: 5, actionEndLine: 5 },
        metadata: {
          id: "load",
          type: "jdbc.query",
          additional: { jdbc: { connection: "Orders", database: "reporting" } }
        }
      }
    })).toEqual([
      { label: "Connection", value: "Orders" },
      { label: "Database", value: "reporting" }
    ]);
    expect(contribution?.validateConfiguration?.({
      node: {
        index: 0,
        action: "select 1",
        range: { metadataStartLine: 1, metadataEndLine: 4, actionStartLine: 5, actionEndLine: 5 },
        metadata: {
          id: "load",
          type: "jdbc.query",
          additional: { jdbc: { database: "reporting" } }
        }
      }
    })).toEqual([
      { field: "jdbc.connection", message: "Connection is required." }
    ]);
  });

  it("registers schema diagram context actions for current group and side group", () => {
    const context = createContext();

    coreQueryEngineJdbcPlugin.activate(context);

    const schemaGraphView = (context.layout.registerView as ReturnType<typeof vi.fn>).mock.calls
      .map((call: unknown[]) => call[0] as { id?: string; when?: string })
      .find((view) => view.id === "core.queryengine.jdbc.schemaGraph");
    expect(schemaGraphView?.when).toBe(`activeFile?.mimeType == '${JDBC_SCHEMA_GRAPH_MIME_TYPE}'`);

    const items = getJdbcTreeContextMenuRegistry().getItemsForNode({
      id: "database-1",
      connectionId: "conn-1",
      dialectId: "jdbc",
      kind: "database",
      nodeType: "container",
      name: "Orders",
      attributes: {},
      isExpanded: false,
      isLoaded: true,
      isLoading: false,
      loadError: undefined,
      childIds: []
    } satisfies JdbcTreeNode);
    expect(items.find((item) => item.id === "core.queryengine.jdbc.showSchemaDiagram"))
      .toMatchObject({
        label: "Schema Diagram",
        section: "diagram"
      });
    expect(items.find((item) => item.id === "core.queryengine.jdbc.showSchemaDiagram.toSide"))
      .toBeUndefined();
  });

  it("registers JDBC navigation without a panel-level refresh action", () => {
    const context = createContext();

    coreQueryEngineJdbcPlugin.activate(context);

    const navigationView = (context.layout.registerView as ReturnType<typeof vi.fn>).mock.calls
      .map((call: unknown[]) => call[0] as { id?: string; panelActions?: unknown[] })
      .find((view) => view.id === "core.queryengine.jdbc.navigation");
    expect(navigationView?.panelActions).toBeUndefined();
    expect(context.commands.registerCommand).not.toHaveBeenCalledWith(
      expect.objectContaining({ id: "core.queryengine.jdbc.navigation.refresh" })
    );
  });

  it("creates durable JDBC schema graph documents", async () => {
    const context = createContext();
    mocks.invokeMock
      .mockResolvedValueOnce([])
      .mockReturnValueOnce(new Promise(() => {}));
    const createdFile: FileEntity = {
      fileId: "schema-graph-file",
      version: 0,
      uri: "untitled:ER%20Diagram%20-%20Orders.qjdbcgraph",
      mimeType: JDBC_SCHEMA_GRAPH_MIME_TYPE,
      dirtyVsBackend: false,
      dirtyVsDisk: false,
      diskState: "inSync",
      openedAt: new Date().toISOString(),
      metadata: {}
    };
    (context.fileMediator.createUntitledFile as ReturnType<typeof vi.fn>).mockResolvedValue(createdFile);

    coreQueryEngineJdbcPlugin.activate(context);

    const node = {
      id: "database-1",
      connectionId: "conn-1",
      dialectId: "jdbc",
      kind: "database",
      nodeType: "container",
      name: "Orders",
      attributes: {},
      isExpanded: false,
      isLoaded: true,
      isLoading: false,
      loadError: undefined,
      childIds: []
    } satisfies JdbcTreeNode;
    const action = getJdbcTreeContextMenuRegistry()
      .getItemsForNode(node)
      .find((item) => item.id === "core.queryengine.jdbc.showSchemaDiagram");

    await action?.onSelect();

    expect(mocks.invokeMock).toHaveBeenNthCalledWith(1, {
      engineId: "jdbc",
      action: "jdbc.schema.snapshot",
      payload: { connectionId: "conn-1", scope: "deep" }
    }, { silent: true });
    expect(context.fileMediator.createUntitledFile).toHaveBeenCalled();
    expect(mocks.invokeMock).toHaveBeenNthCalledWith(2, {
      engineId: "jdbc",
      action: "jdbc.schema.refresh",
      payload: {
        connectionId: "conn-1",
        scope: "deep",
        target: { database: "Orders" },
        mode: "force",
        waitForCompletion: true
      }
    }, { silent: true });

    expect(context.fileMediator.createUntitledFile).toHaveBeenCalledWith({
      mimeType: JDBC_SCHEMA_GRAPH_MIME_TYPE,
      extension: JDBC_SCHEMA_GRAPH_EXTENSION,
      title: "ER Diagram - Orders"
    });
    const update = (context.files.updateFile as ReturnType<typeof vi.fn>).mock.calls.at(-1)?.[1] as
      | { dirtyVsDisk?: boolean; metadata?: Record<string, unknown> }
      | undefined;
    expect(update?.dirtyVsDisk).toBe(true);
    expect(update?.metadata?.schemaSource).toBe("jdbc");
    expect(update?.metadata?.workspaceTransient).toBeUndefined();
    expect(context.files.markDirty).toHaveBeenCalledWith("schema-graph-file");
    expect(getGraphDocumentRepository().getModelForFile("schema-graph-file")?.getContent()).toContain("er-Orders");
  });

  it("resolves JDBC flow connection through core.flow local mapping", async () => {
    mocks.getConfiguredJdbcConnectionsMock.mockReturnValue([
      { connectionId: "conn-a", title: "Orders", dialectId: "sqlserver", enabled: true, url: "jdbc:a" }
    ]);
    mocks.getCoreSettingsServiceMock.mockReturnValue({
      getValue: vi.fn((settingId: string) => settingId === "core.flow.environments"
        ? {
            activeEnvironment: "dev",
            environments: ["dev"],
            mappings: [{
              environment: "dev",
              owner: "core.queryengine.jdbc",
              kind: "jdbc.connection",
              ref: "orders-db",
              value: "conn-a"
            }]
          }
        : undefined),
      refreshSchemaFromRegistry: vi.fn(),
      syncRegistryModules: vi.fn(async () => {}),
      setValue: vi.fn(async () => ({ ok: true })),
      subscribe: vi.fn(() => ({ dispose: vi.fn() }))
    });

    coreQueryEngineJdbcPlugin.activate(createContext());

    const contribution = getFlowNodeTypeContribution("jdbc.query");
    const result = await contribution?.execute({
      fileId: "file-1",
      action: "select * from orders",
      ctx: {},
      node: {
        index: 0,
        action: "select * from orders",
        range: { metadataStartLine: 1, metadataEndLine: 6, actionStartLine: 7, actionEndLine: 7 },
        metadata: {
          id: "load-orders",
          type: "jdbc.query",
          additional: {
            jdbc: {
              connection: "orders-db",
              database: "reporting"
            }
          }
        }
      }
    });

    expect(result).toEqual({ ok: true, output: { rowsAffected: 1, rows: [{ ok: true }], preview: "select 1" } });
    expect(mocks.executeQueryForFlowMock).toHaveBeenCalledWith({
      engineId: "jdbc",
      fileId: "file-1",
      text: "select * from orders",
      engineState: {
        connectionId: "conn-a",
        database: "reporting"
      }
    });
    expect(contribution?.getCodeLens?.({
      node: {
        index: 0,
        action: "select * from orders",
        range: { metadataStartLine: 1, metadataEndLine: 6, actionStartLine: 7, actionEndLine: 7 },
        metadata: {
          id: "load-orders",
          type: "jdbc.query",
          additional: {
            jdbc: {
              connection: "orders-db",
              database: "reporting"
            }
          }
        }
      }
    })).toEqual([{ title: "🔗 Uses local mapping => Orders", commandId: "core.flow.configureNodeAtCursor", arguments: ["load-orders"] }]);
  });

  it("returns configuration error when JDBC flow connection is not mapped locally", async () => {
    mocks.getConfiguredJdbcConnectionsMock.mockReturnValue([
      { connectionId: "conn-a", title: "Orders", dialectId: "sqlserver", enabled: true, url: "jdbc:a" }
    ]);

    coreQueryEngineJdbcPlugin.activate(createContext());

    const contribution = getFlowNodeTypeContribution("jdbc.query");
    const node = {
      index: 0,
      action: "select * from orders",
      range: { metadataStartLine: 1, metadataEndLine: 5, actionStartLine: 6, actionEndLine: 6 },
      metadata: {
        id: "load-orders",
        type: "jdbc.query",
        additional: {
          jdbc: {
            connection: "orders-db"
          }
        }
      }
    };

    expect(contribution?.validateConfiguration?.({ node })).toEqual([{
      field: "jdbc.connection",
      message: "Database flow mapping 'connection' value 'orders-db' is not mapped locally."
    }]);
    expect(await contribution?.execute({
      fileId: "file-1",
      action: "select * from orders",
      ctx: {},
      node
    })).toEqual({
      ok: false,
      code: "FLOW_MAPPING_MISSING",
      message: "Database flow mapping 'connection' value 'orders-db' is not mapped locally.",
      details: {
        owner: "core.queryengine.jdbc",
        kind: "jdbc.connection",
        ref: "orders-db",
        field: "connection"
      }
    });
    expect(contribution?.getCodeLens?.({ node })).toEqual([{
      title: "🔴 Missing mapping: orders-db",
      commandId: "core.flow.configureNodeAtCursor",
      arguments: ["load-orders"]
    }]);
    expect(mocks.executeQueryForFlowMock).not.toHaveBeenCalled();
  });

  it("wires JDBC engineState with connectionId and database into execute context", () => {
    const context = createContext();
    const file = context.files.getFile("file-1");
    if (file) {
      file.engineBinding = { engineId: "jdbc", connectionId: "conn-a" };
      file.persistentViewState = {
        "jdbc.navigation.selectedDatabase": { connectionId: "conn-a", database: "reporting" }
      };
    }

    coreQueryEngineJdbcPlugin.activate(context);

    expect(mocks.registerExecutionContextProviderMock.mock.calls[0]?.[0]).toBe("jdbc");
    const provider = mocks.registerExecutionContextProviderMock.mock.calls[0]?.[1] as
      | ((params: { engineId: string; text: string; fileId?: string }) => unknown)
      | undefined;
    expect(provider).toBeTypeOf("function");

    const patch = provider?.({ engineId: "jdbc", text: "select 1", fileId: "file-1" });
    expect(patch).toEqual({
      engineState: { connectionId: "conn-a", database: "reporting" }
    });

  });

  it("includes sessionId from runtime metadata in JDBC engineState", () => {
    const context = createContext();
    const file = context.files.getFile("file-1");
    if (file) {
      file.engineBinding = { engineId: "jdbc", connectionId: "conn-a" };
      file.metadata = {
        "core.queryengine.jdbc.sessionId": "s-99"
      };
    }

    coreQueryEngineJdbcPlugin.activate(context);

    // Populate sessionConnectionUuidMap by simulating a completed query event
    const listener = mocks.onQueryEventMock.mock.calls[0]?.[1] as
      | ((
          event: { method: string; params?: { engineState?: unknown } },
          executeContext?: { engineId?: string; fileId?: string }
        ) => void)
      | undefined;
    listener?.(
      { method: "queryengine.completed", params: { engineState: { sessionId: "s-99" } } },
      { engineId: "jdbc", fileId: "file-1" }
    );

    const provider = mocks.registerExecutionContextProviderMock.mock.calls[0]?.[1] as
      | ((params: { engineId: string; text: string; fileId?: string }) => unknown)
      | undefined;

    const patch = provider?.({ engineId: "jdbc", text: "select 1", fileId: "file-1" });
    expect(patch).toEqual({
      engineState: { connectionId: "conn-a", sessionId: "s-99" }
    });
  });

  it("does not include sessionId when it belongs to another connection", () => {
    const context = createContext();
    const file = context.files.getFile("file-1");
    if (file) {
      file.engineBinding = { engineId: "jdbc", connectionId: "conn-b" };
      file.metadata = {
        "core.queryengine.jdbc.sessionId": "s-99",
        "core.queryengine.jdbc.sessionConnectionId": "conn-a"
      };
    }

    coreQueryEngineJdbcPlugin.activate(context);

    const provider = mocks.registerExecutionContextProviderMock.mock.calls[0]?.[1] as
      | ((params: { engineId: string; text: string; fileId?: string }) => unknown)
      | undefined;

    const patch = provider?.({ engineId: "jdbc", text: "select 1", fileId: "file-1" });
    expect(patch).toEqual({
      engineState: { connectionId: "conn-b" }
    });
  });

  it("wires JDBC engineState with only connectionId when no database selected", () => {
    const context = createContext();
    const file = context.files.getFile("file-1");
    if (file) {
      file.engineBinding = { engineId: "jdbc", connectionId: "conn-b" };
    }

    coreQueryEngineJdbcPlugin.activate(context);

    const provider = mocks.registerExecutionContextProviderMock.mock.calls[0]?.[1] as
      | ((params: { engineId: string; text: string; fileId?: string }) => unknown)
      | undefined;
    expect(provider).toBeTypeOf("function");

    const patch = provider?.({ engineId: "jdbc", text: "select 1", fileId: "file-1" });
    expect(patch).toEqual({
      engineState: { connectionId: "conn-b" }
    });
  });

  it("does not include database when persisted selection belongs to another connection", () => {
    const context = createContext();
    const file = context.files.getFile("file-1");
    if (file) {
      file.engineBinding = { engineId: "jdbc", connectionId: "conn-b" };
      file.persistentViewState = {
        "jdbc.navigation.selectedDatabase": { connectionId: "conn-a", database: "reporting" }
      };
    }

    coreQueryEngineJdbcPlugin.activate(context);

    const provider = mocks.registerExecutionContextProviderMock.mock.calls[0]?.[1] as
      | ((params: { engineId: string; text: string; fileId?: string }) => unknown)
      | undefined;
    expect(provider).toBeTypeOf("function");

    const patch = provider?.({ engineId: "jdbc", text: "select 1", fileId: "file-1" });
    expect(patch).toEqual({
      engineState: { connectionId: "conn-b" }
    });
  });

  it("does not wire disabled JDBC connection into execute context", () => {
    const context = createContext();
    mocks.getConfiguredJdbcConnectionsMock.mockReturnValue([
      { connectionId: "conn-a", title: "DB Alpha", dialectId: "jdbc", enabled: true, url: "jdbc:a" },
      { connectionId: "conn-disabled", title: "Disabled", dialectId: "jdbc", enabled: false, url: "jdbc:disabled" }
    ]);
    const file = context.files.getFile("file-1");
    if (file) {
      file.engineBinding = { engineId: "jdbc", connectionId: "conn-disabled" };
      file.persistentViewState = {
        "jdbc.navigation.selectedDatabase": { connectionId: "conn-disabled", database: "old-db" }
      };
    }

    coreQueryEngineJdbcPlugin.activate(context);

    const provider = mocks.registerExecutionContextProviderMock.mock.calls[0]?.[1] as
      | ((params: { engineId: string; text: string; fileId?: string }) => unknown)
      | undefined;
    expect(provider).toBeTypeOf("function");

    expect(provider?.({ engineId: "jdbc", text: "select 1", fileId: "file-1" })).toBeUndefined();
  });

  it("clears disabled restored JDBC binding and database during metadata sync", () => {
    const context = createContext();
    mocks.getConfiguredJdbcConnectionsMock.mockReturnValue([
      { connectionId: "conn-disabled", title: "Disabled", dialectId: "jdbc", enabled: false, url: "jdbc:disabled" }
    ]);
    const file = context.files.getFile("file-1");
    if (file) {
      file.engineBinding = { engineId: "jdbc", connectionId: "conn-disabled" };
      file.persistentViewState = {
        "jdbc.navigation.selectedDatabase": { connectionId: "conn-disabled", database: "old-db" }
      };
      file.metadata = {
        "core.queryengine.jdbc.connectionTitle": "Disabled",
        "core.queryengine.jdbc.database": "old-db"
      };
    }

    coreQueryEngineJdbcPlugin.activate(context);

    const fileSubscriber = (context.files.subscribe as ReturnType<typeof vi.fn>).mock.calls[0]?.[0] as
      | ((files: FileEntity[]) => void)
      | undefined;
    expect(fileSubscriber).toBeTypeOf("function");
    fileSubscriber?.(context.files.listFiles());

    expect(context.files.setEditorState).toHaveBeenCalledWith(
      "file-1",
      "jdbc.navigation.selectedDatabase",
      undefined
    );
    expect(context.files.getFile("file-1")?.engineBinding).toEqual({ engineId: "jdbc" });
    expect(context.files.getFile("file-1")?.metadata?.["core.queryengine.jdbc.connectionTitle"]).toBeUndefined();
    expect(context.files.getFile("file-1")?.metadata?.["core.queryengine.jdbc.database"]).toBeUndefined();
  });

  it("applies completed engineState database back into editor state", () => {
    const context = createContext();
    const file = context.files.getFile("file-1");
    if (file) {
      file.engineBinding = { engineId: "jdbc", connectionId: "conn-a" };
      file.persistentViewState = {
        "jdbc.navigation.selectedDatabase": { connectionId: "conn-a", database: "olddb" }
      };
    }

    coreQueryEngineJdbcPlugin.activate(context);

    const listener = mocks.onQueryEventMock.mock.calls[0]?.[1] as
      | ((
          event: { method: string; params?: { engineState?: unknown } },
          executeContext?: { engineId?: string; fileId?: string }
        ) => void)
      | undefined;
    expect(listener).toBeTypeOf("function");

    listener?.(
      {
        method: "queryengine.completed",
        params: {
          engineState: { database: "newdb" }
        }
      },
      { engineId: "jdbc", fileId: "file-1" }
    );

    expect(context.files.setEditorState).toHaveBeenCalledWith(
      "file-1",
      "jdbc.navigation.selectedDatabase",
      { connectionId: "conn-a", database: "newdb" }
    );

    listener?.(
      { method: "queryengine.completed", params: {} },
      { engineId: "jdbc", fileId: "file-1" }
    );
    listener?.(
      { method: "queryengine.failed", params: { engineState: { database: "ignored" } } },
      { engineId: "jdbc", fileId: "file-1" }
    );

    expect(context.files.setEditorState).toHaveBeenCalledTimes(1);
  });

  it("ignores completed jdbc engineState for non-sql files", () => {
    const context = createContext();
    const file = context.files.getFile("file-1");
    if (file) {
      file.mimeType = "application/vnd.queryeer.flow+plain";
      file.engineBinding = { engineId: "jdbc", connectionId: "conn-a" };
    }

    coreQueryEngineJdbcPlugin.activate(context);

    const listener = mocks.onQueryEventMock.mock.calls[0]?.[1] as
      | ((
          event: { method: string; params?: { engineState?: unknown } },
          executeContext?: { engineId?: string; fileId?: string }
        ) => void)
      | undefined;
    expect(listener).toBeTypeOf("function");

    listener?.(
      {
        method: "queryengine.completed",
        params: {
          engineState: {
            database: "newdb",
            sessionId: "session-1"
          }
        }
      },
      { engineId: "jdbc", fileId: "file-1" }
    );

    expect(context.files.setEditorState).not.toHaveBeenCalled();
    expect(context.files.updateFile).not.toHaveBeenCalled();
  });

  it("applies completed engineState sessionId into runtime metadata", () => {
    const context = createContext();
    mocks.getConfiguredJdbcConnectionsMock.mockReturnValue([
      { connectionId: "conn-a", title: "My Connection", enabled: true }
    ]);
    const file = context.files.getFile("file-1");
    if (file) {
      file.engineBinding = { engineId: "jdbc", connectionId: "conn-a" };
    }

    coreQueryEngineJdbcPlugin.activate(context);

    const listener = mocks.onQueryEventMock.mock.calls[0]?.[1] as
      | ((
          event: { method: string; params?: { engineState?: unknown } },
          executeContext?: { engineId?: string; fileId?: string }
        ) => void)
      | undefined;

    listener?.(
      {
        method: "queryengine.completed",
        params: {
          engineState: { sessionId: "session-1" }
        }
      },
      { engineId: "jdbc", fileId: "file-1" }
    );

    const updated = context.files.getFile("file-1");
    expect(updated?.metadata?.["core.queryengine.jdbc.sessionId"]).toBe("session-1");
    expect(updated?.metadata?.["core.queryengine.jdbc.sessionConnection"]).toBe("My Connection");
  });

  it("registers a quick command provider with $ prefix", () => {
    const context = createContext();
    coreQueryEngineJdbcPlugin.activate(context);

    const registerProviderMock = context.quickcommand.registerProvider as ReturnType<typeof vi.fn>;
    const provider = registerProviderMock.mock.calls[0]?.[0];
    expect(provider).toBeDefined();
    expect(provider.prefix).toBe("$");
    expect(provider.label).toBe("Select Database");
    expect(provider.order).toBe(15);
    expect(provider.when).toBe("activeFile.mimeType == 'application/sql'");
    expect(typeof provider.getItems).toBe("function");
  });

  it("registers F2 keybinding to open the database quick command", () => {
    const context = createContext();
    coreQueryEngineJdbcPlugin.activate(context);

    const registerCommandMock = context.commands.registerCommand as ReturnType<typeof vi.fn>;
    const commandCall = registerCommandMock.mock.calls.find(
      (call: unknown[]) => (call[0] as { id?: string } | undefined)?.id === "core.quickcommand.open.jdbc.databases"
    );
    expect(commandCall).toBeDefined();
    expect(commandCall![0].title).toBe("Select Database");
    expect(commandCall![0].category).toBe("Quick Command");
    expect(typeof commandCall![0].handler).toBe("function");

    const registerKeybindingMock = context.keybindings.registerKeybinding as ReturnType<typeof vi.fn>;
    const keybindingCall = registerKeybindingMock.mock.calls.find(
      (call: unknown[]) => (call[0] as { id?: string } | undefined)?.id === "core.quickcommand.open.jdbc.databases"
    );
    expect(keybindingCall).toBeDefined();
    expect(keybindingCall![0].commandId).toBe("core.quickcommand.open.jdbc.databases");
    expect(keybindingCall![0].key).toBe("F2");
    expect(keybindingCall![0].scope).toBe("global");
  });

  it("command handler passes when-expression to quick command service", () => {
    const context = createContext();
    coreQueryEngineJdbcPlugin.activate(context);

    const registerCommandMock = context.commands.registerCommand as ReturnType<typeof vi.fn>;
    const commandCall = registerCommandMock.mock.calls.find(
      (call: unknown[]) => (call[0] as { id?: string } | undefined)?.id === "core.quickcommand.open.jdbc.databases"
    );
    const handler = commandCall![0].handler as () => void;
    handler();

    expect(mocks.openQuickCommandMock).toHaveBeenCalledWith("$", { when: "activeFile.mimeType == 'application/sql'" });
  });

  it("registers generic query plan commands and toolbar actions", () => {
    const context = createContext();
    coreQueryEngineJdbcPlugin.activate(context);

    const registerCommandMock = context.commands.registerCommand as ReturnType<typeof vi.fn>;
    expect(registerCommandMock).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "core.queryengine.jdbc.showEstimatedPlan",
        enablement: expect.stringContaining("backendHealthy &&")
      })
    );
    expect(registerCommandMock).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "core.queryengine.jdbc.toggleActualPlan",
        enablement: expect.stringContaining("hasActiveQueryPlanDialect")
      })
    );

    const registerToolbarActionMock = context.layout.registerToolbarAction as ReturnType<typeof vi.fn>;
    expect(registerToolbarActionMock).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "core.queryengine.jdbc.toolbar.showEstimatedPlan",
        commandId: "core.queryengine.jdbc.showEstimatedPlan",
        when: expect.stringContaining("hasActiveQueryPlanDialect")
      })
    );
    expect(registerToolbarActionMock).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "core.queryengine.jdbc.toolbar.includeActualPlan",
        commandId: "core.queryengine.jdbc.toggleActualPlan",
        when: expect.stringContaining("hasActiveQueryPlanDialect")
      })
    );
  });

  it("does not register dialect-specific plan commands from the generic JDBC plugin", () => {
    const context = createContext();
    coreQueryEngineJdbcPlugin.activate(context);

    const registerCommandMock = context.commands.registerCommand as ReturnType<typeof vi.fn>;
    const sqlServerCommandCall = registerCommandMock.mock.calls.find(
      (call: unknown[]) => (call[0] as { id?: string } | undefined)?.id === "core.queryengine.jdbc.sqlserver.toggleActualPlan"
    );
    const postgresCommandCall = registerCommandMock.mock.calls.find(
      (call: unknown[]) => (call[0] as { id?: string } | undefined)?.id === "core.queryengine.jdbc.postgres.toggleActualPlan"
    );
    expect(sqlServerCommandCall).toBeUndefined();
    expect(postgresCommandCall).toBeUndefined();
  });

  it("estimated plan command requests query plan output", async () => {
    const context = createContext();
    coreQueryEngineJdbcPlugin.activate(context);

    const registerCommandMock = context.commands.registerCommand as ReturnType<typeof vi.fn>;
    const commandCall = registerCommandMock.mock.calls.find(
      (call: unknown[]) => (call[0] as { id?: string } | undefined)?.id === "core.queryengine.jdbc.showEstimatedPlan"
    );
    const handler = commandCall![0].handler as () => Promise<void>;

    await handler();

    expect(mocks.requestExecuteMock).toHaveBeenCalledWith({
      outputIdOverride: "core.graph.queryPlanOutput",
      optionsOverride: {
        intent: "plan.estimated",
        requestedArtifacts: [{ capability: "plan", kind: "graph" }]
      }
    });
  });

  it("actual plan command toggles active file view state", async () => {
    const context = createContext();
    (context.fileMediator.getActiveFileId as ReturnType<typeof vi.fn>).mockReturnValue("file-1");
    mocks.readViewStateMock.mockReturnValue({ includeActualPlan: false });
    coreQueryEngineJdbcPlugin.activate(context);

    const registerCommandMock = context.commands.registerCommand as ReturnType<typeof vi.fn>;
    const commandCall = registerCommandMock.mock.calls.find(
      (call: unknown[]) => (call[0] as { id?: string } | undefined)?.id === "core.queryengine.jdbc.toggleActualPlan"
    );
    const handler = commandCall![0].handler as () => Promise<void>;

    await handler();

    expect(mocks.setIncludeActualPlanMock).toHaveBeenCalledWith("file-1", "file-1", true);
  });

  it("actual plan command prefers focused command context over stale mediator active file", async () => {
    const context = createContext();
    const file1 = context.files.getFile("file-1")!;
    const file2: FileEntity = { ...file1, fileId: "file-2", uri: "file:///file-2.sql" };
    (context.files.getFile as ReturnType<typeof vi.fn>).mockImplementation((fileId: string) => {
      if (fileId === "file-2") {
        return file2;
      }
      if (fileId === "file-1") {
        return file1;
      }
      return undefined;
    });
    (context.fileMediator.getActiveFileId as ReturnType<typeof vi.fn>).mockReturnValue("file-1");
    const chain = createContextChain();
    chain.register({
      id: "focused-editor",
      priority: ContextPriority.EDITOR_INSTANCE,
      context: {
        editorFocus: true,
        activeFileId: "file-2",
        activeEditorGroupId: "group-2"
      }
    });
    setCommandContextChain(chain);
    mocks.readViewStateMock.mockReturnValue({ includeActualPlan: false });
    coreQueryEngineJdbcPlugin.activate(context);

    const registerCommandMock = context.commands.registerCommand as ReturnType<typeof vi.fn>;
    const commandCall = registerCommandMock.mock.calls.find(
      (call: unknown[]) => (call[0] as { id?: string } | undefined)?.id === "core.queryengine.jdbc.toggleActualPlan"
    );
    const handler = commandCall![0].handler as () => Promise<void>;

    await handler();

    expect(mocks.setIncludeActualPlanMock).toHaveBeenCalledWith("file-2", "core.queryengine:group-2", true);
  });

  it("Actual Plan asks for the actual plan for any dialect that supports query plans, external ones included", () => {
    const context = createContext();
    const file = context.files.getFile("file-1")!;
    coreQueryEngineJdbcPlugin.activate(context);
    type Provider = (params: {
      engineId: string;
      text: string;
      fileId?: string;
      targetOutputSessionId?: string;
      options?: Record<string, unknown>;
    }) => { options?: Record<string, unknown> } | undefined;
    const providers = mocks.registerExecutionContextProviderMock.mock.calls
      .filter((call: unknown[]) => call[0] === "jdbc")
      .map((call: unknown[]) => call[1] as Provider);
    // Every "jdbc" provider's options, merged: only the Actual Plan provider sets them for this file
    const run = (options?: Record<string, unknown>) => {
      const patches = providers
        .map((provider) => provider({ engineId: "jdbc", text: "select 1", fileId: "file-1", targetOutputSessionId: "session-1", options })?.options)
        .filter((patch) => patch !== undefined);
      return patches.length === 0 ? undefined : Object.assign({}, ...patches);
    };

    file.metadata = { "core.queryengine.jdbc.dialectId": "external-plan-dialect" };
    mocks.readViewStateMock.mockReturnValue({ includeActualPlan: true });
    expect(run()).toBeUndefined();

    registerJdbcQueryPlanDialectSupport("external-plan-dialect");
    try {
      expect(run({ dialectOptions: { a: 1 } })).toEqual({
        dialectOptions: { a: 1 },
        intent: "plan.actual",
        requestedArtifacts: [{ capability: "plan", kind: "graph" }]
      });
      expect(mocks.readViewStateMock).toHaveBeenLastCalledWith("file-1", "session-1");

      // Another intent (Estimated Plan) wins, and the toggle off changes nothing
      expect(run({ intent: "plan.estimated" })).toBeUndefined();
      mocks.readViewStateMock.mockReturnValue({ includeActualPlan: false });
      expect(run()).toBeUndefined();
    } finally {
      unregisterJdbcQueryPlanDialectSupport("external-plan-dialect");
    }
  });

  it("applies connection color to tab header style for JDBC files", () => {
    const context = createContext();
    mocks.getConfiguredJdbcConnectionsMock.mockReturnValue([
      { connectionId: "conn-a", dialectId: "postgres", url: "jdbc:postgresql://localhost/db", enabled: true, color: "#ff0000" }
    ]);

    coreQueryEngineJdbcPlugin.activate(context);

    const calls = (context.layout.registerTabHeaderStyle as ReturnType<typeof vi.fn>).mock
      .calls as Array<[{ id: string; render: (ctx: { file: FileEntity; isActive: boolean; hasCapability: (cap: string) => boolean }) => unknown }]>;
    const tabHeaderStyle = calls.find((call) => call[0].id === "core.queryengine.jdbc.tabHeaderStyle.connectionColor");
    expect(tabHeaderStyle).toBeDefined();

    const file = context.files.getFile("file-1")!;
    file.engineBinding = { engineId: "jdbc", connectionId: "conn-a" };

    const result = tabHeaderStyle![0].render({
      file,
      isActive: false,
      hasCapability: () => true
    });
    expect(result).toEqual({
      className: "tab-accent",
      style: { "--tab-accent-color": "#ff0000" }
    });
  });

  it("returns no tab style when JDBC file has no connection color", () => {
    const context = createContext();
    mocks.getConfiguredJdbcConnectionsMock.mockReturnValue([
      { connectionId: "conn-a", dialectId: "postgres", url: "jdbc:postgresql://localhost/db", enabled: true }
    ]);

    coreQueryEngineJdbcPlugin.activate(context);

    const calls = (context.layout.registerTabHeaderStyle as ReturnType<typeof vi.fn>).mock
      .calls as Array<[{ id: string; render: (ctx: { file: FileEntity; isActive: boolean; hasCapability: (cap: string) => boolean }) => unknown }]>;
    const tabHeaderStyle = calls.find((call) => call[0].id === "core.queryengine.jdbc.tabHeaderStyle.connectionColor");
    expect(tabHeaderStyle).toBeDefined();

    const file = context.files.getFile("file-1")!;
    file.engineBinding = { engineId: "jdbc", connectionId: "conn-a" };

    const result = tabHeaderStyle![0].render({
      file,
      isActive: false,
      hasCapability: () => true
    });
    expect(result).toBeNull();
  });

  it("returns no tab style for non-JDBC files", () => {
    const context = createContext();
    mocks.getConfiguredJdbcConnectionsMock.mockReturnValue([
      { connectionId: "conn-a", dialectId: "postgres", url: "jdbc:postgresql://localhost/db", enabled: true, color: "#ff0000" }
    ]);

    coreQueryEngineJdbcPlugin.activate(context);

    const calls = (context.layout.registerTabHeaderStyle as ReturnType<typeof vi.fn>).mock
      .calls as Array<[{ id: string; render: (ctx: { file: FileEntity; isActive: boolean; hasCapability: (cap: string) => boolean }) => unknown }]>;
    const tabHeaderStyle = calls.find((call) => call[0].id === "core.queryengine.jdbc.tabHeaderStyle.connectionColor");
    expect(tabHeaderStyle).toBeDefined();

    const file = context.files.getFile("file-1")!;
    file.engineBinding = { engineId: "payloadbuilder", connectionId: "conn-a" };

    const result = tabHeaderStyle![0].render({
      file,
      isActive: false,
      hasCapability: () => true
    });
    expect(result).toBeNull();
  });

  it("refreshes supportsQueryPlan metadata when dialect support is registered later", () => {
    const context = createContext();
    const dynamicDialectId = "dynamic-plan-dialect";

    const file = context.files.getFile("file-1");
    if (file) {
      file.engineBinding = { engineId: "jdbc", connectionId: "conn-a" };
    }
    mocks.getConfiguredJdbcConnectionsMock.mockReturnValue([
      { connectionId: "conn-a", dialectId: dynamicDialectId, url: "jdbc:any://localhost/db", enabled: true }
    ]);

    coreQueryEngineJdbcPlugin.activate(context);

    const fileSubscriber = (context.files.subscribe as ReturnType<typeof vi.fn>).mock.calls[0]?.[0] as
      | ((files: FileEntity[]) => void)
      | undefined;
    expect(fileSubscriber).toBeTypeOf("function");
    fileSubscriber?.(context.files.listFiles());

    expect(context.files.getFile("file-1")?.metadata?.["core.queryengine.jdbc.supportsQueryPlan"]).toBe(false);

    registerJdbcQueryPlanDialectSupport(dynamicDialectId);

    expect(context.files.getFile("file-1")?.metadata?.["core.queryengine.jdbc.supportsQueryPlan"]).toBe(true);
  });
});
