import type { Disposable } from "../editor/EditorApi.js";
import type { Position, TextRange } from "../editor/EditorApi.js";

/** Context provided to a ContextMenuProvider when the editor context menu is about to open. */
export type ContextMenuContext = {
  position: Position;
  selection: TextRange | null;
  mimeType: string | null;
  fileId: string | null;
};

/** A single item to display in the editor context menu. */
export type ContextMenuItem = {
  id: string;
  label: string;
  order?: number;
  run(): void;
};

/** Provider of context menu items. Called by the editor when the context menu opens. */
export type ContextMenuProvider = {
  id: string;
  getItems(context: ContextMenuContext): Promise<ContextMenuItem[]>;
};

/** Registry for context menu providers, exposed on PluginContext. */
export type ContextMenuRegistry = {
  registerProvider(provider: ContextMenuProvider): Disposable;
  unregisterProvider(id: string): void;
};

/** An item of `context.components.ContextMenu`. Since 0.27. */
export type ContextMenuSurfaceItem = {
  id: string;
  /** A label `"Parent/Child"` puts the item in the submenu "Parent"; write `\/` for a slash in a label. */
  label: string;
  /** Shown dimmed after the label, e.g. a shortcut. */
  info?: string;
  disabled?: boolean;
  onSelect: () => void | Promise<void>;
};

/**
 * Props of `context.components.ContextMenu`: Queryeer's context menu, for a right-click in a plugin's own view, such
 * as a tree. Render it while the menu is open; it closes on a selection, Escape or a click outside, by calling
 * `onClose`. Since 0.27.
 */
export type ContextMenuSurfaceProps = {
  /** Where it opens, in client coordinates (the mouse event's `clientX` and `clientY`); it stays inside the window. */
  x: number;
  y: number;
  /** Groups of items, with a separator between groups. */
  sections: ContextMenuSurfaceItem[][];
  /** Shows `loadingLabel` instead of the items, e.g. while they load. */
  loading?: boolean;
  loadingLabel?: string;
  className?: string;
  onClose: () => void;
};
