import { useSyncExternalStore } from "react";
import type { ManagedPluginInstallResult } from "@queryeer/api/plugin/PluginInventory";
import type { MarketplacePlugin, MarketplaceState } from "@queryeer/api/plugin/PluginMarketplace";

/** The Plugin Manager's tabs; the marketplace asks for one when it opens the Plugin Manager. */
export type PluginManagerTab = "installed" | "updates" | "available";

export type MarketplaceSnapshot = {
  /** Null until the main process answered once. */
  state: MarketplaceState | null;
  checking: boolean;
  /** Plugins being installed or updated. */
  installingIds: readonly string[];
  /** Why the last call to the main process failed (not a failed catalog check, which is `state.error`). */
  callError?: string;
  /** The tab asked for last; `seq` grows with each request, so asking for the same tab again is seen. */
  tabRequest?: { tab: PluginManagerTab; seq: number };
};

/** What the store needs from the main process; `window.appShell` in the app. */
export type MarketplaceBridge = {
  getMarketplaceState: () => Promise<MarketplaceState>;
  checkMarketplace: (params?: { force?: boolean }) => Promise<MarketplaceState>;
  installFromMarketplace: (params: { pluginId: string }) => Promise<ManagedPluginInstallResult>;
};

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** The plugin catalog as the window knows it, shared by the Plugin Manager and the update check. */
export class MarketplaceStore {
  private snapshot: MarketplaceSnapshot = { state: null, checking: false, installingIds: [] };
  private readonly listeners = new Set<() => void>();
  private tabSeq = 0;
  /** Checks running; `checking` stays true until the last one ends. */
  private checks = 0;

  public constructor(private readonly bridge: () => MarketplaceBridge) {}

  public subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  public getSnapshot = (): MarketplaceSnapshot => this.snapshot;

  private update(change: Partial<MarketplaceSnapshot>): void {
    this.snapshot = { ...this.snapshot, ...change };
    for (const listener of [...this.listeners]) {
      listener();
    }
  }

  /** The last catalog the main process read, without reading it again. */
  public async load(): Promise<MarketplaceState | null> {
    try {
      const state = await this.bridge().getMarketplaceState();
      this.update({ state, callError: undefined });
      return state;
    } catch (error) {
      this.update({ callError: errorText(error) });
      return null;
    }
  }

  /** Reads the catalog, from the main process's cache when it was read within the hour, unless `force`. */
  public async check(force = false): Promise<MarketplaceState | null> {
    this.checks += 1;
    this.update({ checking: true });
    try {
      const state = await this.bridge().checkMarketplace({ force });
      this.checks -= 1;
      this.update({ state, checking: this.checks > 0, callError: undefined });
      return state;
    } catch (error) {
      this.checks -= 1;
      this.update({ checking: this.checks > 0, callError: errorText(error) });
      return null;
    }
  }

  /** Installs or updates the plugin from the catalog; the state is read again afterwards. */
  public async install(pluginId: string): Promise<ManagedPluginInstallResult> {
    this.update({ installingIds: [...this.snapshot.installingIds, pluginId] });
    let result: ManagedPluginInstallResult;
    try {
      result = await this.bridge().installFromMarketplace({ pluginId });
    } catch (error) {
      result = { accepted: false, restartRequired: false, reason: errorText(error) };
    }
    // One entry: the same plugin may be asked for again while this one runs
    const installingIds = [...this.snapshot.installingIds];
    const index = installingIds.indexOf(pluginId);
    if (index >= 0) {
      installingIds.splice(index, 1);
    }
    this.update({ installingIds });
    await this.load();
    return result;
  }

  /** Asks the Plugin Manager to show a tab: an open one switches to it, and the next one opened starts on it. */
  public requestTab(tab: PluginManagerTab): void {
    this.tabSeq += 1;
    this.update({ tabRequest: { tab, seq: this.tabSeq } });
  }

  /**
   * The requested tab, once: it is cleared, so a Plugin Manager opened later starts on Installed again. Clearing doesn't
   * tell the listeners, so it can be called while rendering.
   */
  public takeTabRequest(): PluginManagerTab | undefined {
    const tab = this.snapshot.tabRequest?.tab;
    if (tab) {
      this.snapshot = { ...this.snapshot, tabRequest: undefined };
    }
    return tab;
  }
}

export const marketplaceStore = new MarketplaceStore(() => window.appShell);

export function useMarketplace(store: MarketplaceStore = marketplaceStore): MarketplaceSnapshot {
  return useSyncExternalStore(store.subscribe, store.getSnapshot);
}

/** The installed plugins the catalog has a newer usable version of, by name. */
export function pluginsWithUpdates(state: MarketplaceState | null): MarketplacePlugin[] {
  return (state?.catalog?.plugins ?? []).filter((plugin) => plugin.update !== undefined);
}

/** The catalog's plugins that aren't installed. */
export function pluginsNotInstalled(state: MarketplaceState | null): MarketplacePlugin[] {
  return (state?.catalog?.plugins ?? []).filter((plugin) => plugin.installedVersion === undefined);
}

/** A key for the updates on offer, to tell whether they changed since the user was told. */
export function updatesKey(plugins: readonly MarketplacePlugin[]): string {
  return plugins
    .map((plugin) => `${plugin.id}@${plugin.update?.version ?? ""}`)
    .sort()
    .join(",");
}
