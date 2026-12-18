import type { QueryOutputArtifact } from "../backend/Types.js";

/** What a run was for: a plain run, or one that asked for the estimated or actual plan. */
export type QueryHistoryIntent = "query" | "plan.estimated" | "plan.actual";

export type QueryHistoryStatus = "completed" | "failed" | "cancelled";

/** A result set of a run in the query history. */
export type QueryHistoryResultSet = {
  /** The rows received; fewer than the query matched when the output's row limit cut it short. */
  rowCount: number;
  columnCount: number;
};

/** One editor run in the query history. Never holds connection secrets. */
export type QueryHistoryEntry = {
  id: string;
  queryExecutionId: string;
  fileId: string;
  /** Absent for a file that was never saved. */
  fileUri?: string;
  fileName: string;
  engineId: string;
  connectionId?: string;
  connectionName?: string;
  database?: string;
  /** What ran: the selection when a selection ran. Cut at the store's limit, see `textTruncated`. */
  text: string;
  textTruncated?: boolean;
  intent: QueryHistoryIntent;
  /** ISO time. */
  startedAt: string;
  durationMs?: number;
  rowCount?: number;
  /** Each result set the run returned, in order: the rows received and the columns. */
  resultSets?: QueryHistoryResultSet[];
  status: QueryHistoryStatus;
  error?: string;
  /** How many plans the run produced; they are stored apart from the entry. */
  planCount: number;
};

/** An entry as listed: `plansKept` is false once its plans were trimmed (or when it never had any). */
export type QueryHistoryListEntry = QueryHistoryEntry & { plansKept: boolean };

export type QueryHistoryAppendParams = {
  entry: QueryHistoryEntry;
  plans?: QueryOutputArtifact[];
};

/** How much of the history is kept: the user's settings, which the store trims to at each run. */
export type QueryHistoryLimits = {
  /** Runs kept; the oldest go first. */
  maxEntries: number;
  /** Runs whose plans are kept; older runs stay listed without their plans. */
  maxPlans: number;
  /** Runs older than this many days go; 0 keeps them however old. */
  maxAgeDays: number;
  /** The most disk space all plans together take, in megabytes; the oldest plans go first. 0 for no limit. */
  maxPlanMegabytes: number;
};
