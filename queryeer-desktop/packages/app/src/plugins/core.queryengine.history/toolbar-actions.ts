import { useSyncExternalStore } from "react";
import type { Disposable } from "@queryeer/api/editor/EditorApi";
import type { QueryHistoryToolbarAction } from "./api";

/** The buttons other plugins add to the history's toolbar, in order. */
let actions: readonly QueryHistoryToolbarAction[] = [];
const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of [...listeners]) {
    listener();
  }
}

export function registerQueryHistoryToolbarAction(action: QueryHistoryToolbarAction): Disposable {
  actions = [...actions.filter((existing) => existing.id !== action.id), action]
    .sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
  emit();
  return {
    dispose: () => {
      if (actions.includes(action)) {
        actions = actions.filter((existing) => existing !== action);
        emit();
      }
    }
  };
}

export function useQueryHistoryToolbarActions(): readonly QueryHistoryToolbarAction[] {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    () => actions
  );
}
