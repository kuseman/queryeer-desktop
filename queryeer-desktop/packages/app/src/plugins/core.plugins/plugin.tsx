import { useEffect, useMemo, useState, type KeyboardEvent } from "react";
import type {
  DevelopmentPluginEntry,
  ManagedPluginInventory,
  ManagedPluginInstallResult,
  ManagedPluginInventoryEntry,
  PluginCategory
} from "@queryeer/api/plugin/PluginInventory";
import type { DialogExtension } from "@queryeer/api/extensions/DialogExtension";
import type { Plugin } from "@queryeer/api/plugin/Plugin";
import type { InstalledPluginVerification, MarketplacePlugin } from "@queryeer/api/plugin/PluginMarketplace";
import { AvailableView, UpdatesView } from "../core.marketplace/MarketplaceViews";
import { marketplaceStore, pluginsNotInstalled, pluginsWithUpdates, useMarketplace, type PluginManagerTab } from "../core.marketplace/marketplace-store";
import { Badge, Icon, StatusDot, toneOfHealth, type Tone } from "../core.observability/components";
import { CONTRIBUTION_KIND_LABELS, matchesQuery, type Health, type PluginRow } from "../core.observability/model";
import { revealInObservability } from "../core.observability/navigation";
import { usePluginRuntime } from "../core.observability/use-plugin-runtime";
import { categoryLabel, groupByCategory, groupLabel } from "./plugin-categories";

export const PLUGIN_MANAGER_EDITOR_ID = "core.plugins.editor";
export const PLUGIN_MANAGER_MIME_TYPE = "application/x-queryeer-plugin-manager";
export const PLUGIN_MANAGER_URI = "queryeer-plugins://managed";

export const corePluginsPlugin: Plugin = {
  manifest: {
    id: "core.plugins",
    name: "Plugin Manager",
    version: "0.1.0",
    kind: "core",
    dependencies: ["core.commands", "core.files", "core.menu"],
    description: "External plugin inventory and restart-based enablement controls"
  },
  activate: (context) => {
    context.layout.registerEditor({
      id: PLUGIN_MANAGER_EDITOR_ID,
      title: "Plugin Manager",
      order: 30,
      supportedMimeTypes: [PLUGIN_MANAGER_MIME_TYPE],
      render: () => (
        <PluginManagerEditor
          onShowInObservability={(pluginId) => {
            revealInObservability({ section: "plugins", pluginId });
            context.commands.executeCommand("core.observability.open").catch(() => undefined);
          }}
          showMessage={(options) => context.dialog.showMessage(options)}
        />
      )
    });

    context.commands.registerCommand({
      id: "core.plugins.open",
      title: "Open Plugin Manager",
      category: "Plugins",
      handler: async () => {
        await context.fileMediator.openFile(PLUGIN_MANAGER_URI, {
          mimeType: PLUGIN_MANAGER_MIME_TYPE,
          editorId: PLUGIN_MANAGER_EDITOR_ID
        });
      }
    });

    context.menu.registerMenuItem({
      id: "core.menu.tools.plugins",
      label: "Plugins",
      order: 24,
      parentId: "core.menu.tools",
      commandId: "core.plugins.open"
    });

    context.files.capabilities.registerCapabilities(PLUGIN_MANAGER_MIME_TYPE, ["viewable"]);
    context.files.capabilities.registerContentCategory(PLUGIN_MANAGER_MIME_TYPE, "binary");
    context.files.capabilities.registerLabel?.(PLUGIN_MANAGER_MIME_TYPE, "Plugin Manager");
  }
};

type InventoryState = {
  inventory: ManagedPluginInventory | null;
  loading: boolean;
  error: string | null;
  updatingPluginId: string | null;
  installing: boolean;
};

type Filter = "all" | "enabled" | "problems";

/** One plugin in the list: an installed one, or a developer folder. */
type ListItem = {
  key: string;
  id: string;
  name: string;
  version: string;
  description?: string;
  categories: PluginCategory[];
  origin: "bundled" | "installed" | "development";
  enabled: boolean;
  /** Problems are error and warning; a pending restart, safe mode or a state not known yet are inactive. */
  health: Health;
  label: string;
  /** Why it isn't healthy. */
  problem?: string;
  /** What else to know, such as a pending restart. */
  note?: string;
  managed?: ManagedPluginInventoryEntry;
  development?: DevelopmentPluginEntry;
  runtime?: PluginRow;
};

