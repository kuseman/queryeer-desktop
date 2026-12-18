import type { FileEntity } from "@queryeer/api/files/FileEntity";
import type { QueryHistoryListEntry } from "@queryeer/api/shell/QueryHistory.js";

export const HISTORY_PLAN_MIME_TYPE = "application/x-queryeer-history-plan";
export const HISTORY_PLAN_EDITOR_ID = "core.queryengine.history.plan";
/** The key of the plan tab's reference in its `persistentViewState`. */
export const HISTORY_PLAN_STATE_KEY = "core.queryengine.history.plan";

/** What a plan tab shows: the plans of one run of the query history, by reference. */
export type HistoryPlanDocument = {
  entryId: string;
  /** The tab's title, kept so a restored tab shows it before the history is read. */
  title?: string;
};

/** One tab per run: showing the same run's plans again shows its tab. */
export function historyPlanUri(entryId: string): string {
  return `queryhistory://plan/${encodeURIComponent(entryId)}`;
}

export function historyPlanDocumentOf(file: Pick<FileEntity, "persistentViewState"> | undefined): HistoryPlanDocument | undefined {
  const value = file?.persistentViewState?.[HISTORY_PLAN_STATE_KEY] as Partial<HistoryPlanDocument> | undefined;
  if (!value || typeof value.entryId !== "string") {
    return undefined;
  }
  return { entryId: value.entryId, ...(typeof value.title === "string" ? { title: value.title } : {}) };
}

/** E.g. "Plan orders.sql 10:05:03". */
export function historyPlanTitle(entry: Pick<QueryHistoryListEntry, "fileName" | "startedAt">): string {
  const date = new Date(entry.startedAt);
  const time = Number.isNaN(date.getTime())
    ? entry.startedAt
    : date.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", second: "2-digit" });
  return `Plan ${entry.fileName} ${time}`;
}
