import type {
  CollectionSettingsListEditorProps,
  PasswordFieldInputProps,
  UseCollectionSettingsPersistence
} from "@queryeer/api/settings/SettingsExtension";
import { getJdbcPluginContext } from "./jdbc-context";

// The host's shared settings components, from the plugin context (`context.components`)

export function CollectionSettingsListEditor(props: CollectionSettingsListEditorProps): JSX.Element {
  const Editor = getJdbcPluginContext().components.CollectionSettingsListEditor;
  return <Editor {...props} />;
}

export function PasswordFieldInput(props: PasswordFieldInputProps): JSX.Element {
  const Input = getJdbcPluginContext().components.PasswordFieldInput;
  return <Input {...props} />;
}

export const useCollectionSettingsPersistence: UseCollectionSettingsPersistence = (options) =>
  getJdbcPluginContext().components.useCollectionSettingsPersistence(options);

/** A copy of `value` whose `{ secretRef }`s point at copies of the vault entries (`context.settings.copySecrets`). */
export function copySettingSecrets<T>(value: T): Promise<T> {
  return getJdbcPluginContext().settings.copySecrets(value);
}