export type PluginManagerEditorProps = {
  /** Opens Observability on a plugin's runtime details. The link is hidden without it. */
  onShowInObservability?: (pluginId: string) => void;
  /** Asks the user, e.g. before installing an unverified ZIP: core.dialog's in-app dialog; the native one without it. */
  showMessage?: ShowMessage;
};

type ShowMessage = DialogExtension["showMessage"];

function nativeShowMessage(options: Parameters<ShowMessage>[0]): ReturnType<ShowMessage> {
  return window.appShell.showDialogMessage(options);
}

const ORIGIN_LABELS: Record<ListItem["origin"], string> = {
  bundled: "Bundled",
  installed: "Installed",
  development: "Development"
};

export function PluginManagerEditor({ onShowInObservability, showMessage = nativeShowMessage }: PluginManagerEditorProps = {}) {
  const [state, setState] = useState<InventoryState>({
    inventory: null,
    loading: true,
    error: null,
    updatingPluginId: null,
    installing: false
  });
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const { rows, runtime: runtimeData, backendStatus } = usePluginRuntime();
  const marketplace = useMarketplace();
  // A tab asked for (the update notification's Show Updates) applies once, to this Plugin Manager or the next one opened
  const [tab, setTab] = useState<PluginManagerTab>(() => marketplaceStore.takeTabRequest() ?? "installed");
  const tabRequestSeq = marketplace.tabRequest?.seq;
  useEffect(() => {
    const requested = marketplaceStore.takeTabRequest();
    if (requested) {
      setTab(requested);
    }
  }, [tabRequestSeq]);
  // The catalog read last, for the updates on the installed plugins; read again (at most hourly) on its own tabs
  useEffect(() => {
    if (tab === "installed") {
      void marketplaceStore.load();
    } else {
      void marketplaceStore.check(false);
    }
  }, [tab]);
  const updates = pluginsWithUpdates(marketplace.state);
  const updateOf = (pluginId: string): MarketplacePlugin | undefined => updates.find((plugin) => plugin.id === pluginId);
  const verificationOf = (pluginId: string): InstalledPluginVerification | undefined => marketplace.state?.catalog?.installed?.[pluginId];

  const loadInventory = async () => {
    setState((current) => ({ ...current, loading: true, error: null }));
    try {
      const inventory = await window.appShell.getPluginInventory();
      setState((current) => ({ ...current, inventory, loading: false, error: null, updatingPluginId: null, installing: false }));
    } catch (error) {
      setState((current) => ({ ...current, loading: false, installing: false, error: errorText(error) }));
    }
  };

  useEffect(() => {
    void loadInventory();
  }, []);

  /** Runs an action that changes the inventory, then reads it again; a refused action shows its reason, a cancelled one nothing. */
  const runAction = async (
    pluginId: string | null,
    action: () => Promise<{ accepted: boolean; reason?: string; cancelled?: boolean }>,
    refused: string
  ) => {
    setState((current) => ({ ...current, updatingPluginId: pluginId, installing: pluginId === null, error: null }));
    try {
      const result = await action();
      if (result.cancelled) {
        setState((current) => ({ ...current, updatingPluginId: null, installing: false }));
        return;
      }
      if (!result.accepted) {
        setState((current) => ({ ...current, updatingPluginId: null, installing: false, error: result.reason ?? refused }));
        return;
      }
      await loadInventory();
    } catch (error) {
      setState((current) => ({ ...current, updatingPluginId: null, installing: false, error: errorText(error) }));
    }
  };

  const handleToggle = (plugin: ManagedPluginInventoryEntry) =>
    runAction(plugin.id, () => window.appShell.setPluginEnabled({ pluginId: plugin.id, enabled: !plugin.enabled }), `Plugin '${plugin.id}' could not be updated`);

  const handleUninstall = (pluginId: string) =>
    runAction(pluginId, () => window.appShell.uninstallPlugin({ pluginId }), `Plugin '${pluginId}' could not be uninstalled`);

  const handleUpdate = (pluginId: string) =>
    runAction(pluginId, () => marketplaceStore.install(pluginId), `Plugin '${pluginId}' could not be updated`);

  const handleInstall = async () => {
    const selection = await window.appShell.showDialogOpen({
      title: "Install Plugin ZIP",
      filters: [{ name: "Plugin ZIP", extensions: ["zip"] }],
      multiSelections: false
    });
    const zipFilePath = selection.filePaths[0];
    if (selection.canceled || !zipFilePath) {
      return;
    }
    await runAction(null, () => installZipAfterConfirming(zipFilePath, showMessage), `Plugin ZIP could not be installed: ${zipFilePath}`);
  };

  const inventory = state.inventory;
  const backendKnown = backendStatus?.runtimeStatus != null;
  const safeMode = inventory?.safeMode === true;
  const items = useMemo(
    () => listItems(inventory, rows, { frontend: runtimeData !== null, backend: backendKnown, safeMode }),
    [inventory, rows, runtimeData, backendKnown, safeMode]
  );
  const counts = {
    all: items.length,
    enabled: items.filter((item) => item.enabled).length,
    problems: items.filter(isProblem).length
  };
  const visible = items.filter(
    (item) =>
      (filter === "all" || (filter === "enabled" ? item.enabled : isProblem(item))) &&
      matchesQuery(query, item.name, item.id, item.description, ...item.categories.map(categoryLabel))
  );
  const groups = groupByCategory(visible);
  // The selected plugin stays selected after an action, even when it no longer matches the filter
  const selected = items.find((item) => item.key === selectedKey) ?? groups[0]?.[1][0];
  const restartRequired = (inventory?.plugins ?? []).some((plugin) => plugin.restartRequired);

  return (
    <section className="plugin-manager-editor obs-tones">
      <header className="plugin-manager-header">
        <div>
          <h2>Plugins</h2>
          <p>Install, update, disable or remove plugins. Built-in plugins are always active and are not listed here.</p>
        </div>
        {tab === "installed" && (
          <div className="plugin-manager-header-actions">
            <button type="button" className="plugin-manager-button" onClick={() => void loadInventory()} disabled={state.loading}>
              Refresh
            </button>
            <button type="button" className="plugin-manager-button plugin-manager-button-primary" onClick={() => void handleInstall()} disabled={state.installing || state.loading}>
              {state.installing ? "Installing..." : "Install ZIP"}
            </button>
          </div>
        )}
      </header>

      {inventory?.safeMode && (
        <div className="plugin-manager-alert plugin-manager-alert-warning">
          Safe mode is active. External plugins are skipped until the app is restarted without safe mode.
        </div>
      )}
      {restartRequired && (
        <div className="plugin-manager-alert plugin-manager-alert-warning">Restart Queryeer to apply pending plugin changes.</div>
      )}

      {state.error && <div className="plugin-manager-alert plugin-manager-alert-error">{state.error}</div>}

      <div className="plugin-manager-tabs" role="tablist" aria-label="Plugin lists" onKeyDown={(event) => moveTab(event, tab, setTab)}>
        {(
          [
            ["installed", "Installed", items.length],
            ["updates", "Updates", updates.length],
            // The plugins that can be installed; the ones this Queryeer can't use are listed, but not counted
            ["available", "Available", pluginsNotInstalled(marketplace.state).filter((plugin) => plugin.available).length]
          ] as const
        ).map(([value, label, count]) => (
          <button
            key={value}
            id={`plugin-manager-tab-${value}`}
            type="button"
            role="tab"
            aria-selected={tab === value}
            aria-controls="plugin-manager-tabpanel"
            tabIndex={tab === value ? 0 : -1}
            className={`plugin-manager-tab${tab === value ? " active" : ""}`}
            onClick={() => setTab(value)}
          >
            {label} <span className="plugin-manager-count">{count}</span>
          </button>
        ))}
      </div>

      <div id="plugin-manager-tabpanel" className="plugin-manager-tabpanel" role="tabpanel" aria-labelledby={`plugin-manager-tab-${tab}`}>
        {tab === "updates" ? (
          <UpdatesView snapshot={marketplace} onInstalled={() => void loadInventory()} />
        ) : tab === "available" ? (
          <AvailableView snapshot={marketplace} onInstalled={() => void loadInventory()} />
        ) : (
          <>
            {state.loading && !inventory ? (
              <div className="plugin-manager-empty">Loading plugins...</div>
            ) : items.length === 0 ? (
              <div className="plugin-manager-empty">No plugins are installed.</div>
            ) : (
              <div className="plugin-manager-body">
                <nav className="plugin-manager-list-pane" aria-label="Plugins">
                  <input
                    type="search"
                    className="plugin-manager-search"
                    placeholder="Search plugins"
                    aria-label="Search plugins"
                    value={query}
                    onChange={(event) => setQuery(event.target.value)}
                  />
                  <div className="plugin-manager-filters" role="group" aria-label="Show">
                    {(["all", "enabled", "problems"] as const).map((value) => (
                      <button
                        key={value}
                        type="button"
                        className={`plugin-manager-filter${filter === value ? " active" : ""}`}
                        aria-pressed={filter === value}
                        onClick={() => setFilter(value)}
                      >
                        {value === "all" ? "All" : value === "enabled" ? "Enabled" : "Problems"} <span className="plugin-manager-count">{counts[value]}</span>
                      </button>
                    ))}
                  </div>
                  {groups.length === 0 ? (
                    <p className="plugin-manager-muted">No plugins match.</p>
                  ) : (
                    groups.map(([group, members]) => (
                      <section key={group} className="plugin-manager-group">
                        <h3>{groupLabel(group)}</h3>
                        <ul>
                          {members.map((item) => (
                            <li key={item.key}>
                              <button
                                type="button"
                                className={`plugin-manager-row${item.key === selected?.key ? " selected" : ""}`}
                                aria-current={item.key === selected?.key}
                                onClick={() => setSelectedKey(item.key)}
                              >
                                <StatusDot tone={toneOfHealth(item.health)} label={item.label} />
                                <span className="plugin-manager-row-name">{item.name}</span>
                                <span className="plugin-manager-row-version">{item.version}</span>
                                {item.managed && <VerificationMarker verification={verificationOf(item.id)} />}
                                {item.managed && updateOf(item.id) ? (
                                  <span className="plugin-manager-row-update" title={`Version ${updateOf(item.id)?.update?.version} is available`}>
                                    Update
                                  </span>
                                ) : (
                                  item.origin !== "installed" && <span className="plugin-manager-row-origin">{ORIGIN_LABELS[item.origin]}</span>
                                )}
                              </button>
                            </li>
                          ))}
                        </ul>
                      </section>
                    ))
                  )}
                </nav>
                {selected && (
                  <PluginDetails
                    item={selected}
                    inventory={inventory}
                    // Also while the Updates tab updates it
                    updating={selected.managed !== undefined && (state.updatingPluginId === selected.id || marketplace.installingIds.includes(selected.id))}
                    onToggle={(plugin) => void handleToggle(plugin)}
                    onUninstall={(pluginId) => void handleUninstall(pluginId)}
                    onShowInObservability={onShowInObservability}
                    update={selected.managed ? updateOf(selected.id) : undefined}
                    verification={selected.managed ? verificationOf(selected.id) : undefined}
                    onUpdate={(pluginId) => void handleUpdate(pluginId)}
                  />
                )}
              </div>
            )}
          </>
        )}
      </div>
    </section>
  );
}

