import type { Disposable } from "@queryeer/api/editor/EditorApi";
import type { PluginContext } from "@queryeer/api/plugin/Plugin";
import { getCommandContext } from "../core.commands/command-context-accessor";
import { queryFileRef, type QueryHistoryApi } from "../core.queryengine.history/api";
import { findPreviousPlanRun, latestPlanRun } from "./plan-runs";
import { openPlanCompare } from "./open-compare";

export const COMPARE_WITH_PREVIOUS_PLAN_COMMAND_ID = "core.queryengine.plancompare.compareWithPreviousPlan";
export const COMPARE_QUERY_PLANS_COMMAND_ID = "core.queryengine.plancompare.comparePlans";

/** Like the plan actions: a query file whose engine shows plans. */
const QUERY_PLAN_WHEN = "hasActiveQueryExecutableFile && hasActiveQueryPlanDialect";

type CommandsContext = Pick<PluginContext, "commands" | "layout" | "fileMediator" | "files" | "notifications">;

/**
 * Compare with Previous Plan (the query editor's toolbar and the palette): the file's latest plan against its run before,
 * the same intent first. Compare Query Plans: the history, with only the runs that have plans, to pick two. Compare
 * Plans in the history's toolbar: the two selected runs.
 */
export function registerPlanCompareCommands(context: CommandsContext, history: QueryHistoryApi): Disposable {
  const disposables: Disposable[] = [];

  disposables.push(context.commands.registerCommand({
    id: COMPARE_WITH_PREVIOUS_PLAN_COMMAND_ID,
    title: "Compare with Previous Plan",
    category: "Query",
    enablement: QUERY_PLAN_WHEN,
    handler: async () => {
      // The focused editor's file, before the mediator's, which can be stale while focus moves between editor groups
      const commandFileId = getCommandContext().activeFileId;
      const fileId = typeof commandFileId === "string" && commandFileId.length > 0 ? commandFileId : context.fileMediator.getActiveFileId();
      if (!fileId) {
        return;
      }
      const entries = await history.list();
      const file = context.files.getFile(fileId);
      const current = latestPlanRun(entries, file ? queryFileRef(file) : { fileId });
      const previous = current ? findPreviousPlanRun(entries, current) : undefined;
      if (!current || !previous) {
        context.notifications.notify({
          title: "No plans to compare",
          message: current
            ? "The query history has no earlier plan of this file. Change the query, show its plan again, then compare."
            : "Show the query's Estimated Plan, or run it with Actual Plan, then compare.",
          severity: "info"
        });
        return;
      }
      await openPlanCompare(context, previous, current);
    }
  }));

  disposables.push(context.layout.registerToolbarAction({
    id: "core.queryengine.plancompare.toolbar.compareWithPreviousPlan",
    title: "Compare Plans",
    // After Estimated Plan (45) and Actual Plan (46)
    order: 47,
    commandId: COMPARE_WITH_PREVIOUS_PLAN_COMMAND_ID,
    when: QUERY_PLAN_WHEN
  }));

  disposables.push(context.commands.registerCommand({
    id: COMPARE_QUERY_PLANS_COMMAND_ID,
    title: "Compare Query Plans…",
    category: "Query",
    handler: () => history.open({ withPlanOnly: true })
  }));

  disposables.push(history.registerToolbarAction({
    id: "core.queryengine.plancompare.history.comparePlans",
    label: "Compare Plans",
    isEnabled: (selected) => selected.length === 2 && selected.every((entry) => entry.plansKept),
    title: (selected) => (selected.length === 2 && selected.every((entry) => entry.plansKept)
      ? "Compare the plans of the two selected runs"
      : "Select two runs with plans to compare them"),
    run: async (selected) => {
      const [first, second] = selected;
      if (first && second) {
        // A is the older
        const [older, newer] = first.startedAt <= second.startedAt ? [first, second] : [second, first];
        await openPlanCompare(context, older, newer);
      }
    }
  }));

  return {
    dispose: () => {
      for (const disposable of disposables.splice(0)) {
        disposable.dispose();
      }
    }
  };
}
