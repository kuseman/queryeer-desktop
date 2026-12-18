import type { Disposable } from "../editor/EditorApi.js";
import type { FileMediator } from "../files/FileMediator.js";
import type { FilesRegistry } from "../files/FilesRegistry.js";
import type { FileStateRegistry } from "../files/FileStateRegistry.js";
import type { FileWatcherService } from "../files/FileWatcher.js";
import type { LayoutRegistry } from "../extensions/LayoutExtension.js";
import type { MenuRegistry } from "../extensions/MenuExtension.js";
import type { KeybindingRegistry } from "../commands/KeybindingExtension.js";
import type { DialogExtension } from "../extensions/DialogExtension.js";
import type { TooltipRegistry } from "../extensions/TooltipExtension.js";
import type { SettingsRegistry } from "../settings/SettingsExtension.js";
import type { QuickCommandRegistry } from "../extensions/QuickCommandExtension.js";
import type { OutlineRegistry } from "../extensions/OutlineExtension.js";
import type { ComponentType } from "react";
import type { EditorRegistry, FrameworkEditorProps } from "../editor/EditorCapability.js";
import type { ContextMenuRegistry, ContextMenuSurfaceProps } from "../extensions/ContextMenuExtension.js";
import type { ComboboxProps } from "../components/Combobox.js";
import type { ButtonComponent, SelectComponent, TextFieldComponent } from "../components/Controls.js";
import type { PayloadbuilderCatalogRegistry } from "../queryengine/PayloadbuilderCatalogExtension.js";
import type { TableOutputContextMenuRegistry } from "../queryengine/TableOutputContextMenuExtension.js";
import type { JdbcTreeContextMenuRegistry } from "../queryengine/JdbcTreeContextMenuExtension.js";
import type { GraphHandleProps, GraphNodeTypeRegistry } from "../graph/GraphNodeTypeExtension.js";
import type { GraphDocumentService } from "../graph/GraphDocumentService.js";
import type { AboutExtension } from "../extensions/AboutExtension.js";
import type { NotificationService } from "../extensions/NotificationExtension.js";
import type { AssistantRegistry } from "../assistant/Assistant.js";
import type { PluginManifest } from "./PluginManifest.js";
import type { PluginBackend } from "./PluginBackend.js";
import type { PluginMetadataCache } from "./MetadataCache.js";
import type { PluginServices } from "./PluginServices.js";
import type { TimeSeriesChartProps, TimeSeriesRegistry } from "./TimeSeries.js";
import type { JdbcDriverRegistry } from "../queryengine/JdbcDriverExtension.js";
import type { JdbcDialectRegistry } from "../queryengine/JdbcDialectExtension.js";
import type { NativeQueryEngineRegistry } from "../queryengine/NativeQueryEngineExtension.js";
import type { EditorLanguageRegistry } from "../editor/EditorLanguageExtension.js";
import type {
  InlineCodeEditorProps,
  WhenExpressionEditorProps,
  WhenExpressionRegistry
} from "../commands/WhenExpressionTypes.js";
import type { PluginLog } from "./PluginLog.js";
import type { ExpressionFunctionRegistry } from "../expressions/ExpressionRuntime.js";
import type { SymbolActionRegistry } from "../queryengine/SymbolActionTemplateContribution.js";
import type { TableActionRegistry } from "../settings/TableActionTemplateContribution.js";
import type { JdbcTreeActionRegistry } from "../settings/TreeActionTemplateContribution.js";
import type {
  CollectionSettingsListEditorProps,
  PasswordFieldInputProps,
  UseCollectionSettingsPersistence
} from "../settings/SettingsExtension.js";

export type Plugin = {
  manifest: PluginManifest;
  activate: (context: PluginContext) => void | Promise<void>;
  deactivate?: () => void | Promise<void>;
};

export type DialogRegistry = DialogExtension;

/** The activating plugin's identity; for an external plugin, from its `plugin.json`. */
export type PluginIdentity = {
  readonly id: string;
  readonly name: string;
  readonly version: string;
  readonly description?: string;
};

