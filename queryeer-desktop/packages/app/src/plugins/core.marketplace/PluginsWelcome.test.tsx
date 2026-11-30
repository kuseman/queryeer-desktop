import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MarketplaceState } from "@queryeer/api/plugin/PluginMarketplace";
import { MarketplaceStore } from "./marketplace-store";
import { PluginsWelcome } from "./PluginsWelcome";
import { marketplaceState, plugin } from "./test-fixtures";

void React;

describe("PluginsWelcome", () => {
  let rootElement: HTMLDivElement;
  let root: Root;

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

  async function render(state: MarketplaceState) {
    const checkMarketplace = vi.fn(async () => state);
    const store = new MarketplaceStore(() => ({ getMarketplaceState: async () => state, checkMarketplace, installFromMarketplace: vi.fn() }));
    const show = vi.fn();
    await act(async () => {
      root.render(<PluginsWelcome show={show} store={store} />);
    });
    return { show, checkMarketplace };
  }

  it("offers the updates, and Browse with the plugins not installed, without reading the catalog again", async () => {
    const { show, checkMarketplace } = await render(
      marketplaceState([
        plugin("a", { installedVersion: "1.0.0", update: { version: "1.1.0" }, available: { version: "1.1.0" } }),
        plugin("b", { available: { version: "0.1.0" } }),
        plugin("c", { unavailableReason: "needs Queryeer 0.30" })
      ])
    );
    const links = Array.from(rootElement.querySelectorAll<HTMLButtonElement>(".welcome-link"));
    expect(links.map((link) => link.textContent)).toEqual(["1 Plugin Updateavailable", "Browse Plugins...1 not installed"]);
    act(() => links[0].click());
    act(() => links[1].click());
    expect(show.mock.calls).toEqual([["updates"], ["available"]]);
    expect(checkMarketplace).not.toHaveBeenCalled();
  });

  it("offers only Browse without updates or a catalog", async () => {
    await render({ catalogUrl: "https://plugins.example.test/list.json" });
    expect(Array.from(rootElement.querySelectorAll(".welcome-link")).map((link) => link.textContent)).toEqual(["Browse Plugins..."]);
  });
});
