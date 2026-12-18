import { getJdbcPluginContext } from "./jdbc-context";
import { disposeOnCleanup } from "./jdbc-utils";
import { useCallback, useEffect, useRef, useState } from "react";
import type { FileMediator } from "@queryeer/api/files/FileMediator";
import type { FilesRegistry } from "@queryeer/api/files/FilesRegistry";
import { JDBC_NAV_DB_KEY, type JdbcSelectedDatabase } from "./jdbc-navigation-types";
import { getConfiguredJdbcConnections } from "./jdbc-settings";
import { writeJdbcContextMetadata } from "./jdbc-metadata";
import { getJdbcDatabaseCache } from "./jdbc-database-cache";
import { prewarmJdbcDatabaseSchema, prewarmJdbcTopSchema } from "./jdbc-schema-prewarm";
import { Select } from "./jdbc-components";

function readSelectedDatabase(
  filesRegistry: FilesRegistry,
  fileId: string
): JdbcSelectedDatabase | undefined {
  const raw = filesRegistry.getEditorState(fileId, JDBC_NAV_DB_KEY);
  if (
    raw !== null &&
    typeof raw === "object" &&
    !Array.isArray(raw) &&
    typeof (raw as Record<string, unknown>).connectionId === "string" &&
    typeof (raw as Record<string, unknown>).database === "string"
  ) {
    return raw as JdbcSelectedDatabase;
  }
  return undefined;
}

function resolveEnabledConnectionId(
  connectionId: string | undefined,
  connections: ReturnType<typeof getConfiguredJdbcConnections>
): string {
  if (!connectionId) {
    return "";
  }
  return connections.some((connection) => connection.enabled && connection.connectionId === connectionId)
    ? connectionId
    : "";
}

function resolveSelectedDatabase(
  filesRegistry: FilesRegistry,
  fileId: string,
  connectionId: string
): string {
  const persisted = readSelectedDatabase(filesRegistry, fileId);
  return connectionId && persisted?.connectionId === connectionId ? persisted.database : "";
}

type Props = {
  fileId: string;
  fileMediator: FileMediator;
  filesRegistry: FilesRegistry;
};

