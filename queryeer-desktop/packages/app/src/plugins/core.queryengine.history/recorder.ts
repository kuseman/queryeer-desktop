import type { QueryOutputArtifact } from "@queryeer/api/backend/Types.js";
import type { FileEntity } from "@queryeer/api/files/FileEntity";
import type { QueryHistoryAppendParams, QueryHistoryEntry, QueryHistoryIntent } from "@queryeer/api/shell/QueryHistory.js";
import type { ExecuteParams, GlobalQueryEventListener } from "../core.queryengine/QueryEngineService";
import { isPlanGraphArtifact, queryCompletedArtifacts } from "../core.queryengine/query-plan/artifact-store";

export type QueryHistoryRecorderDeps = {
  onQueryEvent: (listener: GlobalQueryEventListener) => () => void;
  getFile: (fileId: string) => FileEntity | undefined;
  isEnabled: () => boolean;
  append: (params: QueryHistoryAppendParams) => Promise<unknown>;
  now?: () => number;
  newId?: () => string;
  logError?: (message: string, error: unknown) => void;
};

type Draft = {
  entry: QueryHistoryEntry;
  startedAtMs: number;
  /** Whether `entry.database` came from a result set, which wins over the engine state's. */
  databaseFromResult: boolean;
};

/** Records the user's editor runs in the query history; returns a function that stops recording. */
export function startQueryHistoryRecorder(deps: QueryHistoryRecorderDeps): () => void {
  const now = deps.now ?? (() => Date.now());
  const newId = deps.newId ?? (() => crypto.randomUUID());
  const logError = deps.logError ?? ((message, error) => console.error(message, error));
  const drafts = new Map<string, Draft>();

  const finish = (queryExecutionId: string, update: Partial<QueryHistoryEntry>, plans: QueryOutputArtifact[]) => {
    const draft = drafts.get(queryExecutionId);
    if (!draft) {
      return;
    }
    drafts.delete(queryExecutionId);
    // A result set index the backend skipped leaves a hole: no result set there
    const resultSets = draft.entry.resultSets?.filter(Boolean);
    const entry: QueryHistoryEntry = {
      ...draft.entry,
      ...(resultSets && resultSets.length > 0 ? { resultSets } : {}),
      durationMs: Math.max(0, now() - draft.startedAtMs),
      ...update,
      planCount: plans.length
    };
    deps.append(plans.length > 0 ? { entry, plans } : { entry }).catch((error: unknown) => {
      logError("[queryhistory] Failed to record a run", error);
    });
  };

  return deps.onQueryEvent((event, context) => {
    const params = (event.params ?? {}) as { queryExecutionId?: unknown };
    const queryExecutionId = typeof params.queryExecutionId === "string" ? params.queryExecutionId : undefined;
    if (!queryExecutionId) {
      return;
    }
    switch (event.method) {
      case "query.started": {
        const draft = context ? createDraft(context, queryExecutionId, deps, newId, now) : undefined;
        if (draft) {
          drafts.set(queryExecutionId, draft);
        }
        return;
      }
      case "queryengine.chunkStart": {
        const draft = drafts.get(queryExecutionId);
        const chunk = event.params as { resultSetIndex?: unknown; schema?: { columns?: unknown[]; metadata?: Record<string, unknown> } };
        const metadata = chunk.schema?.metadata;
        if (draft && typeof chunk.resultSetIndex === "number") {
          const resultSets = (draft.entry.resultSets ??= []);
          resultSets[chunk.resultSetIndex] = { rowCount: 0, columnCount: Array.isArray(chunk.schema?.columns) ? chunk.schema.columns.length : 0 };
        }
        if (draft && metadata) {
          // The first result set's says where the run went, after any `use` in the script
          if (!draft.entry.connectionName && typeof metadata.Connection === "string") {
            draft.entry.connectionName = metadata.Connection;
          }
          if (typeof metadata.Database === "string" && !draft.databaseFromResult) {
            draft.entry.database = metadata.Database;
            draft.databaseFromResult = true;
          }
        }
        return;
      }
      case "queryengine.chunkRows": {
        const chunk = event.params as { resultSetIndex?: unknown; rows?: unknown[] };
        const resultSet = typeof chunk.resultSetIndex === "number" ? drafts.get(queryExecutionId)?.entry.resultSets?.[chunk.resultSetIndex] : undefined;
        if (resultSet && Array.isArray(chunk.rows)) {
          resultSet.rowCount += chunk.rows.length;
        }
        return;
      }
      case "queryengine.completed": {
        const completed = event.params as { metrics?: { durationMs?: unknown; rowCount?: unknown } };
        const update: Partial<QueryHistoryEntry> = { status: "completed" };
        if (typeof completed.metrics?.durationMs === "number") {
          update.durationMs = completed.metrics.durationMs;
        }
        if (typeof completed.metrics?.rowCount === "number") {
          update.rowCount = completed.metrics.rowCount;
        }
        finish(queryExecutionId, update, queryCompletedArtifacts(event.params).filter(isPlanGraphArtifact));
        return;
      }
      case "queryengine.failed": {
        const error = (event.params as { error?: { code?: unknown; message?: unknown } }).error;
        const cancelled = error?.code === "CANCELLED";
        finish(queryExecutionId, {
          status: cancelled ? "cancelled" : "failed",
          ...(!cancelled && typeof error?.message === "string" ? { error: error.message } : {})
        }, []);
        return;
      }
      default:
        return;
    }
  });
}

function createDraft(
  context: ExecuteParams,
  queryExecutionId: string,
  deps: QueryHistoryRecorderDeps,
  newId: () => string,
  now: () => number
): Draft | undefined {
  if (context.standalone || context.scheduled || !deps.isEnabled()) {
    return undefined;
  }
  // executeAndCollect runs under a file id of its own, which matches no file
  const file = deps.getFile(context.fileId);
  if (!file) {
    return undefined;
  }
  const engineId = context.engineId ?? file.engineBinding?.engineId;
  if (!engineId) {
    return undefined;
  }
  const state = isRecord(context.engineState) ? context.engineState : {};
  const connectionId = typeof state.connectionId === "string" ? state.connectionId : file.engineBinding?.connectionId;
  const startedAtMs = now();
  const entry: QueryHistoryEntry = {
    id: newId(),
    queryExecutionId,
    fileId: file.fileId,
    ...(file.uri.startsWith("file:") ? { fileUri: file.uri } : {}),
    fileName: fileDisplayName(file.uri),
    engineId,
    ...(connectionId ? { connectionId } : {}),
    ...(typeof state.database === "string" && state.database.length > 0 ? { database: state.database } : {}),
    text: context.text,
    intent: toIntent(context.options?.intent),
    startedAt: new Date(startedAtMs).toISOString(),
    status: "completed",
    planCount: 0
  };
  return { entry, startedAtMs, databaseFromResult: false };
}

function toIntent(intent: unknown): QueryHistoryIntent {
  return intent === "plan.estimated" || intent === "plan.actual" ? intent : "query";
}

/** A file's name for the history, from its uri. */
export function fileDisplayName(uri: string): string {
  const last = uri.startsWith("untitled:") ? uri.slice("untitled:".length) : uri.split(/[/\\]/).pop() ?? uri;
  try {
    return decodeURIComponent(last);
  } catch {
    return last;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
