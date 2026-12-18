import { forwardRef } from "react";
import type { ButtonProps, SelectProps, TextFieldProps } from "@queryeer/api/components/Controls";

function classes(...names: Array<string | false | undefined>): string {
  return names.filter(Boolean).join(" ");
}

/** context.components.Button; styles in base.css (`q-button`). */
export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = "secondary", size = "normal", icon, pressed, className, type = "button", children, ...rest },
  ref
) {
  // null and false render nothing, so they mean no icon, like undefined
  const hasIcon = icon !== undefined && icon !== null && icon !== false;
  return (
    <button
      ref={ref}
      type={type}
      aria-pressed={pressed}
      className={classes(
        "q-button",
        `q-button--${variant}`,
        size === "small" && "q-button--small",
        hasIcon && (children === undefined || children === null || children === "") && "q-button--icon-only",
        className
      )}
      {...rest}
    >
      {hasIcon ? <span className="q-button-icon" aria-hidden="true">{icon}</span> : null}
      {children}
    </button>
  );
});

/** context.components.Select; styles in base.css (`q-select`). */
export const Select = forwardRef<HTMLSelectElement, SelectProps>(function Select({ size = "normal", className, ...rest }, ref) {
  return <select ref={ref} className={classes("q-select", size === "small" && "q-select--small", className)} {...rest} />;
});

/** context.components.TextField; styles in base.css (`q-textfield`). */
export const TextField = forwardRef<HTMLInputElement, TextFieldProps>(function TextField({ size = "normal", className, type = "text", ...rest }, ref) {
  return <input ref={ref} type={type} className={classes("q-textfield", size === "small" && "q-textfield--small", className)} {...rest} />;
});
