import type { NotificationRequest } from "@queryeer/api/extensions/NotificationExtension";
import type { Plugin } from "@queryeer/api/plugin/Plugin";
import type { MarketplacePlugin, MarketplaceState } from "@queryeer/api/plugin/PluginMarketplace";
import { getCoreSettingsService } from "../core.settings/service";
import { marketplaceStore, pluginsWithUpdates, updatesKey, type MarketplaceStore } from "./marketplace-store";
import { PluginsWelcome } from "./PluginsWelcome";

export const PLUGIN_UPDATE_CHECK_SETTING_ID = "core.marketplace.updateCheck.enabled";
export const CHECK_PLUGIN_UPDATES_COMMAND_ID = "core.marketplace.checkForUpdates";
/** After startup's own notifications, such as the report after an upgrade. */
export const FIRST_CHECK_DELAY_MS = 30_000;
export const CHECK_INTERVAL_MS = 24 * 60 * 60_000;

function describeUpdates(updates: readonly MarketplacePlugin[], showUpdates: () => void): NotificationRequest {
  const count = updates.length;
  const listed = updates.slice(0, 5).map((plugin) => `${plugin.name} ${plugin.installedVersion} → ${plugin.update?.version}`);
  return {
    title: count === 1 ? "A plugin update is available" : `${count} plugin updates are available`,
    message: [...listed, ...(count > listed.length ? [`and ${count - listed.length} more`] : [])].join("\n"),
    severity: "info",
    actions: [{ id: "core.marketplace.showUpdates", label: "Show Updates", run: showUpdates }]
  };
}

/**
 * Tells about the updates a check found, each version of a plugin once a session: updates found again by the daily
 * check aren't repeated, and neither are the rest after some were installed; a new one is told with all on offer.
 * `always` (the command) tells about all of them, and also when there are none or the check failed.
 */
export function createUpdateNotifier(deps: {
  notify: (notification: NotificationRequest) => void;
  showUpdates: () => void;
  /** Why the window couldn't ask the main process, when the state is null. */
  callError?: () => string | undefined;
}) {
  const told = new Set<string>();
  return (state: MarketplaceState | null, options: { always?: boolean } = {}) => {
    const updates = pluginsWithUpdates(state);
    const keys = updates.map((plugin) => updatesKey([plugin]));
    if (updates.length > 0 && (options.always || keys.some((key) => !told.has(key)))) {
      keys.forEach((key) => told.add(key));
      deps.notify(describeUpdates(updates, deps.showUpdates));
      return;
    }
    if (!options.always) {
      return;
    }
    if (!state?.catalog || state.error) {
      deps.notify({
        title: "Couldn't check for plugin updates",
        message: state?.error ?? deps.callError?.() ?? "The plugin catalog couldn't be read.",
        severity: "warning"
      });
    } else {
      deps.notify({ title: "All plugins are up to date", severity: "info" });
    }
  };
}

/**
 * Checks for plugin updates `FIRST_CHECK_DELAY_MS` after the start and then daily while `enabled()`, telling about what
 * it finds. Returns a function that stops it.
 */
export function scheduleUpdateChecks(deps: {
  store: MarketplaceStore;
  enabled: () => boolean;
  onChecked: (state: MarketplaceState | null) => void;
  setTimer?: (callback: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
}): () => void {
  const setTimer = deps.setTimer ?? ((callback, ms) => setTimeout(callback, ms));
  const clearTimer = deps.clearTimer ?? ((handle) => clearTimeout(handle as ReturnType<typeof setTimeout>));
  let handle: unknown;
  let stopped = false;
  const run = async () => {
    if (stopped) {
      return;
    }
    try {
      if (deps.enabled()) {
        // Best effort: a failure shows in the Plugin Manager, not as a notification
        const state = await deps.store.check(false);
        if (!stopped) {
          deps.onChecked(state);
        }
      }
    } catch (error) {
      console.warn("[marketplace] The plugin update check failed", error);
    } finally {
      // The next check comes whatever happened to this one
      if (!stopped) {
        handle = setTimer(() => void run(), CHECK_INTERVAL_MS);
      }
    }
  };
  handle = setTimer(() => void run(), FIRST_CHECK_DELAY_MS);
  return () => {
    stopped = true;
    clearTimer(handle);
  };
}

let stopChecks: (() => void) | undefined;

export const coreMarketplacePlugin: Plugin = {
  manifest: {
    id: "core.marketplace",
    name: "Plugin Marketplace",
    version: "0.1.0",
    kind: "core",
    dependencies: ["core.commands", "core.settings", "core.notification", "core.plugins"],
    description: "Plugin updates and available plugins from the signed plugin catalog"
  },
  activate: (context) => {
    context.settings.registerSettings({
      moduleId: "core.marketplace",
      title: "Plugin Marketplace",
      order: 41,
      settings: [
        {
          id: PLUGIN_UPDATE_CHECK_SETTING_ID,
          moduleId: "core.marketplace",
          title: "Check For Plugin Updates",
          description:
            "Check the plugin catalog for newer versions of the installed plugins when Queryeer starts and once a day; turned on again, from the next daily check. The Plugin Manager still reads the catalog when its Updates or Available tab is opened.",
          sectionPath: ["Notifications", "Updates"],
          tags: ["plugins", "updates", "marketplace", "catalog"],
          type: "boolean",
          defaultValue: true
        }
      ]
    });
    const settings = getCoreSettingsService();
    settings?.refreshSchemaFromRegistry();
    void settings?.syncRegistryModules();

    const showUpdates = () => {
      marketplaceStore.requestTab("updates");
      context.commands.executeCommand("core.plugins.open").catch(() => undefined);
    };
    context.layout.registerWelcome({
      id: "core.marketplace.welcome",
      section: "plugins",
      order: 10,
      render: () => (
        <PluginsWelcome
          show={(tab) => {
            marketplaceStore.requestTab(tab);
            context.commands.executeCommand("core.plugins.open").catch(() => undefined);
          }}
        />
      )
    });

    const notifyUpdates = createUpdateNotifier({
      notify: (notification) => context.notifications.notify(notification),
      showUpdates,
      callError: () => marketplaceStore.getSnapshot().callError
    });

    context.commands.registerCommand({
      id: CHECK_PLUGIN_UPDATES_COMMAND_ID,
      title: "Check for Plugin Updates",
      category: "Plugins",
      handler: async () => {
        notifyUpdates(await marketplaceStore.check(true), { always: true });
      }
    });

    stopChecks?.();
    stopChecks = scheduleUpdateChecks({
      store: marketplaceStore,
      enabled: () => getCoreSettingsService()?.getValue(PLUGIN_UPDATE_CHECK_SETTING_ID) !== false,
      onChecked: (state) => notifyUpdates(state)
    });
  },
  deactivate: () => {
    stopChecks?.();
    stopChecks = undefined;
  }
};
