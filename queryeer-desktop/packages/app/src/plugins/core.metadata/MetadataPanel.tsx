import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import type { MetadataCacheChangedNotification, MetadataCacheEntry } from "@queryeer/api/backend/Types";
import type { MetadataLevelStatus } from "@queryeer/api/plugin/MetadataCache";
import { onAnyMetadataCacheChange } from "../../core/plugin-runtime/plugin-metadata-cache";
import {
  applyChange,
  entryKey,
  failedLevelCount,
  failingConnectionCount,
  formatDiskSize,
  formatPath,
  formatRelative,
  groupEntries,
  levelKey,
  selectedGroup,
  STATE_LABELS,
  totalDiskBytes,
  usageLabel,
  type MetadataPluginGroup
} from "./metadata-panel-model";

type MetadataCacheMethod = "metadataCache.list" | "metadataCache.refresh" | "metadataCache.clear" | "metadataCache.setPaused";

/** Calls a `metadataCache.*` method; rejects with the backend's message. */
async function request<T>(method: MetadataCacheMethod, params: unknown): Promise<T> {
  const response = await window.appShell.requestMetadataCache(method, params);
  if (response.error) {
    throw new Error(response.error.message);
  }
  return response.result as T;
}

const RELOAD_DEBOUNCE_MS = 400;

/**
 * The Metadata panel: every plugin's metadata cache, a tab per plugin, its connections collapsed to one row each and
 * expanded to their crawled levels. Refresh, Clear and Pause per connection; Refresh per level. Caches of inactive or
 * uninstalled plugins only allow Clear. Updates live from `metadataCache.changed`.
 */