function PluginDetails({
  item,
  inventory,
  updating,
  onToggle,
  onUninstall,
  onShowInObservability,
  update,
  onUpdate,
  verification
}: {
  item: ListItem;
  inventory: ManagedPluginInventory | null;
  updating: boolean;
  onToggle: (plugin: ManagedPluginInventoryEntry) => void;
  onUninstall: (pluginId: string) => void;
  onShowInObservability?: (pluginId: string) => void;
  /** The catalog's newer version of this installed plugin. */
  update?: MarketplacePlugin;
  onUpdate?: (pluginId: string) => void;
  /** How the installed plugin compares with the plugin catalog; unknown without a catalog or a recorded sha256. */
  verification?: InstalledPluginVerification;
}) {
  const plugin = item.managed;
  const runtime = item.runtime;
  const contributionCounts = countContributions(runtime);
  const hasFrontend = plugin?.hasFrontend ?? item.development?.hasFrontend ?? false;
  const hasBackend = plugin?.hasBackend ?? item.development?.hasBackend ?? false;

  return (
    <article className="plugin-manager-details" aria-label={`${item.name} details`}>
      <header className="plugin-manager-details-head">
        <div>
          <h3>
            {item.name} <span className="plugin-manager-details-version">{item.version}</span>
          </h3>
          <p className="plugin-manager-muted">{item.id}</p>
        </div>
        <Badge tone={toneOfHealth(item.health)}>{item.label}</Badge>
      </header>

      {item.description && <p className="plugin-manager-description">{item.description}</p>}

      <div className="plugin-manager-chips">
        {item.categories.length === 0 ? <Badge>{categoryLabel("other")}</Badge> : item.categories.map((category) => <Badge key={category} tone="info">{categoryLabel(category)}</Badge>)}
        <Badge>{ORIGIN_LABELS[item.origin]}</Badge>
        {verification && (
          <Badge tone={VERIFICATION_LABELS[verification.outcome].tone} title={VERIFICATION_LABELS[verification.outcome].title}>
            {VERIFICATION_LABELS[verification.outcome].label}
          </Badge>
        )}
        {plugin?.uninstallPending && <Badge tone="warning">Uninstall on restart</Badge>}
        {plugin?.restartRequired && <Badge tone="warning">Restart required</Badge>}
      </div>

      {item.problem && <p className="plugin-manager-problem">{item.problem}</p>}
      {item.note && <p className="plugin-manager-note">{item.note}</p>}
      {verification?.outcome === "mismatch" && (
        <p className="plugin-manager-problem">
          {verification.reason}. Uninstall it, then install it from the Available tab, to get the plugin catalog's version.
        </p>
      )}
      {verification?.outcome === "unverified" && (
        <p className="plugin-manager-note">Not verified by the plugin catalog: {lowerFirst(verification.reason ?? "it isn't in the plugin catalog")}. Keep it only if you trust where it came from.</p>
      )}

      {update?.update && plugin && !plugin.uninstallPending && (
        <div className="plugin-manager-update">
          <span>Version {update.update.version} is available.</span>
          {onUpdate && (
            <button type="button" className="plugin-manager-button plugin-manager-button-primary" onClick={() => onUpdate(item.id)} disabled={updating}>
              {updating ? "Updating..." : `Update to ${update.update.version}`}
            </button>
          )}
          {update.update.releaseNotesUrl && /^https:\/\//i.test(update.update.releaseNotesUrl) && (
            <button type="button" className="plugin-manager-button marketplace-text-link" onClick={() => void window.appShell.openExternal(update.update!.releaseNotesUrl!)}>
              Release notes
            </button>
          )}
        </div>
      )}

      <section className="plugin-manager-section">
        <h4>Runtime</h4>
        <dl className="plugin-manager-facts">
          {hasFrontend && <Fact label="Frontend" value={frontendState(item)} tone={frontendTone(item)} />}
          {hasBackend && <Fact label="Backend" value={backendState(item)} tone={backendTone(item)} />}
          {!hasFrontend && !hasBackend && <Fact label="Runtime" value="Nothing to load" tone="neutral" />}
        </dl>
      </section>

      {contributionCounts.length > 0 && (
        <section className="plugin-manager-section">
          <h4>Contributes</h4>
          <div className="plugin-manager-chips">
            {contributionCounts.map(([label, count]) => (
              <Badge key={label}>
                {label} <span className="plugin-manager-count">{count}</span>
              </Badge>
            ))}
          </div>
        </section>
      )}

      {runtime && runtime.dependencies.length > 0 && (
        <section className="plugin-manager-section">
          <h4>Depends on</h4>
          <div className="plugin-manager-chips">
            {runtime.dependencies.map((dependency) => <Badge key={dependency}>{dependency}</Badge>)}
          </div>
        </section>
      )}

      <div className="plugin-manager-actions">
        {plugin && (
          <button type="button" className="plugin-manager-button" onClick={() => onToggle(plugin)} disabled={plugin.status === "missing" || plugin.uninstallPending === true || updating}>
            {updating ? "Updating..." : plugin.enabled ? "Disable" : "Enable"}
          </button>
        )}
        {plugin && !plugin.uninstallPending && (
          <button type="button" className="plugin-manager-button" onClick={() => onUninstall(plugin.id)} disabled={updating}>
            Uninstall
          </button>
        )}
        {onShowInObservability && !item.development?.error && item.managed?.status !== "missing" && (
          <button type="button" className="plugin-manager-button plugin-manager-link" onClick={() => onShowInObservability(item.id)}>
            Show in Observability
          </button>
        )}
      </div>

      {item.origin === "development" && (
        <p className="plugin-manager-muted">
          Loaded in place from <code>QUERYEER_DEV_PLUGINS</code>; it replaces an installed plugin with the same id. After a rebuild, run{" "}
          <strong>Restart Backend and Reload</strong> (Tools → Dev, or the status bar).
        </p>
      )}

      <details className="plugin-manager-technical">
        <summary>
          <Icon name="chevron-right" className="plugin-manager-disclosure" />
          Technical details
        </summary>
        <dl className="plugin-manager-facts">
          <Fact label="Id" value={item.id} />
          <Fact label={item.development ? "Folder" : "Location"} value={plugin?.sourcePath ?? item.development?.sourcePath ?? ""} />
          {plugin?.installSourcePath && <Fact label="Installed from" value={plugin.installSourcePath} />}
          {plugin?.integrity && <Fact label="SHA-256" value={plugin.integrity.archiveHash} />}
          {plugin?.integrity?.installedAt && <Fact label="Installed at" value={new Date(plugin.integrity.installedAt).toLocaleString()} />}
          {runtime?.modulePath && <Fact label="Frontend module" value={runtime.modulePath} />}
          {inventory && <Fact label="Plugins folder" value={inventory.pluginsDir} />}
          {inventory && <Fact label="Inventory file" value={inventory.lockfilePath} />}
        </dl>
      </details>
    </article>
  );
}

