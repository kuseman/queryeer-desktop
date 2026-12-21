/** A suggestion of `context.components.Combobox`. Since 0.27. */
export type ComboboxOption = {
  /** Put in the field when the option is chosen. */
  value: string;
  /** Shown in the list; `value` when not given. */
  label?: string;
  /** Shown dimmed after the label, e.g. a size or a type. */
  detail?: string;
};

/**
 * Props of `context.components.Combobox`: a text field with a list of suggestions, for a value the user may also type
 * freely, such as an index pattern or a topic. The list opens on typing, the Down arrow or the ▾ button, and is
 * drawn above the rest of Queryeer, so a panel or a scroll container around the field doesn't cut it off. Enter or a
 * click chooses an option; Escape, Tab, a click elsewhere or scrolling outside the list closes it. The arrow keys move
 * the highlight, and Page Down and Page Up move it a list's height at a time (since 0.29); the list scrolls to keep it
 * in view. Since 0.27.
 */
export type ComboboxProps = {
  value: string;
  /** Called on each change to the text and when an option is chosen. */
  onChange: (value: string) => void;
  options: ReadonlyArray<string | ComboboxOption>;
  /**
   * `"contains"` (the default) lists the options whose value or label contains the text, ignoring case, or all of them
   * while the field is empty. `"none"` lists `options` as given, for a plugin that matches the text itself, e.g. as a
   * wildcard pattern.
   */
  filter?: "contains" | "none";
  /** The most options listed; 200 when not given. Say in `summary` when there are more. */
  maxOptions?: number;
  /** A line above the options while the list is open, e.g. "Loading…" or "12 of 40 match"; shown also with no options. */
  summary?: string;
  /** Called when the list opens, and when the ▾ button is clicked while nothing is listed: e.g. to load the options. */
  onOpen?: () => void;
  placeholder?: string;
  disabled?: boolean;
  id?: string;
  /** The field's accessible name, when no `<label htmlFor={id}>` names it. */
  ariaLabel?: string;
  /** The ▾ button's accessible name; "Show suggestions" when not given. */
  toggleLabel?: string;
  /** Class of the wrapper around the field and the button. */
  className?: string;
  /** Class of the text field, e.g. to look like the plugin's other inputs. */
  inputClassName?: string;
};