export function JdbcConnectionSelector({ fileId, fileMediator, filesRegistry }: Props) {
  const configuredConnections = getConfiguredJdbcConnections().filter((c) => c.enabled);
  const file = filesRegistry.getFile(fileId);
  const restoredConnectionId = file?.engineBinding?.engineId === "jdbc"
    ? (file.engineBinding.connectionId ?? "")
    : "";
  const initialConnectionId = resolveEnabledConnectionId(restoredConnectionId, configuredConnections);
  const [connectionId, setConnectionId] = useState<string>(initialConnectionId);
  const [selectedDatabase, setSelectedDatabase] = useState<string>(
    resolveSelectedDatabase(filesRegistry, fileId, initialConnectionId)
  );
  const [databases, setDatabases] = useState<string[]>([]);
  const [loadingDatabases, setLoadingDatabases] = useState(false);
  const prevBackendStateRef = useRef<string | null>(null);

  const loadDatabases = useCallback(
    async (connId: string, options?: { silent?: boolean }) => {
      if (!connId) {
        setDatabases([]);
        return;
      }
      const cache = getJdbcDatabaseCache();
      const cached = cache.get(connId);
      if (cached !== undefined && options?.silent) {
        setDatabases(cached);
        return;
      }
      setLoadingDatabases(true);
      try {
        const names = await cache.load(connId);
        setDatabases(names);
      } catch {
        setDatabases([]);
      } finally {
        setLoadingDatabases(false);
      }
    },
    []
  );

  // Sync context metadata on mount so restored workspace state is immediately visible.
  useEffect(() => {
    const engineId = filesRegistry.getFile(fileId)?.engineBinding?.engineId;
    if (engineId && engineId !== "jdbc") {
      return;
    }
    const persisted = readSelectedDatabase(filesRegistry, fileId);
    if (restoredConnectionId && !initialConnectionId) {
      filesRegistry.setEditorState(fileId, JDBC_NAV_DB_KEY, undefined);
      void fileMediator.bindEngine(fileId, "jdbc", undefined);
      writeJdbcContextMetadata(fileId, undefined, undefined, filesRegistry);
      return;
    }
    if (persisted && (!initialConnectionId || persisted.connectionId !== initialConnectionId)) {
      filesRegistry.setEditorState(fileId, JDBC_NAV_DB_KEY, undefined);
      writeJdbcContextMetadata(fileId, initialConnectionId || undefined, undefined, filesRegistry);
      return;
    }
    writeJdbcContextMetadata(fileId, connectionId || undefined, selectedDatabase || undefined, filesRegistry);
  }, []);

  // Load databases when connectionId changes (mount, file switch, external connection change)
  useEffect(() => {
    if (connectionId) {
      prewarmJdbcTopSchema(connectionId);
      void loadDatabases(connectionId, { silent: true });
    } else {
      setDatabases([]);
    }
  }, [connectionId, loadDatabases]);

  // Re-sync with file entity when it changes externally
  useEffect(() => {
    return disposeOnCleanup(filesRegistry.subscribe((files) => {
      const updated = files.find((f) => f.fileId === fileId);
      if (updated?.mimeType === "application/sql") {
        const nextConnectionId = resolveEnabledConnectionId(
          updated.engineBinding?.engineId === "jdbc" ? updated.engineBinding.connectionId : undefined,
          getConfiguredJdbcConnections()
        );
        setConnectionId(nextConnectionId);
        setSelectedDatabase(resolveSelectedDatabase(filesRegistry, fileId, nextConnectionId));
      }
    }));
  }, [filesRegistry, fileId]);

  // Auto-recover: reload databases when backend becomes healthy
  useEffect(() => {
    const subscription = getJdbcPluginContext().backend.onStateChanged((state) => {
      if (state === "healthy" && prevBackendStateRef.current !== "healthy" && connectionId) {
        getJdbcDatabaseCache().invalidate(connectionId);
        void loadDatabases(connectionId, { silent: true });
      }
      prevBackendStateRef.current = state;
    });
    return () => subscription.dispose();
  }, [connectionId, loadDatabases]);

  const handleConnectionChange = async (newConnId: string) => {
    if (filesRegistry.getFile(fileId)?.mimeType !== "application/sql") {
      return;
    }
    setConnectionId(newConnId);
    setSelectedDatabase("");
    setDatabases([]);
    filesRegistry.setEditorState(fileId, JDBC_NAV_DB_KEY, undefined);
    await fileMediator.bindEngine(fileId, "jdbc", newConnId || undefined);
    writeJdbcContextMetadata(fileId, newConnId || undefined, undefined, filesRegistry);
    if (newConnId) {
      await loadDatabases(newConnId);
    }
  };

  const handleDatabaseChange = (db: string) => {
    if (filesRegistry.getFile(fileId)?.mimeType !== "application/sql") {
      return;
    }
    setSelectedDatabase(db);
    const currentConnId = connectionId;
    if (currentConnId && db) {
      filesRegistry.setEditorState(fileId, JDBC_NAV_DB_KEY, {
        connectionId: currentConnId,
        database: db
      } satisfies JdbcSelectedDatabase);
      writeJdbcContextMetadata(fileId, currentConnId, db, filesRegistry);
      prewarmJdbcDatabaseSchema(currentConnId, db);
    } else {
      filesRegistry.setEditorState(fileId, JDBC_NAV_DB_KEY, undefined);
      writeJdbcContextMetadata(fileId, currentConnId || undefined, undefined, filesRegistry);
    }
  };

  return (
    <div className="jdbc-nav-selector">
      <div className="jdbc-nav-selector-row">
        <label className="jdbc-nav-selector-label">Connection</label>
        <Select
          data-testid="jdbc-connection-select"
          size="small"
          className="jdbc-nav-selector-select"
          value={connectionId}
          onChange={(e) => void handleConnectionChange(e.target.value)}
        >
          <option value="">— none —</option>
          {configuredConnections.map((c) => (
            <option key={c.connectionId} value={c.connectionId}>
              {c.title ?? "Untitled connection"}
            </option>
          ))}
        </Select>
      </div>
      <div className="jdbc-nav-selector-row">
        <label className="jdbc-nav-selector-label">Database</label>
        {loadingDatabases ? (
          <span data-testid="jdbc-db-loading" className="jdbc-nav-selector-loading">
            loading…
          </span>
        ) : (
          <Select
            data-testid="jdbc-database-select"
            size="small"
            className="jdbc-nav-selector-select"
            value={selectedDatabase}
            onChange={(e) => handleDatabaseChange(e.target.value)}
            disabled={databases.length === 0}
          >
            <option value="">— none —</option>
            {databases.map((db) => (
              <option key={db} value={db}>
                {db}
              </option>
            ))}
          </Select>
        )}
      </div>
    </div>
  );
}
