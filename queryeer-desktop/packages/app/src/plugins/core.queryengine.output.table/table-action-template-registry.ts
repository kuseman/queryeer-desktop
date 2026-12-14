import type { Disposable } from "@queryeer/api/editor/EditorApi";
import type {
  TableActionRegistry,
  TableActionTemplateContribution
} from "@queryeer/api/settings/TableActionTemplateContribution.js";

export type { TableActionTemplateContribution };

const templatesById = new Map<string, TableActionTemplateContribution>();
const listeners = new Set<() => void>();

/**
 * Adds a template, replacing one with the same id. Disposing removes it unless a later registration replaced it.
 * Plugins reach this through `context.tableActions.registerTemplate`.
 */
export function registerTableActionTemplate(contribution: TableActionTemplateContribution): Disposable {
  templatesById.set(contribution.id, contribution);
  notify();
  return {
    dispose: () => {
      if (templatesById.get(contribution.id) !== contribution) return;
      templatesById.delete(contribution.id);
      notify();
    }
  };
}

/** The `context.tableActions` every plugin gets. */
export function createTableActionRegistry(): TableActionRegistry {
  return { registerTemplate: registerTableActionTemplate };
}

function notify(): void {
  for (const listener of listeners) {
    listener();
  }
}

export function listTableActionTemplates(): TableActionTemplateContribution[] {
  return [...templatesById.values()].sort((a, b) => {
    const orderDiff = (a.order ?? 0) - (b.order ?? 0);
    if (orderDiff !== 0) {
      return orderDiff;
    }
    return a.title.localeCompare(b.title);
  });
}

export function subscribeTableActionTemplates(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
