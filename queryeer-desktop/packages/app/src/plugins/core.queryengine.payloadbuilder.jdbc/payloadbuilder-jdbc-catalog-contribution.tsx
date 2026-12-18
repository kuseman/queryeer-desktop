import { useEffect, useMemo, useState } from "react";
import type { JdbcConnections } from "@queryeer/api/queryengine/JdbcService";
import type { PayloadbuilderCatalogPanelProps } from "../core.queryengine.payloadbuilder/catalog-contributions";
import { registerPayloadbuilderCatalogContribution } from "../core.queryengine.payloadbuilder/catalog-contributions";
import { Select } from "../core.queryengine.payloadbuilder/payloadbuilder-components";

const JDBC_CATALOG_ID = "jdbc";

let jdbcConnections: JdbcConnections | undefined;

/** The JDBC plugin's connections (`JDBC_SERVICE`); none before this plugin activated. */
function listConnections(): ReturnType<JdbcConnections["list"]> {
  return jdbcConnections?.list() ?? [];
}

function listDatabases(connectionId: string): Promise<string[]> {
  return jdbcConnections ? jdbcConnections.listDatabases(connectionId) : Promise.resolve([]);
}

export function registerPayloadbuilderJdbcCatalogContribution(connections: JdbcConnections): void {
  const registered = jdbcConnections !== undefined;
  jdbcConnections = connections;
  if (registered) {
    return;
  }

  registerPayloadbuilderCatalogContribution({
    catalogId: JDBC_CATALOG_ID,
    title: "SQL Database",
    defaultAlias: "jdbc",
    allowMultiple: true,
    order: 20,
    filterPersistedProperties: (properties) => ({
      connectionId: asText(properties.connectionId),
      database: asText(properties.database)
    }),
    resolveRuntimeProperties: (properties) => resolveRuntimeProperties(properties),
    renderPanel: (props) => <PayloadbuilderJdbcPanel {...props} />
  });
}

function PayloadbuilderJdbcPanel({ alias, properties, setProperty }: PayloadbuilderCatalogPanelProps): JSX.Element {
  const connections = listConnections().filter((connection) => connection.enabled);
  const hasConfiguredConnectionProperty = Object.prototype.hasOwnProperty.call(properties, "connectionId");
  const configuredConnectionId = asText(properties.connectionId);
  const configuredConnection = connections.find((connection) => connection.connectionId === configuredConnectionId);
  const selectedConnection = configuredConnection ?? (!hasConfiguredConnectionProperty ? connections[0] : undefined);
  const selectedConnectionId = hasConfiguredConnectionProperty ? configuredConnectionId : (selectedConnection?.connectionId ?? "");
  const selectedConnectionAvailable = Boolean(selectedConnection);
  const selectedDatabase = asText(properties.database);
  const [databases, setDatabases] = useState<string[]>([]);
  const [loadingDatabases, setLoadingDatabases] = useState(false);

  const selectableDatabases = useMemo(() => {
    const seen = new Set<string>();
    const values: string[] = [];
    for (const value of [selectedDatabase, ...databases]) {
      const normalized = value.trim();
      if (!normalized || seen.has(normalized)) {
        continue;
      }
      seen.add(normalized);
      values.push(normalized);
    }
    return values;
  }, [databases, selectedDatabase]);

  useEffect(() => {
    if (!hasConfiguredConnectionProperty && selectedConnectionId) {
      setProperty("connectionId", selectedConnectionId);
    }
  }, [hasConfiguredConnectionProperty, selectedConnectionId, setProperty]);

  useEffect(() => {
    let cancelled = false;
    const run = async () => {
      if (!selectedConnectionAvailable) {
        setDatabases([]);
        return;
      }
      setLoadingDatabases(true);
      try {
        const values = await listDatabases(selectedConnectionId);
        if (!cancelled) {
          setDatabases(values);
        }
      } catch {
        if (!cancelled) {
          setDatabases([]);
        }
      } finally {
        if (!cancelled) {
          setLoadingDatabases(false);
        }
      }
    };
    void run();
    return () => {
      cancelled = true;
    };
  }, [selectedConnectionAvailable, selectedConnectionId]);

  return (
    <div className="payloadbuilder-catalog-fields">
      <label className="payloadbuilder-catalog-label" htmlFor={`payloadbuilder-jdbc-connection-${alias}`}>
        Connection
      </label>
      <Select
        id={`payloadbuilder-jdbc-connection-${alias}`}
        size="small"
        className="payloadbuilder-catalog-select"
        value={selectedConnectionId}
        disabled={connections.length === 0}
        onInput={(event) => {
          setProperty("connectionId", event.currentTarget.value);
          setProperty("database", "");
          setDatabases([]);
        }}
      >
        <option value="">{connections.length === 0 ? "No connections configured" : "Select connection"}</option>
        {configuredConnectionId && !configuredConnection && (
          <option value={configuredConnectionId}>{configuredConnectionId} (unavailable)</option>
        )}
        {connections.map((connection) => (
          <option key={connection.connectionId} value={connection.connectionId}>
            {connection.title?.trim() || "Untitled connection"}
          </option>
        ))}
      </Select>

      <label className="payloadbuilder-catalog-label" htmlFor={`payloadbuilder-jdbc-database-${alias}`}>
        Database
      </label>
      <Select
        id={`payloadbuilder-jdbc-database-${alias}`}
        size="small"
        className="payloadbuilder-catalog-select"
        value={selectedDatabase}
        disabled={loadingDatabases || selectableDatabases.length === 0}
        onInput={(event) => setProperty("database", event.currentTarget.value)}
      >
        {selectableDatabases.length === 0 && <option value="">No databases available</option>}
        {selectableDatabases.length > 0 && <option value="">Select database</option>}
        {selectableDatabases.map((entry) => (
          <option key={entry} value={entry}>
            {entry}
          </option>
        ))}
      </Select>
    </div>
  );
}

function asText(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function resolveRuntimeProperties(properties: Record<string, unknown>): Record<string, unknown> {
  const connectionId = asText(properties.connectionId);
  if (!connectionId) {
    return {};
  }
  const connection = listConnections().find(
    (candidate) => candidate.enabled && candidate.connectionId === connectionId
  );
  if (!connection) {
    return {};
  }
  return {
    connectionId,
    ...(asText(properties.database) ? { database: asText(properties.database) } : {})
  };
}
