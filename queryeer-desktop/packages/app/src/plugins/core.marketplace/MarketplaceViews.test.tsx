import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MarketplaceState } from "@queryeer/api/plugin/PluginMarketplace";
import { MarketplaceStore, useMarketplace, type MarketplaceBridge } from "./marketplace-store";
import { AvailableView, UpdatesView } from "./MarketplaceViews";
import { marketplaceState, plugin } from "./test-fixtures";

void React;

const kafka = plugin("com.queryeer.kafka", {
  name: "Kafka",
  installedVersion: "0.2.0",
  available: { version: "0.3.0", releaseNotesUrl: "https://example.test/kafka/0.3.0" },
  update: { version: "0.3.0", releaseNotesUrl: "https://example.test/kafka/0.3.0" }
});
const mongo = plugin("com.queryeer.mongodb", { name: "MongoDB", installedVersion: "0.1.0", available: { version: "0.2.0" }, update: { version: "0.2.0" } });
const postgres = plugin("com.queryeer.jdbc.postgres", {
  name: "PostgreSQL",
  description: "PostgreSQL connections",
  categories: ["jdbc-dialect"],
  repository: "https://github.example.test/plugins",
  available: { version: "0.2.0", size: 3 * 1024 * 1024, publishedAt: "2026-11-29T10:00:00Z" }
});
const future = plugin("com.queryeer.future", { name: "Future", unavailableReason: "1.0.0 needs Queryeer >=0.30.0, not 0.26.0" });

describe("marketplace views", () => {
  let rootElement: HTMLDivElement;
  let root: Root;
  let state: MarketplaceState;
  let main: MarketplaceBridge;
  let store: MarketplaceStore;
  const openExternal = vi.fn();

  beforeEach(async () => {
    (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    rootElement = document.createElement("div");
    document.body.appendChild(rootElement);
    root = createRoot(rootElement);
    state = marketplaceState([kafka, mongo, postgres, future]);
    main = {
      getMarketplaceState: vi.fn(async () => state),
      checkMarketplace: vi.fn(async () => state),
      installFromMarketplace: vi.fn(async () => ({ accepted: true, restartRequired: true }))
    };
    store = new MarketplaceStore(() => main);
    await store.load();
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    rootElement.remove();
    vi.clearAllMocks();
  });

  async function render(view: "updates" | "available", onInstalled = vi.fn()) {
    function Harness() {
      const snapshot = useMarketplace(store);
      return view === "updates" ? (
        <UpdatesView snapshot={snapshot} store={store} onInstalled={onInstalled} openExternal={openExternal} />
      ) : (
        <AvailableView snapshot={snapshot} store={store} onInstalled={onInstalled} openExternal={openExternal} />
      );
    }
    await act(async () => {
      root.render(<Harness />);
    });
    return onInstalled;
  }

  function button(text: string): HTMLButtonElement | undefined {
    return Array.from(rootElement.querySelectorAll("button")).find((candidate) => candidate.textContent === text);
  }

  async function click(element: HTMLElement | undefined) {
    expect(element).toBeDefined();
    await act(async () => {
      element!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      await Promise.resolve();
      await Promise.resolve();
    });
  }

  it("lists the updates and installs one", async () => {
    const onInstalled = await render("updates");
    expect(rootElement.textContent).toContain("2 updates available");
    expect(rootElement.textContent).toContain("Kafka 0.2.0 → 0.3.0");
    expect(rootElement.textContent).toContain("Plugin catalog published");

    await click(button("Release notes"));
    expect(openExternal).toHaveBeenCalledWith("https://example.test/kafka/0.3.0");

    state = marketplaceState([{ ...kafka, installedVersion: "0.3.0", update: undefined }, mongo, postgres, future]);
    await click(button("Update"));
    expect(main.installFromMarketplace).toHaveBeenCalledWith({ pluginId: "com.queryeer.kafka" });
    expect(onInstalled).toHaveBeenCalled();
    expect(rootElement.textContent).toContain("Installed. Restart Queryeer to use it.");
    expect(rootElement.textContent).toContain("1 update available");
  });

  it("updates all, one after the other, and shows why one was refused", async () => {
    main.installFromMarketplace = vi.fn(async ({ pluginId }) =>
      pluginId === "com.queryeer.mongodb" ? { accepted: false, restartRequired: false, reason: "The download doesn't match the catalog's sha256" } : { accepted: true, restartRequired: true }
    );
    await render("updates");
    await click(button("Update All"));
    await act(async () => {
      await vi.waitFor(() => expect(main.installFromMarketplace).toHaveBeenCalledTimes(2));
    });
    expect(vi.mocked(main.installFromMarketplace).mock.calls.map(([params]) => params.pluginId)).toEqual(["com.queryeer.kafka", "com.queryeer.mongodb"]);
    expect(rootElement.textContent).toContain("The download doesn't match the catalog's sha256");
  });

  it("says when everything is up to date, and when the catalog couldn't be read", async () => {
    state = marketplaceState([postgres], { error: "The plugin catalog isn't signed" });
    await store.load();
    await render("updates");
    expect(rootElement.textContent).toContain("All installed plugins are up to date.");
    expect(rootElement.textContent).toContain("The plugin catalog couldn't be read; this is the one read before. The plugin catalog isn't signed");

    await click(button("Check Now"));
    expect(main.checkMarketplace).toHaveBeenCalledWith({ force: true });
  });

  it("lists the plugins not installed by category, with details, and installs one", async () => {
    const onInstalled = await render("available");
    expect(rootElement.textContent).toContain("JDBC dialects");
    expect(rootElement.textContent).not.toContain("Kafka");
    expect(rootElement.textContent).toContain("PostgreSQL connections");
    expect(rootElement.textContent).toContain("3.0 MB");

    await click(button("Repository"));
    expect(openExternal).toHaveBeenCalledWith("https://github.example.test/plugins");
    await click(button("Install"));
    expect(main.installFromMarketplace).toHaveBeenCalledWith({ pluginId: "com.queryeer.jdbc.postgres" });
    expect(onInstalled).toHaveBeenCalled();
    expect(rootElement.textContent).toContain("Installed. Restart Queryeer to use it.");
  });

  it("shows why a plugin can't be used, without an install button", async () => {
    await render("available");
    const futureRow = Array.from(rootElement.querySelectorAll(".plugin-manager-row")).find((row) => row.textContent?.includes("Future"));
    await click(futureRow as HTMLElement);
    expect(rootElement.textContent).toContain("This Queryeer can't use it: 1.0.0 needs Queryeer >=0.30.0, not 0.26.0.");
    expect(button("Install")).toBeUndefined();
  });
});
