import type { Disposable } from "../editor/EditorApi.js";
import type { ReactNode } from "react";
import type { ContentCategory, FileOpenIntent, MimeCapability } from "../files/FilesRegistry.js";
import type { FileEntity } from "../files/FileEntity.js";

export type LayoutZone =
  | "menuBar"
  | "toolBar"
  | "statusBar"
  | "primarySidebar"
  | "secondarySidebar"
  | "mainArea"
  | "panel";

export type SidebarZone = "primarySidebar" | "secondarySidebar";

export type DockPlacement = "start" | "end" | "before" | "after";

export type LayoutActionIconRenderer = (props: { className?: string }) => ReactNode;

export type LayoutToolbarContext = {
  activeFile?: FileEntity;
  activeEditorGroupId?: string;
  editorGroupCount: number;
  hasMultipleEditorGroups: boolean;
};

export type LayoutToolbarActionContribution = {
  id: string;
  type?: "action";
  title?: string;
  order?: number;
  alignment?: "west" | "east";
  commandId: string;
  icon?: string | LayoutActionIconRenderer;
  when?: string;
  pressed?: (context: LayoutToolbarContext) => boolean;
};

export type LayoutToolbarSeparatorContribution = {
  id: string;
  type: "separator";
  order?: number;
  alignment?: "west" | "east";
  when?: string;
};

export type LayoutToolbarSelectOption = {
  value: string;
  label: string;
};

export type LayoutToolbarSelectContribution = {
  id: string;
  type: "select";
  title?: string;
  order?: number;
  alignment?: "west" | "east";
  when?: string;
  getOptions: (context: LayoutToolbarContext) => LayoutToolbarSelectOption[];
  getValue: (context: LayoutToolbarContext) => string;
  onChange: (value: string, context: LayoutToolbarContext) => void;
  disabled?: boolean | ((context: LayoutToolbarContext) => boolean);
  isVisible?: (context: LayoutToolbarContext) => boolean;
};

export type LayoutToolbarMenuItem = {
  value: string;
  label: string;
  icon?: string | LayoutActionIconRenderer;
};

export type LayoutToolbarMenuContribution = {
  id: string;
  type: "menu";
  title?: string;
  order?: number;
  alignment?: "west" | "east";
  icon?: string | LayoutActionIconRenderer;
  /** Renders a primary command next to the menu trigger as a split button. */
  primaryCommandId?: string;
  when?: string;
  getItems: (context: LayoutToolbarContext) => LayoutToolbarMenuItem[];
  onSelect: (value: string, context: LayoutToolbarContext) => void;
  disabled?: boolean | ((context: LayoutToolbarContext) => boolean);
  isVisible?: (context: LayoutToolbarContext) => boolean;
};

export type LayoutToolbarContribution =
  | LayoutToolbarActionContribution
  | LayoutToolbarSeparatorContribution
  | LayoutToolbarSelectContribution
  | LayoutToolbarMenuContribution;

export type LayoutPanelAction = {
  id: string;
  icon: string;
  title?: string;
  commandId: string;
};

export type LayoutViewContribution = {
  id: string;
  title: string;
  defaultZone: SidebarZone;
  order?: number;
  canMoveZones?: boolean;
  canCollapse?: boolean;
  isOpen?: boolean;
  flex?: number;
  minHeight?: number;
  maxHeight?: number;
  panelActions?: LayoutPanelAction[];
  when?: string;
  render: (context: LayoutToolbarContext) => ReactNode;
};

export type LayoutStatusItemContribution = {
  id: string;
  alignment?: "left" | "right";
  order?: number;
  commandId?: string;
  render: () => ReactNode;
};

export type LayoutEditorInstanceContext = {
  editorInstanceId: string;
  editorGroupId: string;
  editorGroupIndex: number;
  editorGroupCount: number;
  isActiveEditorGroup: boolean;
};

export type LayoutEditorRenderContext = Partial<LayoutEditorInstanceContext> & {
  activeFile?: FileEntity;
};

export type LayoutEditorContribution = {
  id: string;
  title: string;
  order?: number;
  resourceScheme?: string;
  supportedMimeTypes?: string[];
  supportedContentCategories?: ContentCategory[];
  requiredCapabilities?: MimeCapability[];
  openIntents?: FileOpenIntent[];
  priority?: number;
  canSplit?: boolean;
  render: (context?: LayoutEditorRenderContext) => ReactNode;
};

