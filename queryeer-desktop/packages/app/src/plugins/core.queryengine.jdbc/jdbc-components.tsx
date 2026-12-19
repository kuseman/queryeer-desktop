import { forwardRef } from "react";
import type { ButtonProps, SelectProps, TextFieldProps } from "@queryeer/api/components/Controls";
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

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(props, ref) {
  const Component = getJdbcPluginContext().components.Button;
  return <Component ref={ref} {...props} />;
});

export const Select = forwardRef<HTMLSelectElement, SelectProps>(function Select(props, ref) {
  const Component = getJdbcPluginContext().components.Select;
  return <Component ref={ref} {...props} />;
});

export const TextField = forwardRef<HTMLInputElement, TextFieldProps>(function TextField(props, ref) {
  const Component = getJdbcPluginContext().components.TextField;
  return <Component ref={ref} {...props} />;
});

export const useCollectionSettingsPersistence: UseCollectionSettingsPersistence = (options) =>
  getJdbcPluginContext().components.useCollectionSettingsPersistence(options);

/** A copy of `value` whose `{ secretRef }`s point at copies of the vault entries (`context.settings.copySecrets`). */
export function copySettingSecrets<T>(value: T): Promise<T> {
  return getJdbcPluginContext().settings.copySecrets(value);
}