function Fact({ label, value, tone }: { label: string; value: string; tone?: Tone }) {
  return (
    <div className="plugin-manager-fact">
      <dt>{label}</dt>
      <dd>
        {tone && <StatusDot tone={tone} />}
        {value}
      </dd>
    </div>
  );
}

/** What can be known about the running plugins: the frontend state is read at once, the backend's once it answers. */
export type RuntimeKnowledge = { frontend: boolean; backend: boolean; safeMode: boolean };

/** A plugin's state: its health (problems are error and warning only), a short label, and why. */
type Status = { health: Health; label: string; problem?: string; note?: string };

/**
 * The installed plugins and developer folders, joined with what the runtime observed for each. A plugin missing from
 * the runtime is a problem only once that half of the runtime is known: the backend's status can be missing while it
 * starts or restarts.
 */
export function listItems(
  inventory: ManagedPluginInventory | null,
  rows: readonly PluginRow[],
  known: RuntimeKnowledge = { frontend: true, backend: true, safeMode: false }
): ListItem[] {
  const runtimeOf = (id: string) => rows.find((row) => row.id === id);
  const developmentIds = new Set((inventory?.developmentPlugins ?? []).filter((plugin) => !plugin.error).map((plugin) => plugin.id));
  const development = (inventory?.developmentPlugins ?? []).map((plugin): ListItem => {
    const runtime = plugin.error ? undefined : runtimeOf(plugin.id);
    const status: Status = plugin.error
      ? { health: "error", label: "Not working", problem: plugin.error }
      : runningStatus(runtime, plugin, known);
    return {
      key: `development:${plugin.sourcePath}`,
      id: plugin.id,
      name: plugin.name,
      version: plugin.version,
      ...(plugin.description !== undefined ? { description: plugin.description } : {}),
      categories: plugin.categories ?? [],
      origin: "development",
      enabled: true,
      ...status,
      development: plugin,
      ...(runtime ? { runtime } : {})
    };
  });
  const installed = (inventory?.plugins ?? []).map((plugin): ListItem => {
    const replaced = developmentIds.has(plugin.id);
    const runtime = replaced ? undefined : runtimeOf(plugin.id);
    return {
      key: `installed:${plugin.id}`,
      id: plugin.id,
      name: plugin.name,
      version: plugin.version,
      ...(plugin.description !== undefined ? { description: plugin.description } : {}),
      categories: plugin.categories ?? [],
      origin: plugin.origin ?? "installed",
      enabled: plugin.enabled,
      ...installedStatus(plugin, runtime, replaced, known),
      managed: plugin,
      ...(runtime ? { runtime } : {})
    };
  });
  return [...development, ...installed];
}

