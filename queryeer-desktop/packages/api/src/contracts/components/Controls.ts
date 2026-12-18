import type {
  ButtonHTMLAttributes,
  ForwardRefExoticComponent,
  InputHTMLAttributes,
  ReactNode,
  RefAttributes,
  SelectHTMLAttributes
} from "react";

/** How big a control is: `"normal"` in forms and dialogs, `"small"` in toolbars and sidebars. Since 0.28. */
export type ControlSize = "normal" | "small";

/**
 * Props of `context.components.Button`: Queryeer's button, the same in every view. Every prop of a `<button>` applies,
 * e.g. `onClick`, `disabled` and `title`; `type` is `"button"` unless given. Since 0.28.
 */
export type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  /**
   * `"secondary"` (the default) for most actions; `"primary"` for the one action a dialog or form is for, e.g. Save;
   * `"danger"` for an action that deletes; `"ghost"` without border or background, e.g. a toolbar's icon button.
   */
  variant?: "secondary" | "primary" | "danger" | "ghost";
  size?: ControlSize;
  /** Shown before the label, e.g. a codicon: `<span className="codicon codicon-refresh" />`. */
  icon?: ReactNode;
  /** Whether the button is pressed, e.g. a toggle in a toolbar; sets `aria-pressed`. */
  pressed?: boolean;
};

/**
 * Props of `context.components.Select`: Queryeer's dropdown, a native `<select>` with the host's look. Give the
 * `<option>`s as children; every prop of a `<select>` applies except its `size`. Since 0.28.
 */
export type SelectProps = Omit<SelectHTMLAttributes<HTMLSelectElement>, "size"> & {
  size?: ControlSize;
};

/** The kinds of text a `TextField` takes: the `type`s of an `<input>` you type a line of text in. Since 0.28. */
export type TextFieldType = "text" | "search" | "number" | "password" | "email" | "url" | "tel";

/**
 * Props of `context.components.TextField`: Queryeer's single-line text field. Every prop of an `<input>` applies except
 * its `size`; `type` is one of the text-like types, `"text"` unless given, e.g. `"search"` or `"number"`. A checkbox,
 * radio button, color or file input is a plain `<input>` of your own. Since 0.28.
 */
export type TextFieldProps = Omit<InputHTMLAttributes<HTMLInputElement>, "size" | "type"> & {
  size?: ControlSize;
  type?: TextFieldType;
};

/** `context.components.Button`; a `ref` reaches the `<button>`. Since 0.28. */
export type ButtonComponent = ForwardRefExoticComponent<ButtonProps & RefAttributes<HTMLButtonElement>>;

/** `context.components.Select`; a `ref` reaches the `<select>`. Since 0.28. */
export type SelectComponent = ForwardRefExoticComponent<SelectProps & RefAttributes<HTMLSelectElement>>;

/** `context.components.TextField`; a `ref` reaches the `<input>`, e.g. to focus it. Since 0.28. */
export type TextFieldComponent = ForwardRefExoticComponent<TextFieldProps & RefAttributes<HTMLInputElement>>;
