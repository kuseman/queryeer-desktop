/**
 * `context.log`: messages in the Console panel, with the plugin's id as their source, e.g. why a user's action
 * failed. An error also counts in the Console's badge while the panel is closed. Since 0.27.
 */
export type PluginLog = {
  info: (message: string) => void;
  warn: (message: string) => void;
  /** `error`'s message, when given, is added to `message`; the error itself goes to the developer tools' console. */
  error: (message: string, error?: unknown) => void;
};