/**
 * The welcome page's sections, in their order: start (new and open), recent (recent files), connect (setting up a
 * connection), plugins (updates and more plugins) and learn (what's new, help). Since 0.26
 */
export type LayoutWelcomeSection = "start" | "recent" | "connect" | "plugins" | "learn";

export const LAYOUT_WELCOME_SECTIONS: readonly LayoutWelcomeSection[] = ["start", "recent", "connect", "plugins", "learn"];

/**
 * Something on the welcome page, shown while no file is open. With `section` (since 0.26) it is an entry in that
 * section, by `order`; render `null` when there is nothing to show, e.g. a Connect entry once a connection exists, and a
 * section with nothing to show is left out. Without it, a card below the sections. Use the `welcome-link` class on a
 * button (icon, label, and an optional `welcome-link-hint`) to look like core's entries.
 */
export type LayoutWelcomeContribution = {
  id: string;
  order?: number;
  section?: LayoutWelcomeSection;
  render: () => ReactNode;
};

export type TabContextMenuAction = {
  id: string;
  label: string;
  order?: number;
  icon?: string;
  enabledWhen?: string;
};

export type TabContextMenuContribution = {
  id: string;
  order?: number;
  actions: TabContextMenuAction[];
};

export type TabHeaderStyleContext = {
  file: FileEntity;
  isActive: boolean;
  hasCapability: (capability: MimeCapability) => boolean;
  editorGroupId?: string;
};

export type TabHeaderStyle = {
  className?: string;
  indicatorClassName?: string;
  style?: React.CSSProperties;
  statusIcon?: LayoutActionIconRenderer;
  statusIconTitle?: string;
  /** Replaces the icon of the tab's MIME type (since 0.26), e.g. for a tab that stands for another type; the last contribution's wins. */
  icon?: LayoutActionIconRenderer;
  /**
   * The tab's accent colour, any CSS colour, e.g. the file's connection colour. Queryeer draws it as a bar on the tab
   * and on the file's row in the explorer; the last contribution's wins. Since 0.28.0. Before, a style set the class
   * `tab-accent` and the inline style `--tab-accent-color`, which still works.
   */
  accentColor?: string;
};

export type TabHeaderStyleContribution = {
  id: string;
  order?: number;
  render: (context: TabHeaderStyleContext) => TabHeaderStyle | null;
};

export type TabTitleContext = {
  file: FileEntity;
  isActive: boolean;
  hasCapability: (capability: MimeCapability) => boolean;
  baseTitle: string;
};

export type TabTitleContribution = {
  id: string;
  order?: number;
  render: (context: TabTitleContext) =>
    | {
        prefix?: string;
        suffix?: string;
        mainOverride?: string;
      }
    | null;
};

export type LayoutPanelTab = {
  id: string;
  title: string;
  icon?: string;
  order?: number;
  render: () => ReactNode;
};

export type LayoutPanelContribution = {
  id: string;
  tabs: LayoutPanelTab[];
  defaultHeight?: number;
  minHeight?: number;
  maxHeight?: number;
};

export type LayoutShellDefaults = {
  visibleZones: LayoutZone[];
  sidebarWidths?: {
    primary?: number;
    secondary?: number;
  };
  statusBarHeight?: number;
};

export type LayoutRegistry = {
  registerToolbarAction: (contribution: LayoutToolbarContribution) => Disposable;
  registerStatusItem: (contribution: LayoutStatusItemContribution) => Disposable;
  registerView: (contribution: LayoutViewContribution) => Disposable;
  registerEditor: (contribution: LayoutEditorContribution) => Disposable;
  registerWelcome: (contribution: LayoutWelcomeContribution) => Disposable;
  registerTabContextMenu: (contribution: TabContextMenuContribution) => Disposable;
  registerTabHeaderStyle: (contribution: TabHeaderStyleContribution) => Disposable;
  /**
   * Every registered tab header style, e.g. to give a list of files the accent colours of their tabs (Queryeer's
   * explorer does). Combine them by `order` as the tabs do: class names add up, and for the style, the icons and the
   * accent colour a later one wins. Since 0.28.0.
   */
  listTabHeaderStyles?: () => TabHeaderStyleContribution[];
  registerTabTitle: (contribution: TabTitleContribution) => Disposable;
  registerPanel: (contribution: LayoutPanelContribution) => Disposable;
  setShellDefaults: (defaults: LayoutShellDefaults) => void;
};
