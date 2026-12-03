import { useCallback, useEffect, useRef, useState } from "react";
import type { PluginContext } from "@queryeer/api/plugin/Plugin";
import {
  METADATA_ACTIONS,
  METADATA_CRAWL_WAIT_MS,
  type MetadataChangeEvent,
  type MetadataFindPayload,
  type MetadataLevelStatus,
  type MetadataMatch,
  type MetadataNode,
  type MetadataSnapshot,
  type MetadataSnapshotPayload,
  type MetadataStatusPayload
} from "@queryeer/api/plugin/MetadataCache";
import metadataExampleStyles from "./metadata-example.css";

const STYLE_ID = "example-metadata-cache-styles";

export function injectMetadataExampleStyles(): void {
  if (document.getElementById(STYLE_ID)) return;
  const style = document.createElement("style");
  style.id = STYLE_ID;
  style.textContent = metadataExampleStyles;
  document.head.appendChild(style);
}

/** A loaded level: its nodes, or why it couldn't be read. */
type Level = { nodes: MetadataNode[]; status: MetadataLevelStatus | null; error?: string };

const key = (path: readonly string[]) => JSON.stringify(path);

/**
 * Shows how a plugin's frontend uses its metadata cache:
 * - `metadata.status` for the connections and their state,
 * - `metadata.snapshot` with `crawlIfMissing` to show a level, crawling it the first time (an expand),
 * - `metadata.find` to search the stored nodes by name,
 * - `context.metadataCache.onChanged` to reload what's shown when a crawl changed it.
 */