export function MetadataPanel() {
  const [entries, setEntries] = useState<MetadataCacheEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [failuresOnly, setFailuresOnly] = useState(false);
  const [pluginId, setPluginId] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const [now, setNow] = useState(() => Date.now());
  const reloadTimer = useRef<number | undefined>(undefined);
  const mounted = useRef(true);
  // The entries as last set, so a change is applied to them right away, outside React's updater
  const entriesRef = useRef<MetadataCacheEntry[]>([]);
  // Only the latest list request's answer is used
  const loadGeneration = useRef(0);
  // Changes heard while the latest list request runs: replayed onto its answer, which may be older than them
  const changesDuringLoad = useRef<MetadataCacheChangedNotification[]>([]);
  const loadInFlight = useRef(false);

  const setAllEntries = useCallback((next: MetadataCacheEntry[]) => {
    entriesRef.current = next;
    setEntries(next);
  }, []);

  const scheduleReloadRef = useRef<() => void>(() => undefined);

  const load = useCallback(async () => {
    const generation = ++loadGeneration.current;
    changesDuringLoad.current = [];
    loadInFlight.current = true;
    try {
      const list = await request<MetadataCacheEntry[]>("metadataCache.list", {});
      if (!mounted.current || generation !== loadGeneration.current) {
        return;
      }
      let next: MetadataCacheEntry[] = list ?? [];
      let reload = false;
      for (const change of changesDuringLoad.current) {
        const applied = applyChange(next, change);
        if (applied === null) {
          reload = true;
        } else {
          next = applied;
        }
      }
      changesDuringLoad.current = [];
      setAllEntries(next);
      setError(null);
      if (reload) {
        scheduleReloadRef.current();
      }
    } catch (e) {
      if (mounted.current && generation === loadGeneration.current) {
        setError(e instanceof Error ? e.message : String(e));
      }
    } finally {
      if (generation === loadGeneration.current) {
        loadInFlight.current = false;
        changesDuringLoad.current = [];
      }
      if (mounted.current && generation === loadGeneration.current) {
        setLoading(false);
        setNow(Date.now());
      }
    }
  }, [setAllEntries]);

  const scheduleReload = useCallback(() => {
    if (!mounted.current) {
      return;
    }
    window.clearTimeout(reloadTimer.current);
    reloadTimer.current = window.setTimeout(() => void load(), RELOAD_DEBOUNCE_MS);
  }, [load]);
  scheduleReloadRef.current = scheduleReload;

  useEffect(() => {
    mounted.current = true;
    void load();
    const off = onAnyMetadataCacheChange((change) => {
      if (loadInFlight.current) {
        changesDuringLoad.current.push(change);
      }
      const next = applyChange(entriesRef.current, change);
      if (next === null) {
        scheduleReload();
      } else {
        setAllEntries(next);
      }
      setNow(Date.now());
    });
    // Relative times move on
    const clock = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => {
      mounted.current = false;
      off();
      window.clearInterval(clock);
      window.clearTimeout(reloadTimer.current);
    };
  }, [load, scheduleReload, setAllEntries]);

  const run = useCallback(
    async (method: MetadataCacheMethod, params: unknown) => {
      setActionError(null);
      try {
        await request(method, params);
      } catch (e) {
        if (mounted.current) {
          setActionError(e instanceof Error ? e.message : String(e));
        }
      }
      // A no-op once unmounted
      scheduleReload();
    },
    [scheduleReload]
  );

  // The tabs list every plugin with a cache; Failures only narrows the selected tab's connections, not the tabs
  const tabs = useMemo(() => groupEntries(entries, { failuresOnly: false }), [entries]);
  const tab = selectedGroup(tabs, pluginId);
  const shown = useMemo(() => {
    if (tab === undefined || !failuresOnly) {
      return tab;
    }
    return groupEntries(
      entries.filter((entry) => entry.pluginId === tab.pluginId),
      { failuresOnly: true }
    )[0];
  }, [entries, tab, failuresOnly]);
  const activeConnections = useMemo(() => (tab === undefined ? [] : tab.connections.filter((entry) => entry.active)), [tab]);

  // Keep the tab shown, so a plugin added or reordered doesn't switch tabs; only a gone plugin moves the selection
  useEffect(() => {
    if (tab !== undefined && tab.pluginId !== pluginId) {
      setPluginId(tab.pluginId);
    }
  }, [tab, pluginId]);

  const toggle = useCallback((key: string) => {
    setExpanded((current) => {
      const next = new Set(current);
      if (next.has(key)) {
        next.delete(key);
      } else {
        next.add(key);
      }
      return next;
    });
  }, []);

  const tabId = (index: number) => `metadata-panel-tab-${index}`;
  const moveTab = (event: KeyboardEvent<HTMLElement>) => {
    const index = tab === undefined ? -1 : tabs.indexOf(tab);
    const next =
      event.key === "ArrowRight" ? (index + 1) % tabs.length
      : event.key === "ArrowLeft" ? (index + tabs.length - 1) % tabs.length
      : event.key === "Home" ? 0
      : event.key === "End" ? tabs.length - 1
      : -1;
    if (next < 0 || tabs.length === 0) {
      return;
    }
    event.preventDefault();
    setPluginId(tabs[next]!.pluginId);
    event.currentTarget.querySelector<HTMLElement>(`#${tabId(next)}`)?.focus();
  };

  return (
    <div className="metadata-panel">
      <div className="metadata-panel__toolbar">
        <div className="metadata-panel__tabs" role="tablist" aria-label="Plugins with a metadata cache" onKeyDown={moveTab}>
          {tabs.map((group, index) => (
            <PluginTab key={group.pluginId} id={tabId(index)} group={group} selected={group === tab} onSelect={() => setPluginId(group.pluginId)} />
          ))}
        </div>
        <span className="metadata-panel__spacer" />
        {tab === undefined ? null : (
          <span className="metadata-panel__disk" title={`Every plugin's metadata cache together: ${formatDiskSize(totalDiskBytes(entries))} on disk`}>
            {formatDiskSize(totalDiskBytes(tab.connections))} on disk
          </span>
        )}
        <label className="metadata-panel__toggle">
          <input type="checkbox" checked={failuresOnly} onChange={(event) => setFailuresOnly(event.target.checked)} />
          Failures only
        </label>
        <button
          type="button"
          className="metadata-panel__button"
          disabled={activeConnections.length === 0}
          title={tab === undefined ? undefined : `Crawl the root and used levels of every ${tab.pluginTitle} connection now`}
          onClick={() => {
            for (const entry of activeConnections) {
              void run("metadataCache.refresh", { pluginId: entry.pluginId, connectionId: entry.connectionId });
            }
          }}
        >
          <span className="codicon codicon-refresh" /> Refresh all
        </button>
        <button type="button" className="metadata-panel__button" title="Reload this list" onClick={() => void load()}>
          <span className="codicon codicon-list-flat" /> Reload
        </button>
      </div>
      {actionError !== null ? <div className="metadata-panel__error">{actionError}</div> : null}
      {loading && entries.length === 0 ? (
        <div className="metadata-panel__empty">Loading metadata caches…</div>
      ) : error !== null && entries.length === 0 ? (
        <div className="metadata-panel__error">{error}</div>
      ) : tab === undefined ? (
        <div className="metadata-panel__empty">No metadata caches. Plugins that cache metadata, such as MongoDB, list their connections here.</div>
      ) : (
        <div
          className="metadata-panel__body"
          role="tabpanel"
          aria-labelledby={tabId(tabs.indexOf(tab))}
        >
          {tab.active ? null : (
            <div className="metadata-panel__note">
              {tab.installed ? `${tab.pluginTitle} isn't active` : "This cache's plugin isn't installed"}: its cache is kept until you clear it.
            </div>
          )}
          {shown === undefined ? (
            <div className="metadata-panel__empty">No {tab.pluginTitle} connection has a failed level.</div>
          ) : (
            <table className="metadata-panel__table">
              <thead>
                <tr>
                  <th>Connection / level</th>
                  <th>State</th>
                  <th>Nodes</th>
                  <th>On disk</th>
                  <th>Last success</th>
                  <th>Next due</th>
                  <th>Failures</th>
                  <th>Usage</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {shown.connections.map((filtered) => {
                  const key = entryKey(filtered);
                  // The connection's row sums up all its levels; Failures only narrows the level rows
                  const entry = tab.connections.find((connection) => entryKey(connection) === key) ?? filtered;
                  return (
                    <ConnectionRows
                      key={key}
                      entry={entry}
                      levels={filtered.levels}
                      // Failures only shows the failed levels, so they're open
                      isExpanded={failuresOnly || expanded.has(key)}
                      canCollapse={!failuresOnly}
                      now={now}
                      onToggle={() => toggle(key)}
                      onRun={run}
                    />
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
      )}
    </div>
  );
}

type PluginTabProps = {
  id: string;
  group: MetadataPluginGroup;
  selected: boolean;
  onSelect: () => void;
};

function PluginTab({ id, group, selected, onSelect }: PluginTabProps) {
  const failing = failingConnectionCount(group);
  const status = group.active ? "" : group.installed ? " (inactive)" : " (not installed)";
  return (
    <button
      id={id}
      type="button"
      role="tab"
      aria-selected={selected}
      tabIndex={selected ? 0 : -1}
      className={`metadata-panel__tab${selected ? " metadata-panel__tab--selected" : ""}${group.active ? "" : " metadata-panel__tab--inactive"}`}
      title={`${group.pluginTitle}${status}: ${group.connections.length} connection${group.connections.length === 1 ? "" : "s"}${failing > 0 ? `, ${failing} failing` : ""}`}
      onClick={onSelect}
    >
      {group.pluginTitle}
      <span className="metadata-panel__count">{group.connections.length}</span>
      {failing > 0 ? <span className="metadata-panel__count metadata-panel__count--failing">{failing}</span> : null}
    </button>
  );
}

type ConnectionRowsProps = {
  entry: MetadataCacheEntry;
  /** The level rows shown when expanded: all of the entry's levels, or only the failed ones. */
  levels: readonly MetadataLevelStatus[];
  isExpanded: boolean;
  canCollapse: boolean;
  now: number;
  onToggle: () => void;
  onRun: (method: MetadataCacheMethod, params: unknown) => Promise<void>;
};

function ConnectionRows({ entry, levels, isExpanded, canCollapse, now, onToggle, onRun }: ConnectionRowsProps) {
  const target = { pluginId: entry.pluginId, connectionId: entry.connectionId };
  const root = entry.levels.find((level) => level.path.length === 0);
  const crawling = entry.levels.some((level) => level.state === "crawling");
  const failed = failedLevelCount(entry);
  return (
    <>
      <tr className={`metadata-panel__connection${entry.active ? "" : " metadata-panel__connection--inactive"}`}>
        <td>
          <button
            type="button"
            className="metadata-panel__twisty"
            onClick={onToggle}
            disabled={!canCollapse}
            aria-expanded={isExpanded}
            title={isExpanded ? "Hide the levels" : `Show the ${entry.levels.length} crawled level${entry.levels.length === 1 ? "" : "s"}`}
          >
            <span className={`codicon codicon-chevron-${isExpanded ? "down" : "right"}`} />
          </button>
          {entry.connectionTitle}
          {entry.paused ? <span className="metadata-panel__badge">paused</span> : null}
          {entry.notResponding ? <span className="metadata-panel__badge metadata-panel__badge--warning">not responding</span> : null}
          {failed > 0 && !isExpanded ? <span className="metadata-panel__badge metadata-panel__badge--error">{failed} failed</span> : null}
        </td>
        <td>{crawling ? <span className="codicon codicon-loading codicon-modifier-spin" title="Crawling" /> : null}</td>
        <td>{root ? root.nodeCount.toLocaleString() : "–"}</td>
        <td title={`${entry.diskBytes.toLocaleString()} bytes`}>{formatDiskSize(entry.diskBytes)}</td>
        <td>{formatRelative(root?.lastSuccessAt ?? null, now)}</td>
        <td />
        <td />
        <td />
        <td className="metadata-panel__actions">
          {entry.active ? (
            <>
              <button type="button" className="metadata-panel__button" disabled={crawling} title="Crawl the root and every used level now" onClick={() => void onRun("metadataCache.refresh", target)}>
                Refresh
              </button>
              <button
                type="button"
                className="metadata-panel__button"
                title={entry.paused ? "Resume background crawls" : "Pause background crawls; explicit refreshes still run"}
                onClick={() => void onRun("metadataCache.setPaused", { ...target, paused: !entry.paused })}
              >
                {entry.paused ? "Resume" : "Pause"}
              </button>
            </>
          ) : null}
          <button type="button" className="metadata-panel__button" title="Delete this connection's cache; it is crawled again" onClick={() => void onRun("metadataCache.clear", target)}>
            Clear
          </button>
        </td>
      </tr>
      {isExpanded ? levels.map((level) => <LevelRow key={levelKey(level.path)} entry={entry} level={level} now={now} onRun={onRun} />) : null}
    </>
  );
}

/** A level's usage with the colored dot the JDBC schema cache panel had. */
function UsageCell({ score }: { score: number }) {
  const label = usageLabel(score);
  if (label === "–") {
    return <>{label}</>;
  }
  return (
    <span title={`Usage score ${score.toFixed(2)}`}>
      <span className={`metadata-panel__usage metadata-panel__usage--${label}`} aria-hidden="true" />
      {label}
    </span>
  );
}

type LevelRowProps = {
  entry: MetadataCacheEntry;
  level: MetadataLevelStatus;
  now: number;
  onRun: (method: MetadataCacheMethod, params: unknown) => Promise<void>;
};

function LevelRow({ entry, level, now, onRun }: LevelRowProps) {
  const crawling = level.state === "crawling";
  return (
    <>
      <tr className="metadata-panel__level">
        <td className="metadata-panel__path">{formatPath(level.path)}</td>
        <td>
          <span className={`metadata-panel__state metadata-panel__state--${level.state}`}>
            {crawling ? <span className="codicon codicon-loading codicon-modifier-spin" /> : null}
            {STATE_LABELS[level.state]}
          </span>
        </td>
        <td>
          {level.nodeCount.toLocaleString()}
          {level.truncated ? <span className="metadata-panel__badge metadata-panel__badge--warning">cut off at {level.nodeCount.toLocaleString()} nodes</span> : null}
        </td>
        <td />
        <td title={level.lastSuccessAt ?? undefined}>{formatRelative(level.lastSuccessAt, now)}</td>
        <td title={level.nextDueAt ?? undefined}>{entry.paused ? "–" : formatRelative(level.nextDueAt, now)}</td>
        <td className={level.consecutiveFailures > 0 ? "metadata-panel__failures" : undefined}>{level.consecutiveFailures > 0 ? level.consecutiveFailures : "–"}</td>
        <td>{level.path.length === 0 ? "–" : <UsageCell score={level.usageScore} />}</td>
        <td className="metadata-panel__actions">
          {entry.active ? (
            <button
              type="button"
              className="metadata-panel__button"
              disabled={crawling}
              title="Crawl this level now"
              onClick={() => void onRun("metadataCache.refresh", { pluginId: entry.pluginId, connectionId: entry.connectionId, path: level.path })}
            >
              Refresh
            </button>
          ) : null}
        </td>
      </tr>
      {level.lastError !== null && level.consecutiveFailures > 0 ? (
        <tr className="metadata-panel__error-row">
          <td colSpan={9}>
            <span className="codicon codicon-error" /> {level.lastError}
            {level.lastAttemptAt !== null ? <span className="metadata-panel__muted"> ({formatRelative(level.lastAttemptAt, now)})</span> : null}
          </td>
        </tr>
      ) : null}
    </>
  );
}
