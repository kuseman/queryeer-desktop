import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { Combobox, filterComboboxOptions, type ComboboxProps } from "./Combobox";

type HarnessProps = Omit<ComboboxProps, "value" | "onChange"> & { initial?: string; onChange?: (value: string) => void };

function Harness({ initial = "", onChange, ...props }: HarnessProps): JSX.Element {
  const [value, setValue] = useState(initial);
  return (
    <Combobox
      {...props}
      value={value}
      onChange={(next) => {
        setValue(next);
        onChange?.(next);
      }}
    />
  );
}

describe("Combobox", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  const render = (props: HarnessProps): void => {
    act(() => root.render(<Harness {...props} />));
  };
  const input = (): HTMLInputElement => container.querySelector("input")!;
  const optionLabels = (): string[] =>
    [...document.querySelectorAll(".q-combobox-option-label")].map((element) => element.textContent ?? "");
  const type = (text: string): void => {
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      setter.call(input(), text);
      input().dispatchEvent(new Event("input", { bubbles: true }));
    });
  };
  const key = (name: string): KeyboardEvent => {
    const event = new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true });
    act(() => {
      input().dispatchEvent(event);
    });
    return event;
  };

  it("lists the options containing the text, ignoring case, and all of them for an empty field", () => {
    const options = ["orders", "Order-lines", { value: "logs-1", label: "Logs" }];
    expect(filterComboboxOptions(options, "").map((o) => o.value)).toEqual(["orders", "Order-lines", "logs-1"]);
    expect(filterComboboxOptions(options, " ORDER").map((o) => o.value)).toEqual(["orders", "Order-lines"]);
    expect(filterComboboxOptions(options, "logs").map((o) => o.value)).toEqual(["logs-1"]);
    expect(filterComboboxOptions(options, "zzz", "none")).toHaveLength(3);
  });

  it("draws the list on the document body, outside a panel that would cut it off", () => {
    render({ options: ["orders", "logs"] });
    type("o");

    const popup = document.querySelector(".q-combobox-popup");
    expect(popup).not.toBeNull();
    expect(container.contains(popup)).toBe(false);
    expect(popup?.parentElement).toBe(document.body);
    expect(optionLabels()).toEqual(["orders", "logs"]);
  });

  it("chooses an option with the arrow keys and Enter", () => {
    const onChange = vi.fn();
    render({ options: ["orders", "order-lines", "logs"], onChange });
    type("ord");
    key("ArrowDown");
    key("ArrowDown");
    expect(input().getAttribute("aria-activedescendant")).toMatch(/-1$/);
    key("Enter");

    expect(onChange).toHaveBeenLastCalledWith("order-lines");
    expect(input().value).toBe("order-lines");
    expect(document.querySelector(".q-combobox-popup")).toBeNull();
  });

  const manyOptions = Array.from({ length: 30 }, (_, index) => `item-${String(index).padStart(2, "0")}`);
  const activeIndex = (): string | undefined => input().getAttribute("aria-activedescendant")?.split("-").pop();
  /** A list 100px high with 20px options: five to a page */
  const listFiveOptionsHigh = (): void => {
    const clientHeight = vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockImplementation(function (this: HTMLElement) {
      return this.classList.contains("q-combobox-list") ? 100 : 0;
    });
    const offsetHeight = vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (this: HTMLElement) {
      return this.classList.contains("q-combobox-option") ? 20 : 0;
    });
    onTestFinished(() => {
      clientHeight.mockRestore();
      offsetHeight.mockRestore();
    });
  };

  it("moves the highlight a page at a time with Page Down and Page Up, stopping at the first and last option", () => {
    listFiveOptionsHigh();
    render({ options: manyOptions });
    type("item");

    key("PageDown");
    expect(activeIndex()).toBe("4");
    key("PageDown");
    expect(activeIndex()).toBe("9");
    key("PageUp");
    expect(activeIndex()).toBe("4");
    key("PageUp");
    key("PageUp");
    expect(activeIndex()).toBe("0");
    for (let i = 0; i < 10; i++) {
      key("PageDown");
    }
    expect(activeIndex()).toBe("29");
  });

  it("opens the list with Page Down, as with the down arrow", () => {
    render({ options: manyOptions });
    act(() => input().focus());

    const event = key("PageDown");

    expect(event.defaultPrevented).toBe(true);
    expect(document.querySelector(".q-combobox-popup")).not.toBeNull();
    expect(input().getAttribute("aria-activedescendant")).toBeNull();
  });

  it("scrolls the option a key highlights into view, but not one the mouse hovers", () => {
    const scrollIntoView = vi.fn();
    const original = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = scrollIntoView;
    onTestFinished(() => {
      Element.prototype.scrollIntoView = original;
    });
    render({ options: manyOptions });
    type("item");

    key("ArrowDown");
    key("ArrowDown");
    expect(scrollIntoView).toHaveBeenCalledTimes(2);
    expect(scrollIntoView).toHaveBeenLastCalledWith({ block: "nearest" });
    expect(scrollIntoView.mock.contexts.at(-1)).toBe(document.getElementById(input().getAttribute("aria-activedescendant")!));

    const option = document.querySelectorAll(".q-combobox-option")[5];
    act(() => {
      option.dispatchEvent(new MouseEvent("mousemove", { bubbles: true }));
    });
    expect(activeIndex()).toBe("5");
    expect(scrollIntoView).toHaveBeenCalledTimes(2);
  });

  it("keeps the keys' highlight when the list scrolls under a resting pointer", () => {
    render({ options: manyOptions });
    type("item");
    key("PageDown");
    expect(activeIndex()).toBe("9");

    // What Chromium sends for the option that a scroll moved under the pointer: no mousemove
    act(() => {
      document.querySelectorAll(".q-combobox-option")[3].dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    });

    expect(activeIndex()).toBe("9");
  });

  it("doesn't scroll for a key that can't move the highlight, nor on the next hover", () => {
    const scrollIntoView = vi.fn();
    const original = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = scrollIntoView;
    onTestFinished(() => {
      Element.prototype.scrollIntoView = original;
    });
    render({ options: ["orders", "logs"] });
    type("");
    key("ArrowDown");
    key("ArrowDown");
    key("ArrowDown");
    expect(activeIndex()).toBe("1");
    expect(scrollIntoView).toHaveBeenCalledTimes(2);

    act(() => {
      document.querySelectorAll(".q-combobox-option")[0].dispatchEvent(new MouseEvent("mousemove", { bubbles: true }));
    });

    expect(activeIndex()).toBe("0");
    expect(scrollIntoView).toHaveBeenCalledTimes(2);
  });

  it("chooses an option with a click", () => {
    render({ options: [{ value: "logs-2026", label: "Logs", detail: "12 GB" }] });
    act(() => {
      (container.querySelector(".q-combobox-toggle") as HTMLButtonElement).click();
    });
    expect(document.querySelector(".q-combobox-option-detail")?.textContent).toBe("12 GB");
    act(() => {
      (document.querySelector(".q-combobox-option") as HTMLElement).click();
    });
    expect(input().value).toBe("logs-2026");
  });

  it("closes on Escape without letting a dialog around it see the key", () => {
    // As the Settings dialog listens for Escape
    const dialogKeys = vi.fn();
    window.addEventListener("keydown", dialogKeys);
    onTestFinished(() => window.removeEventListener("keydown", dialogKeys));
    render({ options: ["orders"] });
    type("o");

    const event = key("Escape");
    expect(event.defaultPrevented).toBe(true);
    expect(dialogKeys).not.toHaveBeenCalled();
    expect(document.querySelector(".q-combobox-popup")).toBeNull();

    key("Escape");
    expect(dialogKeys).toHaveBeenCalledTimes(1);
  });

  it("calls onOpen once when the list opens, and shows the summary with no options", () => {
    const onOpen = vi.fn();
    render({ options: [], onOpen, summary: "Loading…" });
    key("ArrowDown");
    type("x");

    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(document.querySelector(".q-combobox-summary")?.textContent).toBe("Loading…");
    expect(document.querySelector(".q-combobox-list")).toBeNull();
  });

  it("lists options as given with filter none, at most maxOptions", () => {
    render({ options: ["a1", "a2", "b1"], filter: "none", maxOptions: 2 });
    type("zzz");
    expect(optionLabels()).toEqual(["a1", "a2"]);
  });

  it("closes when the field loses focus, and doesn't open while disabled", () => {
    render({ options: ["orders"] });
    type("o");
    act(() => {
      input().focus();
      input().blur();
    });
    expect(document.querySelector(".q-combobox-popup")).toBeNull();

    render({ options: ["orders"], disabled: true });
    expect(input().disabled).toBe(true);
    expect((container.querySelector(".q-combobox-toggle") as HTMLButtonElement).disabled).toBe(true);
  });
  const toggle = (): void => {
    act(() => {
      (container.querySelector(".q-combobox-toggle") as HTMLButtonElement).click();
    });
  };
  const popup = (): Element | null => document.querySelector(".q-combobox-popup");

  it("opens and closes with the toggle, keeping the focus in the field, and calls onOpen once per opening", () => {
    const onOpen = vi.fn();
    render({ options: ["orders", "logs"], onOpen });
    toggle();
    expect(popup()).not.toBeNull();
    expect(document.activeElement).toBe(input());
    key("ArrowDown");
    type("o");
    expect(onOpen).toHaveBeenCalledTimes(1);

    toggle();
    expect(popup()).toBeNull();
    toggle();
    expect(onOpen).toHaveBeenCalledTimes(2);
  });

  it("lets Escape through, and the toggle open the list, while nothing is listed", () => {
    const dialogKeys = vi.fn();
    window.addEventListener("keydown", dialogKeys);
    onTestFinished(() => window.removeEventListener("keydown", dialogKeys));
    const onOpen = vi.fn();
    render({ options: ["orders"], onOpen });
    type("zzz");
    expect(popup()).toBeNull();
    expect(input().getAttribute("aria-expanded")).toBe("false");
    expect(input().hasAttribute("aria-controls")).toBe(false);

    key("Escape");
    expect(dialogKeys).toHaveBeenCalledTimes(1);

    // The toggle asks again, e.g. to load options
    toggle();
    expect(onOpen).toHaveBeenCalledTimes(2);
  });

  it("points aria-controls and aria-activedescendant at the listed options only", () => {
    render({ options: ["orders", "logs"] });
    type("o");
    const listId = input().getAttribute("aria-controls");
    expect(listId).not.toBeNull();
    expect(document.getElementById(listId!)?.getAttribute("role")).toBe("listbox");
    key("ArrowDown");
    expect(document.getElementById(input().getAttribute("aria-activedescendant")!)?.textContent).toBe("orders");
    key("ArrowUp");
    expect(input().hasAttribute("aria-activedescendant")).toBe(false);
  });

  it("drops the highlight when other options come in", () => {
    const onChange = vi.fn();
    render({ options: ["orders", "logs"], onChange });
    type("o");
    key("ArrowDown");
    render({ options: ["other", "orders", "logs"], onChange });
    expect(input().hasAttribute("aria-activedescendant")).toBe(false);
    onChange.mockClear();
    key("Enter");
    expect(onChange).not.toHaveBeenCalled();
  });

  it("closes when something outside the list scrolls, not when the list itself does", () => {
    render({ options: ["orders", "logs"] });
    type("o");
    act(() => {
      document.querySelector(".q-combobox-list")!.dispatchEvent(new Event("scroll"));
    });
    expect(popup()).not.toBeNull();
    act(() => {
      container.dispatchEvent(new Event("scroll"));
    });
    expect(popup()).toBeNull();
  });

  it("keeps clicks on the list from reaching the field's parents", () => {
    const rowClick = vi.fn();
    const rowMouseDown = vi.fn();
    act(() =>
      root.render(
        <div onClick={rowClick} onMouseDown={rowMouseDown}>
          <Harness options={["orders"]} />
        </div>
      )
    );
    type("o");
    act(() => {
      const option = document.querySelector(".q-combobox-option") as HTMLElement;
      option.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
      option.click();
    });
    expect(input().value).toBe("orders");
    expect(rowClick).not.toHaveBeenCalled();
    expect(rowMouseDown).not.toHaveBeenCalled();
  });

  it("places the list above the field when there is more room there", () => {
    render({ options: ["orders"] });
    const wrapper = container.querySelector(".q-combobox") as HTMLElement;
    wrapper.getBoundingClientRect = () => ({ left: 10, top: 700, bottom: 724, right: 210, width: 200, height: 24, x: 10, y: 700, toJSON: () => ({}) });
    Object.defineProperty(window, "innerHeight", { configurable: true, value: 768 });
    type("o");
    const style = (popup() as HTMLElement).style;
    expect(style.bottom).toBe(`${768 - 700 + 2}px`);
    expect(style.top).toBe("");
    expect(style.width).toBe("200px");
  });

  it("closes when disabled while open", () => {
    render({ options: ["orders"] });
    type("o");
    render({ options: ["orders"], disabled: true });
    expect(popup()).toBeNull();
    render({ options: ["orders"] });
    expect(popup()).toBeNull();
  });
});
