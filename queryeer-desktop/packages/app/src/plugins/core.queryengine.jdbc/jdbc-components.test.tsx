import { act, createRef, forwardRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { PluginContext } from "@queryeer/api/plugin/Plugin";
import { Button, Select, TextField } from "./jdbc-components";
import { setJdbcPluginContext } from "./jdbc-context";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// Fakes of the host's controls, which forward refs like the real ones
const HostButton = forwardRef<HTMLButtonElement, object>(function HostButton(props, ref) {
  return <button ref={ref} className="q-button" {...props} />;
});
const HostSelect = forwardRef<HTMLSelectElement, object>(function HostSelect(props, ref) {
  return <select ref={ref} className="q-select" {...props} />;
});
const HostTextField = forwardRef<HTMLInputElement, object>(function HostTextField(props, ref) {
  return <input ref={ref} className="q-textfield" {...props} />;
});

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  setJdbcPluginContext({ components: { Button: HostButton, Select: HostSelect, TextField: HostTextField } } as unknown as PluginContext);
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  setJdbcPluginContext(undefined);
});

describe("jdbc-components", () => {
  it("pass a ref on to the host's control", () => {
    const buttonRef = createRef<HTMLButtonElement>();
    const selectRef = createRef<HTMLSelectElement>();
    const textFieldRef = createRef<HTMLInputElement>();
    act(() => root.render(
      <>
        <Button ref={buttonRef}>Connect</Button>
        <Select ref={selectRef} aria-label="Connection"><option>A</option></Select>
        <TextField ref={textFieldRef} aria-label="Url" />
      </>
    ));
    expect(buttonRef.current).toBe(container.querySelector("button.q-button"));
    expect(selectRef.current).toBe(container.querySelector("select.q-select"));
    expect(textFieldRef.current).toBe(container.querySelector("input.q-textfield"));
  });
});
