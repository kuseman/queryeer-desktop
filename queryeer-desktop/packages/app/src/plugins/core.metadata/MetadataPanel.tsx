import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { MetadataCacheChangedNotification, MetadataCacheEntry } from "@queryeer/api/backend/Types";
import type { MetadataLevelStatus } from "@queryeer/api/plugin/MetadataCache";
import { onAnyMetadataCacheChange } from "../../core/plugin-runtime/plugin-metadata-cache";
import {
  applyChange,
  entryKey,
  formatPath,
  formatRelative,
  groupEntries,
  levelKey,
  STATE_LABELS,
  usageLabel,
  type MetadataPanelFilter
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
 * The Metadata panel: every plugin's metadata cache, by plugin and connection, with each crawled level. Refresh, Clear
 * and Pause per connection; Refresh per level. Caches of inactive or uninstalled plugins only allow Clear. Updates live
 * from `metadataCache.changed`.
 */
export function MetadataPanel() {
  const [entries, setEntries] = useState<MetadataCacheEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [filter, setFilter] = useState<MetadataPanelFilter>({ text: "", failuresOnly: false });
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());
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

  const groups = useMemo(() => groupEntries(entries, filter), [entries, filter]);
  const activeEntries = useMemo(() => entries.filter((entry) => entry.active), [entries]);

  const toggle = useCallback((key: string) => {
    setCollapsed((current) => {
      const next = new Set(current);
      if (next.has(key)) {
        next.delete(key);
      } else {
        next.add(key);
      }
      return next;
    });
  }, []);

  return (
    <div className="metadata-panel">
      <div className="metadata-panel__toolbar">
        <input
          className="metadata-panel__filter"
          type="search"
          placeholder="Filter by plugin, connection or path"
          value={filter.text}
          onChange={(event) => setFilter((current) => ({ ...current, text: event.target.value }))}
        />
        <label className="metadata-panel__toggle">
          <input
            type="checkbox"
            checked={filter.failuresOnly}
            onChange={(event) => setFilter((current) => ({ ...current, failuresOnly: event.target.checked }))}
          />
          Failures only
        </label>
        <span className="metadata-panel__spacer" />
        <button
          type="button"
          className="metadata-panel__button"
          disabled={activeEntries.length === 0}
          title="Crawl every connection's root and used levels now"
          onClick={() => {
            for (const entry of activeEntries) {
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
      ) : groups.length === 0 ? (
        <div className="metadata-panel__empty">
          {entries.length === 0 ? "No metadata caches. Plugins that cache metadata, such as MongoDB, list their connections here." : "Nothing matches the filter."}
        </div>
      ) : (
        <div className="metadata-panel__body">
          <table className="metadata-panel__table">
            <thead>
              <tr>
                <th>Connection / level</th>
                <th>State</th>
                <th>Nodes</th>
                <th>Last success</th>
                <th>Next due</th>
                <th>Failures</th>
                <th>Usage</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {groups.map((group) => (
                <PluginRows
                  key={group.pluginId}
                  group={group}
                  collapsed={collapsed}
                  now={now}
                  onToggle={toggle}
                  onRun={run}
                />
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

type PluginRowsProps = {
  group: ReturnType<typeof groupEntries>[number];
  collapsed: ReadonlySet<string>;
  now: number;
  onToggle: (key: string) => void;
  onRun: (method: MetadataCacheMethod, params: unknown) => Promise<void>;
};

function PluginRows({ group, collapsed, now, onToggle, onRun }: PluginRowsProps) {
  const status = group.active ? null : group.installed ? "inactive" : "unknown plugin";
  return (
    <>
      <tr className={`metadata-panel__plugin${group.active ? "" : " metadata-panel__plugin--inactive"}`}>
        <td colSpan={8}>
          {group.pluginTitle}
          {status !== null ? <span className="metadata-panel__badge">{status}</span> : null}
        </td>
      </tr>
      {group.connections.map((entry) => {
        const key = entryKey(entry);
        const isCollapsed = collapsed.has(key);
        const root = entry.levels.find((level) => level.path.length === 0);
        const crawling = entry.levels.some((level) => level.state === "crawling");
        return (
          <ConnectionRows
            key={key}
            entry={entry}
            root={root}
            crawling={crawling}
            isCollapsed={isCollapsed}
            now={now}
            onToggle={() => onToggle(key)}
            onRun={onRun}
          />
        );
      })}
    </>
  );
}

type ConnectionRowsProps = {
  entry: MetadataCacheEntry;
  root: MetadataLevelStatus | undefined;
  crawling: boolean;
  isCollapsed: boolean;
  now: number;
  onToggle: () => void;
  onRun: (method: MetadataCacheMethod, params: unknown) => Promise<void>;
};

function ConnectionRows({ entry, root, crawling, isCollapsed, now, onToggle, onRun }: ConnectionRowsProps) {
  const target = { pluginId: entry.pluginId, connectionId: entry.connectionId };
  return (
    <>
      <tr className={`metadata-panel__connection${entry.active ? "" : " metadata-panel__connection--inactive"}`}>
        <td>
          <button type="button" className="metadata-panel__twisty" onClick={onToggle} aria-expanded={!isCollapsed} title={isCollapsed ? "Expand" : "Collapse"}>
            <span className={`codicon codicon-chevron-${isCollapsed ? "right" : "down"}`} />
          </button>
          {entry.connectionTitle}
          {entry.paused ? <span className="metadata-panel__badge">paused</span> : null}
          {entry.notResponding ? <span className="metadata-panel__badge metadata-panel__badge--warning">not responding</span> : null}
        </td>
        <td>{crawling ? <span className="codicon codicon-loading codicon-modifier-spin" title="Crawling" /> : null}</td>
        <td>{root ? root.nodeCount.toLocaleString() : "–"}</td>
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
      {isCollapsed
        ? null
        : entry.levels.map((level) => <LevelRow key={levelKey(level.path)} entry={entry} level={level} now={now} onRun={onRun} />)}
    </>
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
        <td title={level.lastSuccessAt ?? undefined}>{formatRelative(level.lastSuccessAt, now)}</td>
        <td title={level.nextDueAt ?? undefined}>{entry.paused ? "–" : formatRelative(level.nextDueAt, now)}</td>
        <td className={level.consecutiveFailures > 0 ? "metadata-panel__failures" : undefined}>{level.consecutiveFailures > 0 ? level.consecutiveFailures : "–"}</td>
        <td>{level.path.length === 0 ? "–" : usageLabel(level.usageScore)}</td>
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
          <td colSpan={8}>
            <span className="codicon codicon-error" /> {level.lastError}
            {level.lastAttemptAt !== null ? <span className="metadata-panel__muted"> ({formatRelative(level.lastAttemptAt, now)})</span> : null}
          </td>
        </tr>
      ) : null}
    </>
  );
}
