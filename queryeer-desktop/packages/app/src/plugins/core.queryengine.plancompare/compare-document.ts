import type { FileEntity } from "@queryeer/api/files/FileEntity";
import type { QueryHistoryListEntry } from "@queryeer/api/shell/QueryHistory.js";

export const PLAN_COMPARE_MIME_TYPE = "application/x-queryeer-plan-compare";
export const PLAN_COMPARE_EDITOR_ID = "core.queryengine.plancompare";
/** The key of the compare tab's reference in its `persistentViewState`. */
export const PLAN_COMPARE_STATE_KEY = "core.queryengine.plancompare";

/** What a compare tab compares: two history runs, by reference, and the statement of each. */
export type PlanCompareDocument = {
  entryA: string;
  entryB: string;
  /** The statement of each side; none chosen yet opens on the first statement whose plans differ. */
  statementA?: number;
  statementB?: number;
  /** The tab's title, kept so a restored tab shows it before the history is read. */
  title?: string;
};

/** One tab per pair: opening the same pair again shows its tab. */
export function planCompareUri(entryA: string, entryB: string): string {
  return `plancompare://compare/${encodeURIComponent(entryA)}/${encodeURIComponent(entryB)}`;
}

export function planCompareDocumentOf(file: Pick<FileEntity, "persistentViewState"> | undefined): PlanCompareDocument | undefined {
  const value = file?.persistentViewState?.[PLAN_COMPARE_STATE_KEY] as Partial<PlanCompareDocument> | undefined;
  if (!value || typeof value.entryA !== "string" || typeof value.entryB !== "string") {
    return undefined;
  }
  return {
    entryA: value.entryA,
    entryB: value.entryB,
    ...(typeof value.statementA === "number" ? { statementA: value.statementA } : {}),
    ...(typeof value.statementB === "number" ? { statementB: value.statementB } : {}),
    ...(typeof value.title === "string" ? { title: value.title } : {})
  };
}

function time(entry: QueryHistoryListEntry): string {
  const date = new Date(entry.startedAt);
  return Number.isNaN(date.getTime()) ? entry.startedAt : date.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

/** E.g. `Compare orders.sql 10:01:22 ↔ 10:05:40`, or with both file names when they differ. */
export function planCompareTitle(a: QueryHistoryListEntry, b: QueryHistoryListEntry): string {
  return a.fileName === b.fileName
    ? `Compare ${a.fileName} ${time(a)} ↔ ${time(b)}`
    : `Compare ${a.fileName} ${time(a)} ↔ ${b.fileName} ${time(b)}`;
}
