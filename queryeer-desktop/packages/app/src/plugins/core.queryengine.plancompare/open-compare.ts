import type { PluginContext } from "@queryeer/api/plugin/Plugin";
import type { QueryHistoryListEntry } from "@queryeer/api/shell/QueryHistory.js";
import {
  PLAN_COMPARE_EDITOR_ID,
  PLAN_COMPARE_MIME_TYPE,
  PLAN_COMPARE_STATE_KEY,
  planCompareTitle,
  planCompareUri,
  type PlanCompareDocument
} from "./compare-document";

/** Opens the plans of two runs side by side, A the older; the tab of the same pair if it is open. */
export async function openPlanCompare(
  context: Pick<PluginContext, "fileMediator">,
  a: QueryHistoryListEntry,
  b: QueryHistoryListEntry,
  statements: { statementA?: number; statementB?: number } = {}
): Promise<void> {
  const document: PlanCompareDocument = {
    entryA: a.id,
    entryB: b.id,
    ...statements,
    title: planCompareTitle(a, b)
  };
  await context.fileMediator.openFile(planCompareUri(a.id, b.id), {
    mimeType: PLAN_COMPARE_MIME_TYPE,
    editorId: PLAN_COMPARE_EDITOR_ID,
    persistentViewState: { [PLAN_COMPARE_STATE_KEY]: document }
  });
}
