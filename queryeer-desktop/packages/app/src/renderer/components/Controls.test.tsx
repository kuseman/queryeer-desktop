import { act, createRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PluginContext } from "@queryeer/api/plugin/Plugin";
import { Button, Select, TextField } from "./Controls";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("Button", () => {
  it("is a button of the host's look that doesn't submit a form", () => {
    const onClick = vi.fn();
    act(() => root.render(<form><Button onClick={onClick} title="Run it">Run</Button></form>));
    const button = container.querySelector("button")!;
    expect(button.type).toBe("button");
    expect(button.className).toBe("q-button q-button--secondary");
    expect(button.title).toBe("Run it");
    act(() => button.click());
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it("has variants, a small size, an icon and a pressed state", () => {
    const ref = createRef<HTMLButtonElement>();
    act(() => root.render(
      <>
        <Button variant="primary" size="small" className="mine">Save</Button>
        <Button ref={ref} variant="ghost" icon={<span className="codicon codicon-refresh" />} pressed aria-label="Refresh" />
        <Button type="submit" disabled>Send</Button>
      </>
    ));
    const [save, refresh, send] = [...container.querySelectorAll("button")];
    expect(save!.className).toBe("q-button q-button--primary q-button--small mine");
    expect(refresh!.className).toBe("q-button q-button--ghost q-button--icon-only");
    expect(refresh!.getAttribute("aria-pressed")).toBe("true");
    expect(refresh!.querySelector(".q-button-icon .codicon-refresh")).not.toBeNull();
    expect(ref.current).toBe(refresh);
    expect(send!.type).toBe("submit");
    expect(send!.disabled).toBe(true);
  });

  it("has no icon when the icon is null", () => {
    act(() => root.render(<Button icon={null}>Run</Button>));
    const button = container.querySelector("button")!;
    expect(button.querySelector(".q-button-icon")).toBeNull();
    expect(button.className).toBe("q-button q-button--secondary");
  });
});

describe("Select and TextField", () => {
  it("are the native controls with the host's look", () => {
    const onChange = vi.fn();
    act(() => root.render(
      <>
        <Select size="small" value="b" onChange={onChange} aria-label="Pick">
          <option value="a">A</option>
          <option value="b">B</option>
        </Select>
        <TextField value="x" readOnly placeholder="Search" />
        <TextField type="search" size="small" defaultValue="" />
      </>
    ));
    const select = container.querySelector("select")!;
    expect(select.className).toBe("q-select q-select--small");
    expect(select.value).toBe("b");
    const [text, search] = [...container.querySelectorAll("input")];
    expect(text!.className).toBe("q-textfield");
    expect(text!.type).toBe("text");
    expect(search!.type).toBe("search");
    expect(search!.className).toBe("q-textfield q-textfield--small");
  });
});

describe("context.components", () => {
  it("pass a plugin's ref on to the element", () => {
    // Typed as plugins see them: a ref must compile through the contract types
    const components: Pick<PluginContext["components"], "Button" | "Select" | "TextField"> = { Button, Select, TextField };
    const buttonRef = createRef<HTMLButtonElement>();
    const selectRef = createRef<HTMLSelectElement>();
    const textFieldRef = createRef<HTMLInputElement>();
    act(() => root.render(
      <>
        <components.Button ref={buttonRef}>Run</components.Button>
        <components.Select ref={selectRef} aria-label="Pick"><option>A</option></components.Select>
        <components.TextField ref={textFieldRef} aria-label="Name" />
      </>
    ));
    expect(buttonRef.current).toBe(container.querySelector("button"));
    expect(selectRef.current).toBe(container.querySelector("select"));
    expect(textFieldRef.current).toBe(container.querySelector("input"));
  });

  it("type a TextField as a text-like input only", () => {
    const types: Array<NonNullable<Parameters<typeof TextField>[0]["type"]>> = ["text", "search", "number", "password", "email", "url", "tel"];
    act(() => root.render(<>{types.map((type) => <TextField key={type} type={type} />)}</>));
    expect([...container.querySelectorAll("input")].map((input) => input.type)).toEqual(types);
    // @ts-expect-error a checkbox is a plain <input>, not a TextField
    void (<TextField type="checkbox" />);
  });
});
