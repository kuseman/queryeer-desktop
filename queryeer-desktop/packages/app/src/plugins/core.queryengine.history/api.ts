import type { Disposable } from "@queryeer/api/editor/EditorApi";
import { serviceKey } from "@queryeer/api/plugin/PluginServices";
import type { PlanGraphArtifact } from "../core.queryengine/query-plan/artifact-store";
import type { QueryHistoryListEntry } from "@queryeer/api/shell/QueryHistory.js";

/**
 * What the query history offers other plugins, e.g. Compare Query Plans: its runs and their plans, and a place in its
 * toolbar. The only part of the history another plugin imports; get it with `context.services.require`.
 */
export type QueryHistoryApi = {
  /** The runs, newest first. */
  list(): Promise<QueryHistoryListEntry[]>;
  /** A run with its plans; undefined when the run is no longer in the history. */
  getRun(entryId: string): Promise<QueryHistoryRun | undefined>;
  /** Called whenever the history changed; returns a function that stops. */
  subscribe(listener: () => void): () => void;
  /** Opens the history tab, e.g. with only the runs that have plans. */
  open(options?: { withPlanOnly?: boolean }): Promise<void>;
  /** A button in the history's toolbar, acting on the selected runs. */
  registerToolbarAction(action: QueryHistoryToolbarAction): Disposable;
};

/** A run of the history and its plan graphs, a statement each; none when its plans are no longer kept. */
export type QueryHistoryRun = {
  entry: QueryHistoryListEntry;
  plans: PlanGraphArtifact[];
};

export type QueryHistoryToolbarAction = {
  id: string;
  label: string;
  /** Among the other contributed actions, lowest first; they come after the history's own. */
  order?: number;
  /** Whether it applies to the selected runs, in the table's order; disabled when not. */
  isEnabled: (selected: readonly QueryHistoryListEntry[]) => boolean;
  /** The button's tooltip for the selected runs. */
  title?: (selected: readonly QueryHistoryListEntry[]) => string | undefined;
  run: (selected: readonly QueryHistoryListEntry[]) => Promise<void>;
};

export const QUERY_HISTORY_SERVICE = serviceKey<QueryHistoryApi>("core.queryengine.history");

/** A query file as the history knows it: its tab's id, and its path when saved, which outlives the tab. */
export type QueryFileRef = { fileId: string; fileUri?: string };

/** The ref of an open file: its path only when saved, as the history records it. */
export function queryFileRef(file: { fileId: string; uri: string }): QueryFileRef {
  return file.uri.startsWith("file:") ? { fileId: file.fileId, fileUri: file.uri } : { fileId: file.fileId };
}

/** Whether the run was of the file: the same tab, or the same saved file in an earlier tab or session. */
export function isRunOfFile(entry: QueryFileRef, file: QueryFileRef): boolean {
  return entry.fileId === file.fileId || (file.fileUri !== undefined && entry.fileUri === file.fileUri);
}

/** The run's connection as the history shows it: its name, else its id. */
export function connectionLabel(entry: QueryHistoryListEntry): string {
  return entry.connectionName ?? entry.connectionId ?? "";
}

/** Today's runs by their time, older ones with their date too. */
export function formatStartedAt(startedAt: string, nowMs: number): string {
  const date = new Date(startedAt);
  if (Number.isNaN(date.getTime())) {
    return startedAt;
  }
  const time = date.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", second: "2-digit" });
  return new Date(nowMs).toDateString() === date.toDateString() ? time : `${date.toLocaleDateString()} ${time}`;
}

const INTENTS: Record<QueryHistoryListEntry["intent"], string> = {
  query: "Run",
  "plan.estimated": "Estimated plan",
  "plan.actual": "Actual plan"
};

/** A run in one line: when, which file, where and what for, e.g. above its plan. */
export function runLabel(entry: QueryHistoryListEntry): string {
  return [
    formatStartedAt(entry.startedAt, Date.now()),
    entry.fileName,
    [connectionLabel(entry), entry.database].filter(Boolean).join(" / "),
    INTENTS[entry.intent]
  ].filter(Boolean).join(" · ");
}
