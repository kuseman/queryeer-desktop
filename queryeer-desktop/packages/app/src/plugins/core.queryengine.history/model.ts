import type { QueryHistoryListEntry } from "@queryeer/api/shell/QueryHistory.js";
import { connectionLabel, formatStartedAt, isRunOfFile, type QueryFileRef } from "./api";

export { connectionLabel, formatStartedAt };

export type QueryHistoryScope = "file" | "all";
export type QueryHistoryStatusFilter = "any" | "completed" | "failed";
export type QueryHistoryDateRange = "any" | "today" | "7d" | "30d";

export type QueryHistoryFilter = {
  /** `file`: only the runs of `fileId`, the query file last active before the history. */
  scope: QueryHistoryScope;
  /** Connection name, or id when the run had no name; empty for any. */
  connection: string;
  status: QueryHistoryStatusFilter;
  withPlanOnly: boolean;
  /** Words that must all be in the SQL, case ignored. */
  search: string;
  dateRange: QueryHistoryDateRange;
};

export const DEFAULT_QUERY_HISTORY_FILTER: QueryHistoryFilter = {
  scope: "all",
  connection: "",
  status: "any",
  withPlanOnly: false,
  search: "",
  dateRange: "any"
};

const DAY_MS = 24 * 60 * 60 * 1000;

/** The entries the filter keeps, in their order. */
export function filterQueryHistory(
  entries: readonly QueryHistoryListEntry[],
  filter: QueryHistoryFilter,
  context: { file: QueryFileRef | null; nowMs: number }
): QueryHistoryListEntry[] {
  const words = filter.search.toLowerCase().split(/\s+/).filter((word) => word.length > 0);
  const since = rangeStart(filter.dateRange, context.nowMs);
  return entries.filter((entry) => {
    if (filter.scope === "file" && !(context.file && isRunOfFile(entry, context.file))) {
      return false;
    }
    if (filter.connection && connectionLabel(entry) !== filter.connection) {
      return false;
    }
    if (filter.status === "completed" && entry.status !== "completed") {
      return false;
    }
    if (filter.status === "failed" && entry.status === "completed") {
      return false;
    }
    if (filter.withPlanOnly && !entry.plansKept) {
      return false;
    }
    if (since !== undefined && Date.parse(entry.startedAt) < since) {
      return false;
    }
    if (words.length > 0) {
      const text = entry.text.toLowerCase();
      return words.every((word) => text.includes(word));
    }
    return true;
  });
}

function rangeStart(range: QueryHistoryDateRange, nowMs: number): number | undefined {
  switch (range) {
    case "today": {
      const start = new Date(nowMs);
      start.setHours(0, 0, 0, 0);
      return start.getTime();
    }
    case "7d":
      return nowMs - 7 * DAY_MS;
    case "30d":
      return nowMs - 30 * DAY_MS;
    default:
      return undefined;
  }
}

/** The distinct connections of the entries, sorted, for the connection filter. */
export function connectionOptions(entries: readonly QueryHistoryListEntry[]): string[] {
  return [...new Set(entries.map(connectionLabel).filter((label) => label.length > 0))].sort((a, b) => a.localeCompare(b));
}

export function formatDuration(durationMs: number | undefined): string {
  if (durationMs === undefined) {
    return "";
  }
  if (durationMs < 1000) {
    return `${Math.round(durationMs)} ms`;
  }
  if (durationMs < 60_000) {
    return `${(durationMs / 1000).toFixed(durationMs < 10_000 ? 2 : 1)} s`;
  }
  const minutes = Math.floor(durationMs / 60_000);
  const seconds = Math.round((durationMs % 60_000) / 1000);
  return `${minutes} min ${seconds} s`;
}

/** The SQL's first line with text, cut for a table cell. */
export function sqlSummary(text: string, maxLength = 120): string {
  const collapsed = text.replace(/\s+/g, " ").trim();
  return collapsed.length > maxLength ? `${collapsed.slice(0, maxLength - 1)}…` : collapsed;
}

/** A run's rows for the history's Rows column: the total, and how many result sets it came in. */
export function rowsSummary(entry: Pick<QueryHistoryListEntry, "rowCount" | "resultSets">): string {
  const sets = entry.resultSets ?? [];
  const total = entry.rowCount ?? (sets.length > 0 ? sets.reduce((sum, set) => sum + set.rowCount, 0) : undefined);
  if (total === undefined) {
    return "";
  }
  return sets.length > 1 ? `${total.toLocaleString()} in ${sets.length} sets` : total.toLocaleString();
}

/** Each result set of a run, e.g. "#1 10 rows × 3 columns". */
export function resultSetLines(entry: Pick<QueryHistoryListEntry, "resultSets">): string[] {
  return (entry.resultSets ?? []).map((set, index) =>
    `#${index + 1} ${set.rowCount.toLocaleString()} ${set.rowCount === 1 ? "row" : "rows"} × ${set.columnCount} ${set.columnCount === 1 ? "column" : "columns"}`);
}
