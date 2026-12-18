import type { Plugin } from "@queryeer/api/plugin/Plugin";
import { getCoreSettingsService, isCoreSettingsServiceReady, onCoreSettingsServiceInitialized } from "../core.settings/service";
import { getQueryEngineService } from "../core.queryengine/QueryEngineService";
import { createQueryHistoryActions } from "./actions";
import {
  applyQueryHistoryLimits,
  DEFAULT_QUERY_HISTORY_LIMITS,
  MAX_AGE_DAYS_SETTING_ID,
  MAX_ENTRIES_SETTING_ID,
  MAX_PLAN_MEGABYTES_SETTING_ID,
  MAX_PLANS_SETTING_ID
} from "./limits";
import { HistoryPlanEditor } from "./plan/HistoryPlanEditor";
import { HISTORY_PLAN_EDITOR_ID, HISTORY_PLAN_MIME_TYPE, historyPlanDocumentOf } from "./plan/plan-document";
import { QueryHistoryEditor } from "./QueryHistoryEditor";
import { QueryHistoryFilters } from "./QueryHistoryFilters";
import { fileDisplayName, startQueryHistoryRecorder } from "./recorder";
import { getQueryHistoryService } from "./service";
import { setQueryHistoryScopeFile, updateQueryHistoryFilter } from "./view-state";
import { QUERY_HISTORY_SERVICE, queryFileRef } from "./api";
import { registerQueryHistoryToolbarAction } from "./toolbar-actions";

export const QUERY_HISTORY_ENABLED_SETTING_ID = "core.queryengine.history.enabled";
export const CLEAR_QUERY_HISTORY_COMMAND_ID = "core.queryengine.history.clear";
export const OPEN_QUERY_HISTORY_COMMAND_ID = "core.queryengine.history.open";
export const OPEN_QUERY_HISTORY_SETTINGS_COMMAND_ID = "core.queryengine.history.openSettings";
export const QUERY_HISTORY_MIME_TYPE = "application/x-queryeer-query-history";
export const QUERY_HISTORY_URI = "queryhistory://history";
export const QUERY_HISTORY_EDITOR_ID = "core.queryengine.history.editor";

let stopRecording: (() => void) | undefined;
let stopTrackingScopeFile: (() => void) | undefined;
let stopApplyingLimits: (() => void) | undefined;
let stopProvidingService: (() => void) | undefined;