function installedStatus(plugin: ManagedPluginInventoryEntry, runtime: PluginRow | undefined, replaced: boolean, known: RuntimeKnowledge): Status {
  if (plugin.status === "missing") {
    return { health: "error", label: "Not working", problem: plugin.lastError ?? "Its files are missing" };
  }
  if (plugin.status === "invalid") {
    return { health: "error", label: "Not working", problem: plugin.lastError ?? "It can't be loaded" };
  }
  if (plugin.uninstallPending) {
    return { health: "inactive", label: "Restart pending", note: "It is uninstalled on the next start." };
  }
  if (replaced) {
    return { health: "inactive", label: "Replaced", note: "A developer folder with the same id is loaded instead." };
  }
  if (known.safeMode) {
    return { health: "inactive", label: "Skipped", note: "Skipped in safe mode." };
  }
  if (plugin.restartRequired) {
    // Still as it was at the start until the restart
    return plugin.enabled
      ? { health: "inactive", label: "Restart pending", note: runtime ? "It was changed; the new version loads on the next start." : "It loads on the next start." }
      : { health: "inactive", label: "Restart pending", note: "Disabled; it stops on the next start." };
  }
  if (!plugin.enabled) {
    return { health: "inactive", label: "Disabled" };
  }
  return runningStatus(runtime, plugin, known);
}

