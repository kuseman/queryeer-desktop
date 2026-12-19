import type { Plugin } from "@queryeer/api/plugin/Plugin";
import { getQueryPlanCompareSupport } from "../core.queryengine/query-plan/plan-support";
import { QueryPlanMessage } from "../core.queryengine/query-plan/QueryPlanGraph";
import { QUERY_HISTORY_SERVICE } from "../core.queryengine.history/api";
import { registerPlanCompareCommands } from "./compare-commands";
import { PLAN_COMPARE_EDITOR_ID, PLAN_COMPARE_MIME_TYPE, PLAN_COMPARE_STATE_KEY, planCompareDocumentOf } from "./compare-document";
import { disposePlanCompareSession, findPlanCompareSession, planCompareSessionFor } from "./compare-session";
import { PlanCompareEditor } from "./PlanCompareEditor";
import { PlanCompareSidebar } from "./PlanCompareSidebar";

let stopWatchingCompareTabs: (() => void) | undefined;
let stopCommands: (() => void) | undefined;

/**
 * Compare Query Plans: two runs' plans side by side, from the query history. Uses the history only through its
 * service (`QUERY_HISTORY_SERVICE`); the history knows nothing of it.
 */
export const coreQueryPlanComparePlugin: Plugin = {
  manifest: {
    id: "core.queryengine.plancompare",
    name: "Core Query Engine Plan Compare",
    version: "0.1.0",
    kind: "core",
    dependencies: ["core.queryengine", "core.queryengine.history", "core.commands", "core.files"],
    description: "Compares the query plans of two runs from the query history, side by side"
  },
  activate: (context) => {
    const history = context.services.require(QUERY_HISTORY_SERVICE);

    context.layout.registerEditor({
      id: PLAN_COMPARE_EDITOR_ID,
      title: "Compare Query Plans",
      order: 30,
      supportedMimeTypes: [PLAN_COMPARE_MIME_TYPE],
      render: ({ activeFile } = {}) => {
        const document = planCompareDocumentOf(activeFile);
        if (!activeFile || !document) {
          return <QueryPlanMessage alert>This tab doesn't say which runs it compares.</QueryPlanMessage>;
        }
        const session = planCompareSessionFor(activeFile.fileId, document, {
          service: history,
          compareSupport: getQueryPlanCompareSupport,
          persist: (next) => context.files.setEditorState(activeFile.fileId, PLAN_COMPARE_STATE_KEY, next)
        });
        return <PlanCompareEditor key={activeFile.fileId} session={session} />;
      }
    });

    // The statements, warnings and the selected operators' properties, beside the compare tab
    context.layout.registerView({
      id: "core.queryengine.plancompare.details",
      title: "Compare Query Plans",
      defaultZone: "primarySidebar",
      order: 5,
      canMoveZones: true,
      canCollapse: true,
      when: `activeFile?.mimeType == '${PLAN_COMPARE_MIME_TYPE}'`,
      render: () => (
        <PlanCompareSidebar
          getActiveFileId={() => context.fileMediator.getActiveFileId()}
          onActiveFileChanged={(listener) => {
            const subscription = context.fileMediator.onActiveFileChanged(listener);
            return () => subscription.dispose();
          }}
        />
      )
    });

    context.layout.registerTabTitle({
      id: "core.queryengine.plancompare.tabTitle",
      render: ({ file }) => (file.mimeType === PLAN_COMPARE_MIME_TYPE ? { mainOverride: planCompareDocumentOf(file)?.title ?? "Compare Query Plans" } : null)
    });

    context.files.capabilities.registerCapabilities(PLAN_COMPARE_MIME_TYPE, ["viewable"]);
    context.files.capabilities.registerContentCategory(PLAN_COMPARE_MIME_TYPE, "binary");
    context.files.capabilities.registerLabel?.(PLAN_COMPARE_MIME_TYPE, "Compare Query Plans");

    // A closed compare tab's session goes; opened again, it reads the history again
    stopWatchingCompareTabs?.();
    const compareTabs = new Set<string>();
    const compareSubscription = context.files.subscribe((files) => {
      const open = new Set(files.filter((file) => file.mimeType === PLAN_COMPARE_MIME_TYPE).map((file) => file.fileId));
      for (const fileId of compareTabs) {
        if (!open.has(fileId) && findPlanCompareSession(fileId)) {
          disposePlanCompareSession(fileId);
        }
      }
      compareTabs.clear();
      open.forEach((fileId) => compareTabs.add(fileId));
    });
    stopWatchingCompareTabs = () => compareSubscription.dispose();

    stopCommands?.();
    const commands = registerPlanCompareCommands(context, history);
    stopCommands = () => commands.dispose();
  },
  deactivate: () => {
    stopWatchingCompareTabs?.();
    stopWatchingCompareTabs = undefined;
    stopCommands?.();
    stopCommands = undefined;
  }
};
