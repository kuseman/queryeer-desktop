import { useMemo, useRef, useState } from "react";
import type { SecretRefValue } from "@queryeer/api/security/Security";
import { CollectionSettingsListEditor } from "../core.settings/CollectionSettingsListEditor";
import { copySettingSecrets } from "../core.settings/copy-secrets";
import { PasswordFieldInput } from "../core.settings/PasswordFieldInput";
import { Select, TextField } from "../../renderer/components/Controls";
import {
  OPENAI_DEFAULT_HOST,
  createAssistantConnection,
  sanitizeAssistantConnections,
  type AssistantConnectionDraft
} from "./assistant-types";

type Props = {
  value: unknown;
  setValue: (next: unknown) => void;
  readonly: boolean;
};

export function AssistantConnectionsSettingsEditor({ value, setValue, readonly }: Props): JSX.Element {
  const [connections, setConnections] = useState<AssistantConnectionDraft[]>(() => sanitizeAssistantConnections(value));
  const [selectedId, setSelectedId] = useState<string | undefined>(() => connections[0]?.id);
  // The latest connections, for updates that land after a re-render, e.g. a password field's async vault write.
  // Reading `connections` there would write back a stale list and drop connections added since (such as a clone).
  const connectionsRef = useRef(connections);

  const items = useMemo(() => connections.map((connection) => ({
    id: connection.id,
    label: connection.name || "Unnamed provider",
    subtitle: `${connection.provider === "openai" ? "OpenAI" : "Custom"} - ${connection.host}`,
    invalid: !connection.name.trim() || !connection.host.trim()
  })), [connections]);

  const persist = (next: AssistantConnectionDraft[]): void => {
    connectionsRef.current = next;
    setConnections(next);
    setValue(next);
  };

  const updateConnection = (id: string, patch: Partial<AssistantConnectionDraft>): void => {
    persist(connectionsRef.current.map((connection) => {
      if (connection.id !== id) {
        return connection;
      }
      const next = { ...connection, ...patch };
      if (patch.provider === "openai" && !connection.host.trim()) {
        next.host = OPENAI_DEFAULT_HOST;
      }
      return next;
    }));
  };

  return (
    <CollectionSettingsListEditor
      items={items}
      selectedId={selectedId}
      readonly={readonly}
      addLabel="Add provider"
      onSelect={setSelectedId}
      onAdd={() => {
        const created = createAssistantConnection("openai");
        persist([...connections, created]);
        setSelectedId(created.id);
      }}
      onClone={async (id) => {
        const source = connectionsRef.current.find((connection) => connection.id === id);
        if (!source) {
          return;
        }
        // The clone gets its own copy of the API key: a shared secretRef would let editing either change the other
        const cloned = {
          ...(await copySettingSecrets(source)),
          id: createAssistantConnection().id,
          name: `${source.name} Copy`
        };
        persist([...connectionsRef.current, cloned]);
        setSelectedId(cloned.id);
      }}
      onDelete={(id) => {
        const next = connections.filter((connection) => connection.id !== id);
        persist(next);
        setSelectedId(next[0]?.id);
      }}
      renderDetails={(id) => {
        const connection = connections.find((item) => item.id === id);
        if (!connection) {
          return <div className="settings-list-editor-placeholder">Select an assistant provider.</div>;
        }
        return (
          <div className="assistant-settings-detail">
            <label className="settings-field">
              <span className="settings-field-label">Provider</span>
              <Select
                className="settings-field-control"
                value={connection.provider}
                disabled={readonly}
                onChange={(event) => {
                  const provider = event.target.value === "custom" ? "custom" : "openai";
                  updateConnection(connection.id, {
                    provider,
                    name: connection.name.trim() ? connection.name : provider === "openai" ? "OpenAI" : "Custom Assistant",
                    host: provider === "openai" && !connection.host.trim() ? OPENAI_DEFAULT_HOST : connection.host
                  });
                }}
              >
                <option value="openai">OpenAI</option>
                <option value="custom">Custom</option>
              </Select>
            </label>
            <label className="settings-field">
              <span className="settings-field-label">API Type</span>
              <Select className="settings-field-control" value={connection.apiType} disabled>
                <option value="openai">OpenAI-compatible</option>
              </Select>
            </label>
            <label className="settings-field">
              <span className="settings-field-label">Name</span>
              <TextField
                className="settings-field-control"
                value={connection.name}
                readOnly={readonly}
                onChange={(event) => updateConnection(connection.id, { name: event.target.value })}
              />
            </label>
            <label className="settings-field">
              <span className="settings-field-label">Host</span>
              <TextField
                className="settings-field-control"
                value={connection.host}
                readOnly={readonly}
                placeholder={connection.provider === "openai" ? OPENAI_DEFAULT_HOST : "http://localhost:1234/v1"}
                onChange={(event) => updateConnection(connection.id, { host: event.target.value })}
              />
            </label>
            <div className="settings-field">
              <span className="settings-field-label">API Key</span>
              <PasswordFieldInput
                inputId={`assistant-api-key-${connection.id}`}
                readonly={readonly}
                valueRef={connection.apiKeyRef}
                onChangeRef={(apiKeyRef: SecretRefValue | undefined) => {
                  updateConnection(connection.id, { apiKeyRef });
                }}
              />
              <p className="settings-setting-id">Leave empty for local providers that do not require authentication.</p>
            </div>
          </div>
        );
      }}
    />
  );
}