export function MetadataExamplePanel({ context }: { context: PluginContext }) {
  const [connections, setConnections] = useState<string[]>([]);
  const [connectionId, setConnectionId] = useState<string>("");
  const [levels, setLevels] = useState<Map<string, Level>>(new Map());
  const [search, setSearch] = useState("");
  const [matches, setMatches] = useState<MetadataMatch[]>([]);
  const [events, setEvents] = useState<MetadataChangeEvent[]>([]);
  // The levels shown, so a change event knows what to reload
  const shown = useRef<Set<string>>(new Set());
  // An answer for a connection no longer selected (a slow crawl) is dropped
  const selected = useRef(connectionId);
  selected.current = connectionId;

  const loadConnections = useCallback(async () => {
    try {
      const statuses = await context.backend.invoke<MetadataLevelStatus[]>(METADATA_ACTIONS.status, {} satisfies MetadataStatusPayload);
      const ids = [...new Set(statuses.map((status) => status.connectionId))].sort();
      setConnections(ids);
      setConnectionId((current) => (current !== "" && ids.includes(current) ? current : (ids[0] ?? "")));
    } catch {
      setConnections([]);
    }
  }, [context]);

  const loadLevel = useCallback(
    async (connection: string, path: string[]) => {
      shown.current.add(key(path));
      try {
        // Depth 2 for the root (databases and their collections), 3 for a collection (fields and their nested fields)
        const payload: MetadataSnapshotPayload = { connectionId: connection, path, depth: path.length === 0 ? 2 : 3, crawlIfMissing: true };
        const snapshot = await context.backend.invoke<MetadataSnapshot | undefined>(METADATA_ACTIONS.snapshot, payload, { timeoutMs: METADATA_CRAWL_WAIT_MS });
        if (selected.current !== connection) return;
        const level: Level = snapshot ? { nodes: snapshot.nodes, status: snapshot.status } : { nodes: [], status: null };
        setLevels((current) => new Map(current).set(key(path), level));
      } catch (error) {
        if (selected.current !== connection) return;
        setLevels((current) => new Map(current).set(key(path), { nodes: [], status: null, error: (error as Error).message }));
      }
    },
    [context]
  );

  useEffect(() => {
    void loadConnections();
  }, [loadConnections]);

  // Another connection: start over from its root
  useEffect(() => {
    shown.current = new Set();
    setLevels(new Map());
    setMatches([]);
    if (connectionId !== "") {
      void loadLevel(connectionId, []);
    }
  }, [connectionId, loadLevel]);

  // A crawl changed nodes at or above a shown level: read that level again
  useEffect(() => {
    const subscription = context.metadataCache.onChanged((event) => {
      setEvents((current) => [event, ...current].slice(0, 10));
      if (event.connectionId !== connectionId) {
        void loadConnections();
        return;
      }
      if (!event.nodesChanged) {
        return;
      }
      for (const shownKey of shown.current) {
        const path = JSON.parse(shownKey) as string[];
        if (event.path.every((name, i) => path[i] === name)) {
          void loadLevel(connectionId, path);
        }
      }
    });
    return () => subscription.dispose();
  }, [context, connectionId, loadConnections, loadLevel]);

  // Search the stored nodes as the user types
  useEffect(() => {
    if (connectionId === "" || search.trim() === "") {
      setMatches([]);
      return;
    }
    const timer = setTimeout(() => {
      const payload: MetadataFindPayload = { connectionId, name: search.trim(), limit: 50 };
      context.backend
        .invoke<MetadataMatch[]>(METADATA_ACTIONS.find, payload)
        .then(setMatches)
        .catch(() => setMatches([]));
    }, 200);
    return () => clearTimeout(timer);
  }, [context, connectionId, search]);

  const toggle = (path: string[]) => {
    const pathKey = key(path);
    if (levels.has(pathKey)) {
      shown.current.delete(pathKey);
      setLevels((current) => {
        const next = new Map(current);
        next.delete(pathKey);
        return next;
      });
    } else {
      void loadLevel(connectionId, path);
    }
  };

  const renderNodes = (nodes: MetadataNode[], parent: string[]) => (
    <ul>
      {nodes.map((node) => {
        const path = [...parent, node.name];
        const level = levels.get(key(path));
        return (
          <li key={node.name}>
            <span
              className={`metadata-example__node${node.crawlable ? " metadata-example__node--crawlable" : ""}`}
              onClick={node.crawlable ? () => toggle(path) : undefined}
            >
              {node.crawlable ? (level ? "▾ " : "▸ ") : ""}
              {node.name} <span className="metadata-example__kind">{node.kind}{describe(node)}</span>
            </span>
            {node.children.length > 0 && renderNodes(node.children, path)}
            {level && renderLevel(level, path)}
          </li>
        );
      })}
    </ul>
  );

  const renderLevel = (level: Level, path: string[]) => {
    if (level.error) {
      return <div className="metadata-example__error">{level.error}</div>;
    }
    if (level.status === null) {
      return <div className="metadata-example__muted">Not crawled yet</div>;
    }
    return (
      <>
        {level.status.lastError && <div className="metadata-example__error">{level.status.state}: {level.status.lastError}</div>}
        {level.status.truncated && <div className="metadata-example__muted">Only the first {level.status.nodeCount} nodes are kept</div>}
        {renderNodes(level.nodes, path)}
      </>
    );
  };

  const root = levels.get(key([]));
  return (
    <div className="metadata-example">
      <select value={connectionId} onChange={(event) => setConnectionId(event.target.value)}>
        {connections.map((id) => (
          <option key={id} value={id}>
            {id}
          </option>
        ))}
      </select>
      <input placeholder="Find by name…" value={search} onChange={(event) => setSearch(event.target.value)} />
      {search.trim() !== "" ? (
        <>
          <h4>Found</h4>
          <ul>
            {matches.map((match) => (
              <li key={key(match.path)}>
                {match.path.join(" / ")} <span className="metadata-example__kind">{match.node.kind}</span>
              </li>
            ))}
          </ul>
        </>
      ) : (
        <>
          <h4>Cache</h4>
          {root ? renderLevel(root, []) : <div className="metadata-example__muted">Loading…</div>}
        </>
      )}
      <h4>Changes</h4>
      <ul>
        {events.map((event, i) => (
          <li key={i} className="metadata-example__muted">
            {event.connectionId} {event.path.length === 0 ? "(root)" : event.path.join(" / ")}: {event.status.state}
            {event.nodesChanged ? ", nodes changed" : ""}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** The attributes worth a glance: a collection's documents, a field's types. */
function describe(node: MetadataNode): string {
  const documents = node.attributes.estimatedDocuments;
  if (typeof documents === "number") {
    return ` · ${documents} docs`;
  }
  const types = node.attributes.types;
  if (Array.isArray(types)) {
    return ` · ${types.join(", ")}`;
  }
  return "";
}