/** An enabled plugin's state from what the runtime observed. */
function runningStatus(runtime: PluginRow | undefined, plugin: { hasFrontend: boolean; hasBackend: boolean }, known: RuntimeKnowledge): Status {
  if (!runtime) {
    const knowable = (!plugin.hasFrontend || known.frontend) && (!plugin.hasBackend || known.backend);
    return knowable
      ? { health: "warning", label: "Not loaded", problem: "It wasn't loaded in this session." }
      : { health: "inactive", label: "Checking", note: "Its state is read once the backend answers." };
  }
  if (plugin.hasBackend && !runtime.backend && !known.backend) {
    return { health: "inactive", label: "Checking", note: "Its state is read once the backend answers." };
  }
  const reasons = [runtime.frontend?.messages.join(" "), runtime.backend?.reason].filter((reason) => reason);
  const label = { ok: "Running", warning: "Needs attention", error: "Not working", inactive: "Not running" }[runtime.health];
  return { health: runtime.health, label, ...(runtime.health !== "ok" && reasons.length > 0 ? { problem: reasons.join(" ") } : {}) };
}

function isProblem(item: ListItem): boolean {
  return item.health === "error" || item.health === "warning";
}

function frontendState(item: ListItem): string {
  const frontend = item.runtime?.frontend;
  if (!frontend) {
    return "Not loaded";
  }
  return { active: "Loaded", warning: "Loaded with warnings", skipped: "Skipped", failed: "Failed", "not-loaded": "Not loaded" }[frontend.state];
}

