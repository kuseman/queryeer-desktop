import type { Disposable } from "@queryeer/api/editor/EditorApi";
import type { LayoutToolbarContext } from "@queryeer/api/extensions/LayoutExtension";
import type { PluginContext } from "@queryeer/api/plugin/Plugin";
import { getCommandContext } from "../../core.commands/command-context-accessor";
import { getQueryEngineService } from "../QueryEngineService";
import { getQueryViewStateStore } from "../QueryViewStateStore";
import { toQueryOutputSessionId } from "../query-session";
import { QUERY_PLAN_ARTIFACT_REQUEST, QUERY_PLAN_OUTPUT_ID } from "./constants";
import { queryPlanEngineId, supportsQueryPlan } from "./plan-support";

export const SHOW_ESTIMATED_PLAN_COMMAND_ID = "core.queryengine.showEstimatedPlan";
export const TOGGLE_ACTUAL_PLAN_COMMAND_ID = "core.queryengine.toggleActualPlan";

const QUERY_PLAN_WHEN = "hasActiveQueryExecutableFile && hasActiveQueryPlanDialect";
const QUERY_PLAN_ENABLEMENT = `backendHealthy && ${QUERY_PLAN_WHEN}`;

type PlanActionsContext = Pick<PluginContext, "commands" | "layout" | "files" | "fileMediator">;

/**
 * Estimated Plan and Actual Plan, for the files of every engine that registered query plan support
 * (`queryEngines.registerQueryPlanSupport`): the backend engine handles the `plan.estimated` and `plan.actual` intents.
 */
export function registerQueryPlanActions(context: PlanActionsContext): Disposable {
  // The focused editor's file, before the mediator's, which can be stale while focus moves between editor groups
  const getActiveQueryFile = () => {
    const commandFileId = getCommandContext().activeFileId;
    const fileId = typeof commandFileId === "string" && commandFileId.length > 0 ? commandFileId : context.fileMediator.getActiveFileId();
    return fileId ? context.files.getFile(fileId) : undefined;
  };
  const getCommandSessionId = (fallbackFileId: string): string => {
    const activeEditorGroupId = getCommandContext().activeEditorGroupId;
    return toQueryOutputSessionId(typeof activeEditorGroupId === "string" ? activeEditorGroupId : undefined, fallbackFileId);
  };
  const getToolbarQueryFile = (toolbarContext: LayoutToolbarContext) => toolbarContext.activeFile ?? getActiveQueryFile();

  const disposables: Disposable[] = [];

  disposables.push(context.commands.registerCommand({
    id: SHOW_ESTIMATED_PLAN_COMMAND_ID,
    title: "Show Estimated Query Plan",
    category: "Query",
    enablement: QUERY_PLAN_ENABLEMENT,
    handler: async () => {
      getQueryEngineService().requestExecute({
        outputIdOverride: QUERY_PLAN_OUTPUT_ID,
        optionsOverride: {
          intent: "plan.estimated",
          requestedArtifacts: QUERY_PLAN_ARTIFACT_REQUEST
        }
      });
    }
  }));

  disposables.push(context.commands.registerCommand({
    id: TOGGLE_ACTUAL_PLAN_COMMAND_ID,
    title: "Include Actual Query Plan",
    category: "Query",
    enablement: QUERY_PLAN_ENABLEMENT,
    handler: async () => {
      const file = getActiveQueryFile();
      if (!file) {
        return;
      }
      const store = getQueryViewStateStore();
      const sessionId = getCommandSessionId(file.fileId);
      const current = store.read(file.fileId, sessionId).includeActualPlan === true;
      store.setIncludeActualPlan(file.fileId, sessionId, !current);
    }
  }));

  disposables.push(context.layout.registerToolbarAction({
    id: "core.queryengine.toolbar.showEstimatedPlan",
    title: "Estimated Plan",
    // After the text output's Format (44)
    order: 45,
    commandId: SHOW_ESTIMATED_PLAN_COMMAND_ID,
    when: QUERY_PLAN_WHEN
  }));

  disposables.push(context.layout.registerToolbarAction({
    id: "core.queryengine.toolbar.includeActualPlan",
    title: "Actual Plan",
    order: 46,
    commandId: TOGGLE_ACTUAL_PLAN_COMMAND_ID,
    when: QUERY_PLAN_WHEN,
    pressed: (toolbarContext) => {
      const file = getToolbarQueryFile(toolbarContext);
      if (!file) {
        return false;
      }
      const sessionId = toQueryOutputSessionId(toolbarContext.activeEditorGroupId, file.fileId);
      return getQueryViewStateStore().read(file.fileId, sessionId).includeActualPlan === true;
    }
  }));

  // With Actual Plan pressed, a normal run (no intent of its own) asks for the actual plan
  const unregisterProvider = getQueryEngineService().registerExecutionContextProvider((params) => {
    // A standalone run (e.g. a tree action shown in this file's output) isn't the file's query
    if (!params.fileId || params.options?.intent || params.standalone) {
      return undefined;
    }
    const file = context.files.getFile(params.fileId);
    // The run's engine is the one that said the file supports plans
    if (!file || params.engineId !== queryPlanEngineId(file) || !supportsQueryPlan(file)) {
      return undefined;
    }
    const viewState = getQueryViewStateStore().read(params.fileId, params.targetOutputSessionId ?? params.fileId);
    if (viewState.includeActualPlan !== true) {
      return undefined;
    }
    return {
      options: {
        ...params.options,
        intent: "plan.actual",
        requestedArtifacts: params.options?.requestedArtifacts ?? QUERY_PLAN_ARTIFACT_REQUEST
      }
    };
  });
  disposables.push({ dispose: unregisterProvider });

  return {
    dispose: () => {
      for (const disposable of disposables.splice(0)) {
        disposable.dispose();
      }
    }
  };
}
