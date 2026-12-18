import { useEffect, useState, useSyncExternalStore } from "react";
import type { QueryHistoryListEntry } from "@queryeer/api/shell/QueryHistory.js";
import { DEFAULT_QUERY_HISTORY_FILTER, type QueryHistoryFilter } from "./model";
import { getQueryHistoryService } from "./service";
import type { QueryFileRef } from "./api";

/** What the history editor and its filter sidebar share: one store, so both follow each other. */
type ViewState = {
  filter: QueryHistoryFilter;
  /** The query file active before the history, for "This file". */
  scopeFile: QueryFileRef | null;
  scopeFileName: string | null;
  /** The SQL preview's share of the editor's height below the toolbar, in percent. */
  previewPercent: number;
};

export const DEFAULT_PREVIEW_PERCENT = 35;
export const MIN_PREVIEW_PERCENT = 10;
export const MAX_PREVIEW_PERCENT = 80;

const INITIAL_STATE: ViewState = { filter: DEFAULT_QUERY_HISTORY_FILTER, scopeFile: null, scopeFileName: null, previewPercent: DEFAULT_PREVIEW_PERCENT };
let state: ViewState = INITIAL_STATE;
const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of [...listeners]) {
    listener();
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getQueryHistoryViewState(): ViewState {
  return state;
}

export function useQueryHistoryViewState(): ViewState {
  return useSyncExternalStore(subscribe, () => state);
}

export function updateQueryHistoryFilter(update: Partial<QueryHistoryFilter>): void {
  state = { ...state, filter: { ...state.filter, ...update } };
  emit();
}

export function setQueryHistoryScopeFile(file: QueryFileRef | null, fileName: string | null): void {
  if (state.scopeFile?.fileId === file?.fileId && state.scopeFile?.fileUri === file?.fileUri && state.scopeFileName === fileName) {
    return;
  }
  state = { ...state, scopeFile: file, scopeFileName: fileName };
  emit();
}

/** Sizes the SQL preview, kept between the history's tabs while Queryeer runs. */
export function setQueryHistoryPreviewPercent(percent: number): void {
  const next = Math.round(Math.min(MAX_PREVIEW_PERCENT, Math.max(MIN_PREVIEW_PERCENT, percent)));
  if (next !== state.previewPercent) {
    state = { ...state, previewPercent: next };
    emit();
  }
}

export function resetQueryHistoryViewStateForTests(): void {
  state = INITIAL_STATE;
  emit();
}

/** The history, newest first, loaded again whenever it changes. */
export function useQueryHistoryEntries(): { entries: QueryHistoryListEntry[]; loaded: boolean; error: string | null } {
  const [result, setResult] = useState<{ entries: QueryHistoryListEntry[]; loaded: boolean; error: string | null }>({
    entries: [],
    loaded: false,
    error: null
  });
  useEffect(() => {
    const service = getQueryHistoryService();
    let active = true;
    let generation = 0;
    const load = () => {
      const current = ++generation;
      service.list().then(
        (entries) => {
          if (active && current === generation) {
            setResult({ entries, loaded: true, error: null });
          }
        },
        (error: unknown) => {
          if (active && current === generation) {
            setResult((previous) => ({ ...previous, loaded: true, error: error instanceof Error ? error.message : String(error) }));
          }
        }
      );
    };
    load();
    const unsubscribe = service.subscribe(load);
    return () => {
      active = false;
      unsubscribe();
    };
  }, []);
  return result;
}
