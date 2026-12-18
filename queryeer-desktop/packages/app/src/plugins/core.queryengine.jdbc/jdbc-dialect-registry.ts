import type { Disposable } from "@queryeer/api/editor/EditorApi";
import type {
  JdbcDialectContribution,
  JdbcDialectConnectionFormProps,
  JdbcDialectRegistry
} from "@queryeer/api/queryengine/JdbcDialectExtension.js";

export type { JdbcDialectContribution, JdbcDialectConnectionFormProps };

const dialects = new Map<string, JdbcDialectContribution>();
const listeners = new Set<() => void>();

/** Registers a dialect's frontend additions; disposing removes them again, unless a later registration replaced them. */
export function registerJdbcDialect(contribution: JdbcDialectContribution): Disposable {
  dialects.set(contribution.dialectId, contribution);
  notify();
  return {
    dispose: () => {
      if (dialects.get(contribution.dialectId) !== contribution) {
        return;
      }
      dialects.delete(contribution.dialectId);
      notify();
    }
  };
}

export function getJdbcDialect(dialectId: string): JdbcDialectContribution | undefined {
  return dialects.get(dialectId);
}

/** Whether a registered dialect's backend makes query plans (`supportsQueryPlan`). */
export function jdbcDialectSupportsQueryPlan(dialectId: unknown): boolean {
  return typeof dialectId === "string" && dialects.get(dialectId.trim())?.supportsQueryPlan === true;
}

/** How to compare the dialect's query plans (`queryPlanCompare`). */
export function jdbcDialectQueryPlanCompare(dialectId: string | undefined): JdbcDialectContribution["queryPlanCompare"] {
  return dialectId ? dialects.get(dialectId.trim())?.queryPlanCompare : undefined;
}

/** Called when a dialect is registered or removed, so open editors pick up a late plugin. */
export function subscribeJdbcDialects(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** The `context.jdbcDialects` every plugin gets. */
export function createJdbcDialectRegistry(): JdbcDialectRegistry {
  return { registerDialect: registerJdbcDialect };
}

function notify(): void {
  for (const listener of listeners) {
    listener();
  }
}
