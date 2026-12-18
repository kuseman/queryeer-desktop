import type { PluginContext } from "@queryeer/api/plugin/Plugin";
import type { QueryHistoryListEntry } from "@queryeer/api/shell/QueryHistory.js";
import { getRegisteredQueryExecutableEngines } from "../core.queryengine/engine-registration";
import type { QueryHistoryActions } from "./QueryHistoryEditor";
import type { QueryHistoryService } from "./service";
import { HISTORY_PLAN_EDITOR_ID, HISTORY_PLAN_MIME_TYPE, HISTORY_PLAN_STATE_KEY, historyPlanTitle, historyPlanUri, type HistoryPlanDocument } from "./plan/plan-document";

type ActionsContext = Pick<PluginContext, "fileMediator" | "files">;

/** The run's file while it is open: by its id, or after a restart by its path. */
function openFileOf(context: ActionsContext, entry: QueryHistoryListEntry) {
  return context.files.getFile(entry.fileId)
    ?? (entry.fileUri ? context.files.listFiles().find((file) => file.uri === entry.fileUri) : undefined);
}

export function createQueryHistoryActions(context: ActionsContext, service: QueryHistoryService): QueryHistoryActions {
  return {
    goToFile: async (entry) => {
      const open = openFileOf(context, entry);
      if (open) {
        context.fileMediator.setActiveFileId(open.fileId);
        return;
      }
      if (!entry.fileUri) {
        throw new Error(`${entry.fileName} was never saved and is closed. Open in New Tab opens the run's SQL.`);
      }
      await context.fileMediator.openFile(entry.fileUri);
    },
    canGoToFile: (entry) => entry.fileUri !== undefined || openFileOf(context, entry) !== undefined,
    openInNewTab: async (entry) => {
      // While the run's file is open, the new tab gets its engine, connection and catalogs
      const source = openFileOf(context, entry);
      if (source) {
        await context.fileMediator.createUntitledFile({ cloneFromFileId: source.fileId, initialContent: entry.text });
        return;
      }
      const mimeType = getRegisteredQueryExecutableEngines().find((engine) => engine.engineId === entry.engineId)?.mimeTypes[0];
      if (!mimeType) {
        throw new Error(`The query engine ${entry.engineId} of this run isn't installed.`);
      }
      const file = await context.fileMediator.createUntitledFile({ mimeType, initialContent: entry.text });
      await context.fileMediator.bindEngine(file.fileId, entry.engineId, entry.connectionId);
    },
    copySql: async (entry) => {
      await navigator.clipboard.writeText(entry.text);
    },
    showPlan: async (entry) => {
      if (!entry.plansKept) {
        throw new Error("The plan of this run is no longer kept.");
      }
      // One tab for the run, its statements to pick from like the query output's plan view; the same run shows its tab
      const document: HistoryPlanDocument = { entryId: entry.id, title: historyPlanTitle(entry) };
      await context.fileMediator.openFile(historyPlanUri(entry.id), {
        mimeType: HISTORY_PLAN_MIME_TYPE,
        editorId: HISTORY_PLAN_EDITOR_ID,
        persistentViewState: { [HISTORY_PLAN_STATE_KEY]: document }
      });
    },
    remove: async (entries: QueryHistoryListEntry[]) => {
      await service.remove(entries.map((entry) => entry.id));
    }
  };
}