export type PluginContext = {
  /** This plugin's identity, e.g. for a settings `moduleId` or `activeFile.metadata.<id>` keys, so it isn't hard-coded. */
  plugin: PluginIdentity;
  /**
   * Whether the plugin with this id is a dependency of this plugin (required or optional) and activated before it. Use
   * it to add to an optional dependency only when it is there. Since 0.21.
   */
  isDependencyActive(pluginId: string): boolean;
  /**
   * Services between plugins: offer one to the plugins that depend on this one, or use one a dependency offers, such as
   * the JDBC engine's (`JDBC_SERVICE` in `@queryeer/jdbc-api`). Since 0.27.
   */
  services: PluginServices;
  /** This plugin's backend actions (`context.actions()` on the backend), for UI that isn't a query engine. Since 0.23. */
  backend: PluginBackend;
  /** Changes of this plugin's metadata cache, which its backend registers (`context.metadataCache()`). Since 0.26. */
  metadataCache: PluginMetadataCache;
  /** Live dashboards this plugin opens in tabs of their own (`plugin/TimeSeries`). Since 0.26. */
  timeseries: TimeSeriesRegistry;
  /** Messages in the Console panel, with this plugin's id as their source. Since 0.27. */
  log: PluginLog;
  commands: CommandRegistry;
  filesystems: FileSystemRegistry;
  files: FilesRegistry;
  fileState: FileStateRegistry;
  fileMediator: FileMediator;
  fileWatcher: FileWatcherService;
  layout: LayoutRegistry;
  menu: MenuRegistry;
  keybindings: KeybindingRegistry;
  dialog: DialogRegistry;
  tooltip: TooltipRegistry;
  settings: SettingsRegistry;
  quickcommand: QuickCommandRegistry;
  outline: OutlineRegistry;
  editors: EditorRegistry;
  contextMenu: ContextMenuRegistry;
  tableOutputContextMenu: TableOutputContextMenuRegistry;
  /** @deprecated Since 0.27: `context.services.require(JDBC_SERVICE).treeContextMenu` (`@queryeer/jdbc-api`). */
  jdbcTreeContextMenu: JdbcTreeContextMenuRegistry;
  /**
   * JDBC drivers Queryeer downloads and manages for this plugin, after the user approves them. Stays in core: drivers
   * are process-wide, and approvals belong to the plugin that registers the driver.
   */
  jdbcDrivers: JdbcDriverRegistry;
  /**
   * Frontend additions for JDBC dialects: a custom connection form, its subtitle and validation, query plan support.
   * @deprecated Since 0.27: `context.services.require(JDBC_SERVICE).dialects` (`@queryeer/jdbc-api`).
   */
  jdbcDialects: JdbcDialectRegistry;
  /**
   * Templates for the user's JDBC tree actions (Settings → Tree Actions).
   * @deprecated Since 0.27: `context.services.require(JDBC_SERVICE).treeActions` (`@queryeer/jdbc-api`).
   */
  jdbcTreeActions: JdbcTreeActionRegistry;
  /** Templates for the user's symbol actions (Settings → Symbol Actions). */
  symbolActions: SymbolActionRegistry;
  /** Templates for the user's table actions (Settings → Table Actions), on rows of the result grid. Since 0.27. */
  tableActions: TableActionRegistry;
  /** Autocompletion variables and ready-made expressions for when-expressions in settings. */
  whenExpressions: WhenExpressionRegistry;
  /** Functions for expressions in templates and when-expressions (`fn.<namespace>.<name>`). Since 0.24. */
  expressions: ExpressionFunctionRegistry;
  graphNodeTypes: GraphNodeTypeRegistry;
  /** Replaces the graph of a file in the graph editor. Since 0.27. */
  graphs: GraphDocumentService;
  about: AboutExtension;
  notifications: NotificationService;
  assistant: AssistantRegistry;
  queryEngines: NativeQueryEngineRegistry;
  /** @deprecated Since 0.27: `context.services.get(PAYLOADBUILDER_SERVICE)?.catalogs` (`@queryeer/payloadbuilder-api`). */
  payloadbuilderCatalog: PayloadbuilderCatalogRegistry;
  editorLanguages: EditorLanguageRegistry;
  components: {
    FrameworkEditor: ComponentType<FrameworkEditorProps>;
    PasswordFieldInput: ComponentType<PasswordFieldInputProps>;
    CollectionSettingsListEditor: ComponentType<CollectionSettingsListEditorProps>;
    useCollectionSettingsPersistence: UseCollectionSettingsPersistence;
    /** The dashboards' line chart, for a chart in a plugin's own view. Since 0.26. */
    TimeSeriesChart: ComponentType<TimeSeriesChartProps>;
    /** The when-expression editor of Queryeer's settings, with autocompletion and the ready-made expressions. Since 0.27. */
    WhenExpressionEditor: ComponentType<WhenExpressionEditorProps>;
    /** A small code editor for a settings field, e.g. a query template, with syntax highlighting. Since 0.27. */
    InlineCodeEditor: ComponentType<InlineCodeEditorProps>;
    /** Queryeer's context menu, for a right-click in a plugin's own view. Since 0.27. */
    ContextMenu: ComponentType<ContextMenuSurfaceProps>;
    /** A connection point on a graph node type's component (`graphNodeTypes.registerNodeType`). Since 0.27. */
    GraphHandle: ComponentType<GraphHandleProps>;
    /** A text field with suggestions, e.g. for an index or a topic; its list isn't cut off by a panel around it. Since 0.27. */
    Combobox: ComponentType<ComboboxProps>;
    /** Queryeer's button: use it, not a `<button>` of your own, so every view's buttons look the same. Since 0.28. */
    Button: ButtonComponent;
    /** Queryeer's dropdown, a native `<select>` with the host's look. Since 0.28. */
    Select: SelectComponent;
    /** Queryeer's single-line text field. Since 0.28. */
    TextField: TextFieldComponent;
  };
};

