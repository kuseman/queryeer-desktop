import type { FileEntity } from "@queryeer/api/files/FileEntity";
import type { Plugin } from "@queryeer/api/plugin/Plugin";
import type { DashboardDefinition } from "@queryeer/api/plugin/TimeSeries";
import { mimeTypeAccent } from "../core.files/mime-accent";
import { DashboardEditor } from "./DashboardEditor";
import {
  DASHBOARD_EDITOR_ID,
  DASHBOARD_MIME_TYPE,
  DASHBOARD_STATE_KEY,
  dashboardUri,
  setDashboardOpener,
  type DashboardDescriptor
} from "./dashboard-registry";
import { disposeAllSessions, disposeSessionsExcept, sessionFor } from "./dashboard-session";

let unsubscribeFiles: (() => void) | undefined;

/** What a dashboard tab keeps in its view state, or undefined when it isn't a dashboard's. */
export function descriptorOf(file: Pick<FileEntity, "persistentViewState"> | undefined): DashboardDescriptor | undefined {
  const value = file?.persistentViewState?.[DASHBOARD_STATE_KEY] as Partial<DashboardDescriptor> | undefined;
  if (!value || typeof value.pluginId !== "string" || typeof value.kind !== "string") {
    return undefined;
  }
  return {
    pluginId: value.pluginId,
    kind: value.kind,
    params: value.params && typeof value.params === "object" ? value.params : {},
    ...(typeof value.title === "string" ? { title: value.title } : {}),
    ...(typeof value.mimeType === "string" && value.mimeType.length > 0 ? { mimeType: value.mimeType } : {})
  };
}

/** The title and look the factory gave, or undefined when the tab already has them. */
export function learnedDescriptor(descriptor: DashboardDescriptor, definition: Pick<DashboardDefinition, "title" | "mimeType">): DashboardDescriptor | undefined {
  const mimeType = typeof definition.mimeType === "string" && definition.mimeType.length > 0 ? definition.mimeType : undefined;
  if (definition.title === descriptor.title && mimeType === descriptor.mimeType) {
    return undefined;
  }
  const { mimeType: _previous, ...rest } = descriptor;
  return { ...rest, title: definition.title, ...(mimeType ? { mimeType } : {}) };
}

/**
 * Live time series dashboards (since 0.26): plugins register dashboard factories with `context.timeseries`, and each
 * dashboard opens in a tab of its own that polls while it is open. A tab restored after a restart waits for Start.
 */
export const coreTimeSeriesPlugin: Plugin = {
  manifest: {
    id: "core.timeseries",
    name: "Core Time Series",
    version: "0.1.0",
    kind: "core",
    description: "Live dashboards of line charts, stat tiles and tables that plugins open, polled while they are open",
    dependencies: ["core.files"]
  },
  activate: (context) => {
    context.files.capabilities.registerCapabilities(DASHBOARD_MIME_TYPE, ["viewable"]);
    context.files.capabilities.registerContentCategory(DASHBOARD_MIME_TYPE, "binary");
    context.files.capabilities.registerLabel?.(DASHBOARD_MIME_TYPE, "Dashboard");

    // The title and look the factory gave, kept with the tab so a restored tab shows them before Start
    const rememberDefinition = (fileId: string, descriptor: DashboardDescriptor) => (definition: DashboardDefinition) => {
      const learned = learnedDescriptor(descriptor, definition);
      if (learned) {
        context.files.setEditorState(fileId, DASHBOARD_STATE_KEY, learned);
      }
    };
    const copyText = async (text: string) => {
      await navigator.clipboard.writeText(text);
    };

    context.layout.registerEditor({
      id: DASHBOARD_EDITOR_ID,
      title: "Dashboard",
      order: 40,
      supportedMimeTypes: [DASHBOARD_MIME_TYPE],
      render: ({ activeFile } = {}) => {
        const descriptor = descriptorOf(activeFile);
        if (!activeFile || !descriptor) {
          return <div className="timeseries-dashboard timeseries-dashboard--empty">This tab doesn't say which dashboard it is.</div>;
        }
        const session = sessionFor(activeFile.fileId, descriptor, rememberDefinition(activeFile.fileId, descriptor));
        return <DashboardEditor key={activeFile.fileId} session={session} copyText={copyText} />;
      }
    });

    context.layout.registerTabTitle({
      id: "core.timeseries.tabTitle",
      render: ({ file }) => (file.mimeType === DASHBOARD_MIME_TYPE ? { mainOverride: descriptorOf(file)?.title ?? "Dashboard" } : null)
    });

    // After core.files' colour by MIME type (order 50), so the type the dashboard stands for wins
    context.layout.registerTabHeaderStyle({
      id: "core.timeseries.tabHeaderStyle",
      order: 60,
      render: ({ file }) => {
        const mimeType = file.mimeType === DASHBOARD_MIME_TYPE ? descriptorOf(file)?.mimeType : undefined;
        if (!mimeType) {
          return null;
        }
        const icon = context.files.mimeIcons.getMimeIcon(mimeType);
        const accent = mimeTypeAccent(mimeType);
        return accent || icon ? { ...accent, ...(icon ? { icon } : {}) } : null;
      }
    });

    setDashboardOpener(async (descriptor) => {
      const file = await context.fileMediator.openFile(dashboardUri(descriptor), {
        mimeType: DASHBOARD_MIME_TYPE,
        editorId: DASHBOARD_EDITOR_ID,
        persistentViewState: { [DASHBOARD_STATE_KEY]: descriptor }
      });
      // An open tab keeps its own descriptor (with the title it learned)
      const kept = descriptorOf(file) ?? descriptor;
      await sessionFor(file.fileId, kept, rememberDefinition(file.fileId, kept)).start();
    });

    // A closed tab stops polling and drops its history
    const subscription = context.files.subscribe((files) => disposeSessionsExcept(new Set(files.map((file) => file.fileId))));
    unsubscribeFiles = () => subscription.dispose();
  },
  deactivate: () => {
    unsubscribeFiles?.();
    unsubscribeFiles = undefined;
    setDashboardOpener(undefined);
    disposeAllSessions();
  }
};
