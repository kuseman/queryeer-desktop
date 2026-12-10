import type { Disposable } from "../editor/EditorApi.js";
import type { FileEntity } from "../files/FileEntity.js";

export type QuickCommandItemTitlePart = {
  text: string;
  color?: string;
};

export type QuickCommandItem = {
  id: string;
  title: string;
  titleParts?: QuickCommandItemTitlePart[];
  description?: string;
  icon?: string;
  action: () => void | Promise<void>;
};

export type QuickCommandContext = {
  activeFile?: FileEntity;
  openFiles: FileEntity[];
};

export type QuickCommandProvider = {
  /** Single char trigger (e.g. '>', '#', '$'). Omit to contribute to the global list only. */
  prefix?: string;
  label: string;
  order?: number;
  /** When expression evaluated against the effective context chain. Provider is skipped when false. */
  when?: string;
  getItems: (
    query: string,
    ctx: QuickCommandContext
  ) => QuickCommandItem[] | Promise<QuickCommandItem[]>;
};

export type QuickCommandRegistry = {
  registerProvider: (provider: QuickCommandProvider) => Disposable;
  /**
   * Opens the quick command panel with `query` typed in, e.g. a provider's `prefix` to show only its items. With
   * `when`, only when that when-expression is true for the current context (e.g. the active file's MIME type); nothing
   * happens otherwise. Since 0.27.
   */
  open: (query?: string, options?: { when?: string }) => void;
};
