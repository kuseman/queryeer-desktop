import { useEffect } from "react";
import { WelcomeLink } from "../core.layout/WelcomePage";
import { marketplaceStore, pluginsNotInstalled, pluginsWithUpdates, useMarketplace, type MarketplaceStore, type PluginManagerTab } from "./marketplace-store";

/**
 * The welcome page's Plugins entries: the updates on offer, when there are any, and Browse Plugins, from the catalog read
 * last (not read again for this).
 */
export function PluginsWelcome({ show, store = marketplaceStore }: { show: (tab: PluginManagerTab) => void; store?: MarketplaceStore }) {
  const snapshot = useMarketplace(store);
  useEffect(() => {
    void store.load();
  }, [store]);
  const updates = pluginsWithUpdates(snapshot.state).length;
  const available = pluginsNotInstalled(snapshot.state).filter((plugin) => plugin.available).length;
  return (
    <>
      {updates > 0 && (
        <WelcomeLink icon="arrow-circle-up" label={updates === 1 ? "1 Plugin Update" : `${updates} Plugin Updates`} hint="available" onClick={() => show("updates")} />
      )}
      <WelcomeLink icon="extensions" label="Browse Plugins..." {...(available > 0 ? { hint: `${available} not installed` } : {})} onClick={() => show("available")} />
    </>
  );
}
