import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { OutlineSymbol } from "@queryeer/api/extensions/OutlineExtension";
import type { EditorRegistry } from "@queryeer/api/editor/EditorCapability";
import { OutlineStore } from "./OutlineStore";
import { OutlineView } from "./OutlineView";

void React;

const symbols = [
  {
    id: "query-1",
    name: "Query 1",
    kind: "Function",
    children: [{ id: "select", name: "SELECT", kind: "Method" }]
  },
  { id: "query-2", name: "Query 2", kind: "Function" }
] as unknown as OutlineSymbol[];

describe("OutlineView", () => {
  let rootElement: HTMLDivElement;
  let root: Root;
  const revealSymbol = vi.fn();
  const registry = {
    getActiveEditor: () => ({ outline: { getSymbols: async () => symbols, onSymbolsChanged: () => ({ dispose: () => undefined }), revealSymbol } }),
    onActiveEditorChanged: () => ({ dispose: () => undefined })
  } as unknown as EditorRegistry;

  beforeEach(() => {
    (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    rootElement = document.createElement("div");
    document.body.append(rootElement);
    root = createRoot(rootElement);
  });

  afterEach(() => {
    act(() => root.unmount());
    rootElement.remove();
  });

  it("expands, selects and navigates through the memoized rows", async () => {
    const store = new OutlineStore();
    await act(async () => root.render(<OutlineView store={store} editorRegistry={registry} />));
    const names = () => Array.from(rootElement.querySelectorAll(".outline-symbol-name")).map((node) => node.textContent);
    expect(names()).toEqual(["Query 1", "Query 2"]);

    act(() => rootElement.querySelector<HTMLElement>('[data-symbol-id="query-1"] .outline-chevron')?.click());
    expect(names()).toEqual(["Query 1", "SELECT", "Query 2"]);

    act(() => rootElement.querySelector<HTMLElement>('[data-symbol-id="query-2"]')?.click());
    expect(rootElement.querySelector('[data-symbol-id="query-2"]')?.classList.contains("is-selected")).toBe(true);
    expect(rootElement.querySelector('[data-symbol-id="query-1"]')?.classList.contains("is-selected")).toBe(false);
    expect(revealSymbol).toHaveBeenCalledWith(symbols[1]);

    // Re-rendered from outside, e.g. by the sidebar on a query run: the rows keep their state
    await act(async () => root.render(<OutlineView store={store} editorRegistry={registry} />));
    expect(names()).toEqual(["Query 1", "SELECT", "Query 2"]);
    expect(rootElement.querySelector('[data-symbol-id="query-2"]')?.classList.contains("is-selected")).toBe(true);
  });

  it("doesn't render unchanged rows again when the view re-renders (#237)", async () => {
    // A row reads its symbol's name when it renders: count those reads
    let nameReads = 0;
    const counted = (id: string, name: string) => ({
      id,
      kind: "Function",
      get name() {
        nameReads++;
        return name;
      }
    });
    const countedSymbols = [counted("a", "A"), counted("b", "B")] as unknown as OutlineSymbol[];
    const countingRegistry = {
      getActiveEditor: () => ({ outline: { getSymbols: async () => countedSymbols, onSymbolsChanged: () => ({ dispose: () => undefined }), revealSymbol } }),
      onActiveEditorChanged: () => ({ dispose: () => undefined })
    } as unknown as EditorRegistry;
    const store = new OutlineStore();
    await act(async () => root.render(<OutlineView store={store} editorRegistry={countingRegistry} />));
    const afterFirstRender = nameReads;
    expect(afterFirstRender).toBeGreaterThan(0);

    await act(async () => root.render(<OutlineView store={store} editorRegistry={countingRegistry} />));
    expect(nameReads).toBe(afterFirstRender);

    // Selecting renders only the rows whose selection changed
    act(() => store.setSelectedSymbolId("b"));
    expect(nameReads).toBe(afterFirstRender + 1);
  });
});