export const coreQueryHistoryPlugin: Plugin = {
  manifest: {
    id: "core.queryengine.history",
    name: "Core Query Engine History",
    version: "0.1.0",
    kind: "core",
    dependencies: ["core.settings", "core.queryengine", "core.commands", "core.files", "core.menu"],
    description: "Keeps the queries you ran from an editor, with their plans, to go back to and run again"
  },
  activate: (context) => {
    context.settings.registerSettings({
      moduleId: "core.queryengine.history",
      title: "Query History",
      settings: [
        {
          id: QUERY_HISTORY_ENABLED_SETTING_ID,
          moduleId: "core.queryengine.history",
          title: "Keep Query History",
          description: "Keep the queries you run, with their query plans, on this computer. Turning it off keeps what is already there; Clear Query History removes it.",
          sectionPath: ["Query Engine", "Query History"],
          tags: ["history", "query history", "plan", "compare"],
          type: "boolean",
          defaultValue: true
        },
        {
          id: MAX_ENTRIES_SETTING_ID,
          moduleId: "core.queryengine.history",
          title: "Runs Kept",
          description: "How many runs the history keeps. The oldest go first.",
          sectionPath: ["Query Engine", "Query History"],
          tags: ["history", "limit", "runs"],
          type: "number",
          defaultValue: DEFAULT_QUERY_HISTORY_LIMITS.maxEntries,
          constraints: {
            min: 10,
            max: 100000
          }
        },
        {
          id: MAX_PLANS_SETTING_ID,
          moduleId: "core.queryengine.history",
          title: "Runs With Plans Kept",
          description: "How many runs keep their query plans. Older runs stay in the history without their plans. 0 keeps no plans.",
          sectionPath: ["Query Engine", "Query History"],
          tags: ["history", "limit", "plan"],
          type: "number",
          defaultValue: DEFAULT_QUERY_HISTORY_LIMITS.maxPlans,
          constraints: {
            min: 0,
            max: 10000
          }
        },
        {
          id: MAX_AGE_DAYS_SETTING_ID,
          moduleId: "core.queryengine.history",
          title: "Keep Runs For (Days)",
          description: "Runs older than this many days leave the history. 0 keeps them however old.",
          sectionPath: ["Query Engine", "Query History"],
          tags: ["history", "limit", "age", "days"],
          type: "number",
          defaultValue: DEFAULT_QUERY_HISTORY_LIMITS.maxAgeDays,
          constraints: {
            min: 0,
            max: 3650
          }
        },
        {
          id: MAX_PLAN_MEGABYTES_SETTING_ID,
          moduleId: "core.queryengine.history",
          title: "Space For Plans (MB)",
          description: "The most disk space the kept query plans take together. The oldest plans go first; the latest run keeps its plans. 0 for no limit.",
          sectionPath: ["Query Engine", "Query History"],
          tags: ["history", "limit", "plan", "size", "disk"],
          type: "number",
          defaultValue: DEFAULT_QUERY_HISTORY_LIMITS.maxPlanMegabytes,
          constraints: {
            min: 0,
            max: 100000
          }
        }
      ]
    });
    const settings = getCoreSettingsService();
    settings?.refreshSchemaFromRegistry();
    void settings?.syncRegistryModules();

    const service = getQueryHistoryService();
    stopApplyingLimits?.();
    stopApplyingLimits = applyQueryHistoryLimits({
      isReady: isCoreSettingsServiceReady,
      getValue: (settingId) => context.settings.getValue(settingId),
      subscribe: (listener) => {
        const changed = context.settings.subscribe(listener);
        const loaded = onCoreSettingsServiceInitialized(() => listener());
        return {
          dispose: () => {
            changed.dispose();
            loaded();
          }
        };
      },
      configure: (limits) => service.configure(limits)
    });
    stopRecording?.();
    stopRecording = startQueryHistoryRecorder({
      onQueryEvent: (listener) => getQueryEngineService().onQueryEvent(listener),
      getFile: (fileId) => context.files.getFile(fileId),
      isEnabled: () => context.settings.getValue<boolean>(QUERY_HISTORY_ENABLED_SETTING_ID) !== false,
      append: (params) => service.append(params)
    });

    const actions = createQueryHistoryActions(context, service);
    context.layout.registerEditor({
      id: QUERY_HISTORY_EDITOR_ID,
      title: "Query History",
      order: 30,
      supportedMimeTypes: [QUERY_HISTORY_MIME_TYPE],
      render: () => <QueryHistoryEditor actions={actions} />
    });

    // The filters, in the sidebar while the Query History tab is active, so the table keeps its whole width
    context.layout.registerView({
      id: "core.queryengine.history.filters",
      title: "Query History",
      defaultZone: "primarySidebar",
      order: 5,
      canMoveZones: true,
      canCollapse: true,
      panelActions: [
        {
          id: "core.queryengine.history.filters.clear",
          icon: "🗑",
          title: "Clear Query History",
          commandId: CLEAR_QUERY_HISTORY_COMMAND_ID
        },
        {
          id: "core.queryengine.history.filters.settings",
          icon: "⚙",
          title: "Query History Settings",
          commandId: OPEN_QUERY_HISTORY_SETTINGS_COMMAND_ID
        }
      ],
      when: `activeFile?.mimeType == '${QUERY_HISTORY_MIME_TYPE}'`,
      render: () => <QueryHistoryFilters />
    });

    context.layout.registerEditor({
      id: HISTORY_PLAN_EDITOR_ID,
      title: "Query Plan",
      order: 30,
      supportedMimeTypes: [HISTORY_PLAN_MIME_TYPE],
      render: ({ activeFile } = {}) => {
        const document = historyPlanDocumentOf(activeFile);
        return activeFile && document ? <HistoryPlanEditor key={activeFile.fileId} document={document} service={service} /> : null;
      }
    });
    context.layout.registerTabTitle({
      id: "core.queryengine.history.plan.tabTitle",
      render: ({ file }) => (file.mimeType === HISTORY_PLAN_MIME_TYPE ? { mainOverride: historyPlanDocumentOf(file)?.title ?? "Query Plan" } : null)
    });
    context.files.capabilities.registerCapabilities(HISTORY_PLAN_MIME_TYPE, ["viewable"]);
    context.files.capabilities.registerContentCategory(HISTORY_PLAN_MIME_TYPE, "binary");
    context.files.capabilities.registerLabel?.(HISTORY_PLAN_MIME_TYPE, "Query Plan");

    context.files.capabilities.registerCapabilities(QUERY_HISTORY_MIME_TYPE, ["viewable"]);
    context.files.capabilities.registerContentCategory(QUERY_HISTORY_MIME_TYPE, "binary");
    context.files.capabilities.registerLabel?.(QUERY_HISTORY_MIME_TYPE, "Query History");

    // "This file" is the query file active before the history
    const trackScopeFile = (fileId: string | null) => {
      const file = fileId ? context.files.getFile(fileId) : undefined;
      if (file?.engineBinding) {
        setQueryHistoryScopeFile(queryFileRef(file), fileDisplayName(file.uri));
      }
    };
    trackScopeFile(context.fileMediator.getActiveFileId());
    stopTrackingScopeFile?.();
    const scopeSubscription = context.fileMediator.onActiveFileChanged(trackScopeFile);
    stopTrackingScopeFile = () => scopeSubscription.dispose();

    const openHistory = async (options?: { withPlanOnly?: boolean }) => {
      if (options?.withPlanOnly) {
        updateQueryHistoryFilter({ withPlanOnly: true });
      }
      await context.fileMediator.openFile(QUERY_HISTORY_URI, {
        mimeType: QUERY_HISTORY_MIME_TYPE,
        editorId: QUERY_HISTORY_EDITOR_ID
      });
    };

    // What other plugins, e.g. Compare Query Plans, may use of the history
    stopProvidingService?.();
    const provided = context.services.provide(QUERY_HISTORY_SERVICE, () => ({
      list: () => service.list(),
      getPlans: (entryId) => service.getPlans(entryId),
      subscribe: (listener) => service.subscribe(listener),
      open: openHistory,
      registerToolbarAction: registerQueryHistoryToolbarAction
    }));
    stopProvidingService = () => provided.dispose();
    context.commands.registerCommand({
      id: OPEN_QUERY_HISTORY_COMMAND_ID,
      title: "Open Query History",
      category: "Query",
      handler: () => openHistory()
    });

    context.menu.registerMenuItem({
      id: "core.menu.tools.queryHistory",
      label: "Query History",
      order: 20,
      parentId: "core.menu.tools",
      commandId: OPEN_QUERY_HISTORY_COMMAND_ID
    });

    context.commands.registerCommand({
      id: OPEN_QUERY_HISTORY_SETTINGS_COMMAND_ID,
      title: "Open Query History Settings",
      category: "Query",
      handler: () => context.settings.open(QUERY_HISTORY_ENABLED_SETTING_ID)
    });

    context.commands.registerCommand({
      id: CLEAR_QUERY_HISTORY_COMMAND_ID,
      title: "Clear Query History",
      category: "Query",
      handler: async () => {
        const result = await context.dialog.showMessage({
          title: "Clear Query History",
          message: "Remove every query and query plan from the history?",
          severity: "warning",
          options: [
            { label: "Cancel", value: "cancel" },
            { label: "Clear", value: "clear" }
          ]
        });
        if (result.action === "clear") {
          await service.clear();
        }
      }
    });
  },
  deactivate: () => {
    stopRecording?.();
    stopRecording = undefined;
    stopTrackingScopeFile?.();
    stopTrackingScopeFile = undefined;
    stopApplyingLimits?.();
    stopApplyingLimits = undefined;
    stopProvidingService?.();
    stopProvidingService = undefined;
  }
};

