import { useState } from "react";
import type { MarketplacePlugin, MarketplacePluginVersion } from "@queryeer/api/plugin/PluginMarketplace";
import { Badge } from "../core.observability/components";
import { matchesQuery } from "../core.observability/model";
import { categoryLabel, groupByCategory, groupLabel } from "../core.plugins/plugin-categories";
import "./marketplace.css";
import { marketplaceStore, pluginsWithUpdates, type MarketplaceSnapshot, type MarketplaceStore } from "./marketplace-store";

type ViewProps = {
  snapshot: MarketplaceSnapshot;
  store?: MarketplaceStore;
  /** Called after a plugin was installed or updated, so the installed list is read again. */
  onInstalled?: () => void;
  openExternal?: (url: string) => void;
};

/** What happened to each plugin installed from here: done (restart to use it) or why it was refused. */
type Outcomes = Record<string, { ok: boolean; text: string }>;

function useInstaller(store: MarketplaceStore, onInstalled?: () => void) {
  const [outcomes, setOutcomes] = useState<Outcomes>({});
  const install = async (plugin: MarketplacePlugin) => {
    const result = await store.install(plugin.id);
    setOutcomes((current) => ({
      ...current,
      [plugin.id]: result.accepted ? { ok: true, text: "Installed. Restart Queryeer to use it." } : { ok: false, text: result.reason ?? "The install was refused." }
    }));
    if (result.accepted) {
      onInstalled?.();
    }
    return result.accepted;
  };
  return { outcomes, install };
}

function defaultOpenExternal(url: string): void {
  void window.appShell.openExternal(url);
}

function formatDate(value: string | undefined): string | undefined {
  if (!value) {
    return undefined;
  }
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? undefined : date.toLocaleString();
}

