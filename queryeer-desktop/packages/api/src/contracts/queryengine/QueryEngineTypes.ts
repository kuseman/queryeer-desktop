import type { Column } from "./OutputExtension.js";
import type { QueryExecuteOptions, QueryResultCell } from "../backend/Types.js";

export type CollectedResultSet = {
  schema: { columns: Column[] };
  rows: QueryResultCell[][];
};

export type CollectedResults = {
  resultSets: CollectedResultSet[];
};

export type ExecuteRequestOptions = {
  textOverride?: string;
  outputIdOverride?: string;
  formatOverride?: string;
  optionsOverride?: QueryExecuteOptions;
  fileIdOverride?: string;
  /** Run on this engine and state instead of the file's binding; the file only shows the output. */
  engineOverride?: { engineId: string; engineState: unknown };
  targetOutputSessionId?: string;
  targetEditorGroupId?: string;
  /** Execute the whole document even when the editor has a selection. */
  useSelection?: boolean;
  /** Marks a renderer-owned recurring execution. Never sent to the backend. */
  scheduled?: boolean;
};

export type QueryScheduleState = {
  intervalSeconds: number;
  paused: boolean;
  pauseReason?: string;
  nextRunAtMs?: number;
  consecutiveInfrastructureFailures: number;
};

export type ScheduleRequestOptions = {
  intervalSeconds: number;
  fileIdOverride?: string;
  targetOutputSessionId?: string;
  targetEditorGroupId?: string;
};

export type CancelRequestOptions = {
  fileIdOverride?: string;
  targetOutputSessionId?: string;
  targetEditorGroupId?: string;
};

/**
 * File metadata key for the database (or catalog) a query engine runs the file against, as a string. An engine sets it
 * on its files when the user picks one; Queryeer passes it as `database` to the engine's `sql.complete`, `sql.hover` and
 * `sql.symbolAtPosition` actions, for whichever engine the file is bound to. So the value belongs to the bound engine:
 * an engine clears it when it releases a file, as it clears its own metadata. Since 0.28.0.
 */
export const FILE_DATABASE_METADATA_KEY = "core.queryengine.database";

/** The database a file's engine runs it against ({@link FILE_DATABASE_METADATA_KEY}), or undefined. Since 0.28.0. */
export function fileDatabase(file: { metadata?: Record<string, unknown> }): string | undefined {
  const value = file.metadata?.[FILE_DATABASE_METADATA_KEY];
  return typeof value === "string" && value.length > 0 ? value : undefined;
}