function frontendTone(item: ListItem): Tone {
  const state = item.runtime?.frontend?.state;
  return state === "active" ? "ok" : state === "warning" ? "warning" : state === "failed" ? "error" : "neutral";
}

const BACKEND_STATES: Record<string, { label: string; tone: Tone }> = {
  activated: { label: "Running", tone: "ok" },
  loaded: { label: "Loaded", tone: "ok" },
  skipped: { label: "Skipped", tone: "warning" },
  failed: { label: "Failed", tone: "error" },
  deactivated: { label: "Stopped", tone: "neutral" }
};

function backendState(item: ListItem): string {
  const backend = item.runtime?.backend;
  if (!backend) {
    return "Not loaded";
  }
  const label = BACKEND_STATES[backend.state]?.label ?? backend.state;
  return backend.reason ? `${label}: ${backend.reason}` : label;
}

function backendTone(item: ListItem): Tone {
  const state = item.runtime?.backend?.state;
  return state ? BACKEND_STATES[state]?.tone ?? "neutral" : "neutral";
}

/** The plugin's contributions by kind, as label and count, largest first. */
function countContributions(runtime: PluginRow | undefined): [string, number][] {
  const counts = new Map<string, number>();
  for (const contribution of runtime?.contributions ?? []) {
    const label = CONTRIBUTION_KIND_LABELS[contribution.kind];
    counts.set(label, (counts.get(label) ?? 0) + 1);
  }
  return [...counts.entries()].sort(([leftLabel, left], [rightLabel, right]) => right - left || leftLabel.localeCompare(rightLabel));
}