function formatSize(bytes: number | undefined): string | undefined {
  if (bytes === undefined) {
    return undefined;
  }
  return bytes >= 1024 * 1024 ? `${(bytes / (1024 * 1024)).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

/** When the catalog was published and read, why the last check failed, and a button to check now. */
export function CatalogStatus({ snapshot, store = marketplaceStore }: { snapshot: MarketplaceSnapshot; store?: MarketplaceStore }) {
  const catalog = snapshot.state?.catalog;
  const error = snapshot.callError ?? snapshot.state?.error;
  return (
    <>
      <div className="marketplace-status">
        <span className="plugin-manager-muted">
          {catalog
            ? `Plugin catalog published ${formatDate(catalog.generatedAt) ?? "at an unknown time"}, read ${formatDate(catalog.fetchedAt)}.`
            : snapshot.checking
              ? "Reading the plugin catalog..."
              : "The plugin catalog hasn't been read yet."}
        </span>
        <button type="button" className="plugin-manager-button" onClick={() => void store.check(true)} disabled={snapshot.checking}>
          {snapshot.checking ? "Checking..." : "Check Now"}
        </button>
      </div>
      {error && (
        <div className="plugin-manager-alert plugin-manager-alert-error">
          {catalog ? `The plugin catalog couldn't be read; this is the one read before. ${error}` : `The plugin catalog couldn't be read. ${error}`}
        </div>
      )}
    </>
  );
}

function ReleaseNotesLink({ version, openExternal }: { version: MarketplacePluginVersion | undefined; openExternal: (url: string) => void }) {
  const url = version?.releaseNotesUrl;
  if (!url || !/^https:\/\//i.test(url)) {
    return null;
  }
  return (
    <button type="button" className="plugin-manager-button marketplace-text-link" onClick={() => openExternal(url)}>
      Release notes
    </button>
  );
}

/** The installed plugins with a newer version in the catalog. */
export function UpdatesView({ snapshot, store = marketplaceStore, onInstalled, openExternal = defaultOpenExternal }: ViewProps) {
  const { outcomes, install } = useInstaller(store, onInstalled);
  const [updatingAll, setUpdatingAll] = useState(false);
  const updates = pluginsWithUpdates(snapshot.state);
  // Updated in this session: they stay listed with their outcome until the catalog is read again
  const shown = [...updates, ...Object.keys(outcomes)
    .filter((id) => !updates.some((plugin) => plugin.id === id))
    .map((id) => snapshot.state?.catalog?.plugins.find((plugin) => plugin.id === id))
    .filter((plugin): plugin is MarketplacePlugin => plugin !== undefined)];

  const updateAll = async () => {
    setUpdatingAll(true);
    for (const plugin of updates) {
      await install(plugin);
    }
    setUpdatingAll(false);
  };

  return (
    <div className="marketplace-view">
      <CatalogStatus snapshot={snapshot} store={store} />
      {shown.length === 0 ? (
        <div className="plugin-manager-empty">{snapshot.state?.catalog ? "All installed plugins are up to date." : "Check the plugin catalog to see updates."}</div>
      ) : (
        <>
          <div className="plugin-manager-actions marketplace-toolbar">
            <span className="plugin-manager-muted">
              {updates.length === 0 ? "All updates are installed." : updates.length === 1 ? "1 update available" : `${updates.length} updates available`}
            </span>
            <button
              type="button"
              className="plugin-manager-button plugin-manager-button-primary"
              onClick={() => void updateAll()}
              disabled={updates.length === 0 || updatingAll || snapshot.installingIds.length > 0}
            >
              {updatingAll ? "Updating..." : "Update All"}
            </button>
          </div>
          <ul className="marketplace-list" aria-label="Plugin updates">
            {shown.map((plugin) => {
              const installing = snapshot.installingIds.includes(plugin.id);
              const outcome = outcomes[plugin.id];
              return (
                <li key={plugin.id} className="marketplace-item">
                  <div className="marketplace-item-main">
                    <strong>{plugin.name}</strong>{" "}
                    <span className="plugin-manager-muted">
                      {plugin.update ? `${plugin.installedVersion} → ${plugin.update.version}` : plugin.installedVersion}
                    </span>
                    {plugin.description && <p className="plugin-manager-muted">{plugin.description}</p>}
                    {outcome && <p className={outcome.ok ? "plugin-manager-note" : "plugin-manager-problem"}>{outcome.text}</p>}
                  </div>
                  <div className="plugin-manager-actions">
                    <ReleaseNotesLink version={plugin.update} openExternal={openExternal} />
                    {plugin.update && !outcome?.ok && (
                      <button type="button" className="plugin-manager-button" onClick={() => void install(plugin)} disabled={installing || updatingAll}>
                        {installing ? "Updating..." : "Update"}
                      </button>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        </>
      )}
    </div>
  );
}

/** The catalog's plugins that aren't installed, by category, with the selected one's details. */
export function AvailableView({ snapshot, store = marketplaceStore, onInstalled, openExternal = defaultOpenExternal }: ViewProps) {
  const { outcomes, install } = useInstaller(store, onInstalled);
  const [query, setQuery] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  // Installed in this session: still listed, with its outcome
  const plugins = (snapshot.state?.catalog?.plugins ?? []).filter((plugin) => plugin.installedVersion === undefined || outcomes[plugin.id] !== undefined);
  const visible = plugins.filter((plugin) => matchesQuery(query, plugin.name, plugin.id, plugin.description, ...plugin.categories.map(categoryLabel)));
  const groups = groupByCategory(visible);
  const selected = plugins.find((plugin) => plugin.id === selectedId) ?? groups[0]?.[1][0];

  return (
    <div className="marketplace-view">
      <CatalogStatus snapshot={snapshot} store={store} />
      {plugins.length === 0 ? (
        <div className="plugin-manager-empty">
          {snapshot.state?.catalog ? "Every plugin in the catalog is installed." : "Check the plugin catalog to see the plugins it has."}
        </div>
      ) : (
        <div className="plugin-manager-body">
          <nav className="plugin-manager-list-pane" aria-label="Available plugins">
            <input
              type="search"
              className="plugin-manager-search"
              placeholder="Search the catalog"
              aria-label="Search the catalog"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
            {groups.length === 0 ? (
              <p className="plugin-manager-muted">No plugins match.</p>
            ) : (
              groups.map(([group, members]) => (
                <section key={group} className="plugin-manager-group">
                  <h3>{groupLabel(group)}</h3>
                  <ul>
                    {members.map((plugin) => (
                      <li key={plugin.id}>
                        <button
                          type="button"
                          className={`plugin-manager-row${plugin.id === selected?.id ? " selected" : ""}`}
                          aria-current={plugin.id === selected?.id}
                          onClick={() => setSelectedId(plugin.id)}
                        >
                          <span className="plugin-manager-row-name">{plugin.name}</span>
                          <span className="plugin-manager-row-version">{plugin.available?.version ?? "Not available"}</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                </section>
              ))
            )}
          </nav>
          {selected && (
            <AvailableDetails
              plugin={selected}
              installing={snapshot.installingIds.includes(selected.id)}
              outcome={outcomes[selected.id]}
              onInstall={() => void install(selected)}
              openExternal={openExternal}
            />
          )}
        </div>
      )}
    </div>
  );
}

function AvailableDetails({
  plugin,
  installing,
  outcome,
  onInstall,
  openExternal
}: {
  plugin: MarketplacePlugin;
  installing: boolean;
  outcome?: { ok: boolean; text: string };
  onInstall: () => void;
  openExternal: (url: string) => void;
}) {
  const available = plugin.available;
  return (
    <article className="plugin-manager-details" aria-label={`${plugin.name} details`}>
      <header className="plugin-manager-details-head">
        <div>
          <h3>
            {plugin.name} {available && <span className="plugin-manager-details-version">{available.version}</span>}
          </h3>
          <p className="plugin-manager-muted">{plugin.id}</p>
        </div>
        <Badge tone={available ? "info" : "warning"}>{available ? "Available" : "Not available"}</Badge>
      </header>

      {plugin.description && <p className="plugin-manager-description">{plugin.description}</p>}

      <div className="plugin-manager-chips">
        {plugin.categories.length === 0 ? <Badge>{categoryLabel("other")}</Badge> : plugin.categories.map((category) => <Badge key={category} tone="info">{categoryLabel(category)}</Badge>)}
      </div>

      {!available && plugin.unavailableReason && <p className="plugin-manager-problem">This Queryeer can't use it: {plugin.unavailableReason}.</p>}
      {available && plugin.unavailableReason && <p className="plugin-manager-note">A newer version needs more: {plugin.unavailableReason}.</p>}
      {outcome && <p className={outcome.ok ? "plugin-manager-note" : "plugin-manager-problem"}>{outcome.text}</p>}

      {available && (
        <section className="plugin-manager-section">
          <h4>Version</h4>
          <dl className="plugin-manager-facts">
            <div className="plugin-manager-fact">
              <dt>Version</dt>
              <dd>{available.version}</dd>
            </div>
            {formatDate(available.publishedAt) && (
              <div className="plugin-manager-fact">
                <dt>Published</dt>
                <dd>{formatDate(available.publishedAt)}</dd>
              </div>
            )}
            {formatSize(available.size) && (
              <div className="plugin-manager-fact">
                <dt>Download</dt>
                <dd>{formatSize(available.size)}</dd>
              </div>
            )}
          </dl>
        </section>
      )}

      <div className="plugin-manager-actions">
        {available && !outcome?.ok && (
          <button type="button" className="plugin-manager-button plugin-manager-button-primary" onClick={onInstall} disabled={installing}>
            {installing ? "Installing..." : "Install"}
          </button>
        )}
        <ReleaseNotesLink version={available} openExternal={openExternal} />
        {plugin.repository && /^https:\/\//i.test(plugin.repository) && (
          <button type="button" className="plugin-manager-button marketplace-text-link" onClick={() => openExternal(plugin.repository!)}>
            Repository
          </button>
        )}
      </div>
    </article>
  );
}
