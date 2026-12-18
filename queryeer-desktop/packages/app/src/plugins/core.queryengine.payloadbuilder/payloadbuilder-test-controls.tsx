import type { ButtonProps, SelectProps, TextFieldProps } from "@queryeer/api/components/Controls";

// Plain stand-ins for context.components.Button/Select/TextField in tests that fake the plugin context

function TestButton({ variant: _variant, size: _size, icon, pressed, type = "button", children, ...rest }: ButtonProps): JSX.Element {
  return (
    <button type={type} aria-pressed={pressed} {...rest}>
      {icon}
      {children}
    </button>
  );
}

function TestSelect({ size: _size, ...rest }: SelectProps): JSX.Element {
  return <select {...rest} />;
}

function TestTextField({ size: _size, type = "text", ...rest }: TextFieldProps): JSX.Element {
  return <input type={type} {...rest} />;
}

export const testControls = { Button: TestButton, Select: TestSelect, TextField: TestTextField };
