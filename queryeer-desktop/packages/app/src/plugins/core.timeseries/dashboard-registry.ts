import type { Disposable } from "@queryeer/api/editor/EditorApi";
import type { DashboardFactory, DashboardParams, TimeSeriesRegistry } from "@queryeer/api/plugin/TimeSeries";

export const DASHBOARD_URI_SCHEME = "timeseries";
export const DASHBOARD_MIME_TYPE = "application/x-queryeer-dashboard";
export const DASHBOARD_EDITOR_ID = "core.timeseries.editor";
/** The tab's `persistentViewState` key: what makes the dashboard again after a restart. */
export const DASHBOARD_STATE_KEY = "core.timeseries";

/** What a dashboard tab keeps: whose factory, which kind, its params, and the title and look it last had. */
export type DashboardDescriptor = {
  pluginId: string;
  kind: string;
  params: DashboardParams;
  title?: string;
  /** `DashboardDefinition.mimeType`: the tab's icon and colour are this type's. */
  mimeType?: string;
};

/** Opens (or focuses) the tab of a dashboard and starts it; set by core.timeseries when it activates. */
export type DashboardOpener = (descriptor: DashboardDescriptor) => Promise<void>;

const factories = new Map<string, DashboardFactory>();
let opener: DashboardOpener | undefined;
/** Told when a factory goes, e.g. its plugin deactivated: its dashboards stop. */
const removalListeners = new Set<(pluginId: string, kind: string) => void>();

export function onDashboardFactoryRemoved(listener: (pluginId: string, kind: string) => void): () => void {
  removalListeners.add(listener);
  return () => removalListeners.delete(listener);
}

const factoryKey = (pluginId: string, kind: string) => `${pluginId}\u0000${kind}`;

export function getDashboardFactory(pluginId: string, kind: string): DashboardFactory | undefined {
  return factories.get(factoryKey(pluginId, kind));
}

export function setDashboardOpener(next: DashboardOpener | undefined): void {
  opener = next;
}

/**
 * The tab's URI: one per plugin, kind and params, so opening the same dashboard again finds its tab. The params are
 * sorted, so their order doesn't matter.
 */
export function dashboardUri(descriptor: Pick<DashboardDescriptor, "pluginId" | "kind" | "params">): string {
  const params = Object.keys(descriptor.params)
    .sort()
    .map((name) => `${encodeURIComponent(name)}=${encodeURIComponent(JSON.stringify(descriptor.params[name]))}`)
    .join("&");
  return `${DASHBOARD_URI_SCHEME}://dashboard/${encodeURIComponent(descriptor.pluginId)}/${encodeURIComponent(descriptor.kind)}${params ? `?${params}` : ""}`;
}

/** `context.timeseries` for one plugin: its kinds are its own, so two plugins may use the same kind. */
export function createTimeSeriesRegistry(pluginId: string): TimeSeriesRegistry {
  return {
    registerDashboard: (kind: string, factory: DashboardFactory): Disposable => {
      const key = factoryKey(pluginId, kind);
      factories.set(key, factory);
      return {
        dispose: () => {
          if (factories.get(key) === factory) {
            factories.delete(key);
            removalListeners.forEach((listener) => listener(pluginId, kind));
          }
        }
      };
    },
    openDashboard: async (kind: string, params: DashboardParams = {}): Promise<void> => {
      if (!factories.has(factoryKey(pluginId, kind))) {
        throw new Error(`No dashboard '${kind}' is registered by ${pluginId}`);
      }
      if (!opener) {
        throw new Error("Dashboards aren't available: core.timeseries isn't active");
      }
      await opener({ pluginId, kind, params: { ...params } });
    }
  };
}

/** For tests. */
export function resetDashboardRegistry(): void {
  factories.clear();
  opener = undefined;
}