export type CommandExecutionResult = {
  commandId: string;
  executed: boolean;
  reason?: string;
};

export type CommandRegistry = {
  registerCommand: (command: {
    id: string;
    title: string;
    category?: string;
    enablement?: string;
    handler: () => void | Promise<void>;
  }) => Disposable;
  executeCommand: (commandId: string) => Promise<CommandExecutionResult>;
  canExecuteCommand: (commandId: string) => boolean;
  /**
   * The command context: the values when-expressions and command enablement see now, e.g. `activeFileId` (the
   * focused editor's file, which can be ahead of `fileMediator.getActiveFileId()` while focus moves between editor
   * groups), `editorFocus`, or `node` while a tree node is selected. Since 0.27.
   */
  getContext: () => Readonly<Record<string, unknown>>;
  /** Called when the command context changes. Since 0.27. */
  onContextChanged: (listener: () => void) => Disposable;
  /**
   * A scope of values this plugin adds to the command context, for a selection in one of its views, e.g. the
   * selected node of a tree: `scope.update({ node: { kind, name } })`, then `scope.activate()` when it's selected.
   * It adds keys: one Queryeer sets (`activeFileId`, `editorFocus`, …) keeps Queryeer's value. Scopes of all plugins
   * share one level, where the last activated one counts (a lone scope counts without being activated); disposing
   * removes its values. `id` must be unique; prefix it with the plugin id. Since 0.27.
   */
  createContextScope: (id: string) => CommandContextScope;
};

/** See {@link CommandRegistry.createContextScope}. Since 0.27. */
export type CommandContextScope = {
  /** Replaces the scope's values; it doesn't activate the scope. */
  update: (values: Record<string, unknown>) => void;
  /** Makes this the scope that counts at its level, e.g. when its view's selection changes. */
  activate: () => void;
  /** Removes the scope and its values. */
  dispose: () => void;
};

export type FileSystemRegistry = {
  registerFileSystem: (filesystem: {
    id: string;
    title: string;
    schemes: string[];
  }) => Disposable;
};
