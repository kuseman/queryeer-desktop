import { forwardRef } from "react";
import type { ButtonProps, SelectProps, TextFieldProps } from "@queryeer/api/components/Controls";
import type {
  CollectionSettingsListEditorProps,
  PasswordFieldInputProps,
  UseCollectionSettingsPersistence
} from "@queryeer/api/settings/SettingsExtension";
import { getPayloadbuilderPluginContext } from "./payloadbuilder-context";

// The host's shared settings components, from the plugin context (`context.components`)

export function CollectionSettingsListEditor(props: CollectionSettingsListEditorProps): JSX.Element {
  const Editor = getPayloadbuilderPluginContext().components.CollectionSettingsListEditor;
  return <Editor {...props} />;
}

export function PasswordFieldInput(props: PasswordFieldInputProps): JSX.Element {
  const Input = getPayloadbuilderPluginContext().components.PasswordFieldInput;
  return <Input {...props} />;
}

export const useCollectionSettingsPersistence: UseCollectionSettingsPersistence = (options) =>
  getPayloadbuilderPluginContext().components.useCollectionSettingsPersistence(options);

/** A copy of `value` whose `{ secretRef }`s point at copies of the vault entries (`context.settings.copySecrets`). */
export function copySettingSecrets<T>(value: T): Promise<T> {
  return getPayloadbuilderPluginContext().settings.copySecrets(value);
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(props, ref) {
  const Component = getPayloadbuilderPluginContext().components.Button;
  return <Component ref={ref} {...props} />;
});

export const Select = forwardRef<HTMLSelectElement, SelectProps>(function Select(props, ref) {
  const Component = getPayloadbuilderPluginContext().components.Select;
  return <Component ref={ref} {...props} />;
});

export const TextField = forwardRef<HTMLInputElement, TextFieldProps>(function TextField(props, ref) {
  const Component = getPayloadbuilderPluginContext().components.TextField;
  return <Component ref={ref} {...props} />;
});
