import type { Disposable } from "../editor/EditorApi.js";
import type { TableAction } from "./TableActionSettings.js";

export type TableActionTemplateContribution = {
  id: string;
  title: string;
  description?: string;
  action: Omit<TableAction, "id">;
  order?: number;
};

/** `context.tableActions`: templates for the user's table actions (Settings → Table Actions). Since 0.27. */
export type TableActionRegistry = {
  /** A later template with the same id replaces an earlier one. Disposing removes it, unless it was replaced. */
  registerTemplate: (template: TableActionTemplateContribution) => Disposable;
};