/**
 * Installs a ZIP the user picked. The main process compares it with the signed plugin catalog: a verified one installs,
 * a changed one is refused, and an unverified one (not in the catalog, or the catalog can't be read) installs only once
 * the user confirms, having seen its id, version and sha256, and only while the file still has that sha256.
 */
export async function installZipAfterConfirming(
  zipFilePath: string,
  showMessage: ShowMessage = nativeShowMessage
): Promise<ManagedPluginInstallResult & { cancelled?: boolean }> {
  const result = await window.appShell.installPluginFromZip({ zipFilePath });
  const verification = result.verification;
  if (!result.confirmationRequired || !verification) {
    return result;
  }
  const answer = await showMessage({
    title: "Unverified source",
    message: `${verification.pluginId} ${verification.version} isn't verified by the plugin catalog. Install it only if you trust where it came from.`,
    severity: "warning",
    detail: `${(verification.reason ?? "It isn't in the plugin catalog").replace(/\.$/, "")}.\n\nSHA-256: ${verification.sha256}`,
    // Cancel first: the default button, which Enter picks
    options: [
      { label: "Cancel", value: "cancel" },
      { label: "Install", value: "install" }
    ]
  });
  if (answer.action !== "install") {
    return { ...result, cancelled: true };
  }
  // The file the user saw: a file replaced since is refused, not installed
  return window.appShell.installPluginFromZip({ zipFilePath, confirmedSha256: verification.sha256 });
}

const VERIFICATION_LABELS: Record<InstalledPluginVerification["outcome"], { label: string; tone: Tone; title: string }> = {
  verified: { label: "Verified", tone: "ok", title: "Installed from the file the signed plugin catalog lists" },
  unverified: { label: "Unverified", tone: "warning", title: "Not in the signed plugin catalog" },
  mismatch: { label: "Changed", tone: "error", title: "Not the file the signed plugin catalog lists for this version" }
};

function lowerFirst(text: string): string {
  return text.charAt(0).toLowerCase() + text.slice(1);
}

/** In the list, only a plugin that isn't verified is marked; a verified one is the normal case. */
function VerificationMarker({ verification }: { verification?: InstalledPluginVerification }) {
  if (!verification || verification.outcome === "verified") {
    return null;
  }
  const { label } = VERIFICATION_LABELS[verification.outcome];
  return (
    <span className={`plugin-manager-row-verification ${verification.outcome}`} title={verification.reason}>
      {label}
    </span>
  );
}

const TABS: readonly PluginManagerTab[] = ["installed", "updates", "available"];

/** Arrow keys, Home and End move between the tabs, as in a tab list; only the selected tab is a Tab stop. */
function moveTab(event: KeyboardEvent<HTMLElement>, current: PluginManagerTab, select: (tab: PluginManagerTab) => void): void {
  const index = TABS.indexOf(current);
  const next =
    event.key === "ArrowRight" ? TABS[(index + 1) % TABS.length]
    : event.key === "ArrowLeft" ? TABS[(index + TABS.length - 1) % TABS.length]
    : event.key === "Home" ? TABS[0]
    : event.key === "End" ? TABS[TABS.length - 1]
    : undefined;
  if (!next) {
    return;
  }
  event.preventDefault();
  select(next);
  event.currentTarget.querySelector<HTMLElement>(`#plugin-manager-tab-${next}`)?.focus();
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
