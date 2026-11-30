import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { marketplaceStore } from "../core.marketplace/marketplace-store";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PluginContext } from "@queryeer/api/plugin/Plugin";
import type { MarketplaceState } from "@queryeer/api/plugin/PluginMarketplace";
import {
  corePluginsPlugin,
  PLUGIN_MANAGER_EDITOR_ID,
  PLUGIN_MANAGER_MIME_TYPE,
  PLUGIN_MANAGER_URI,
  PluginManagerEditor,
  listItems
} from "./plugin";

void React;

function makePluginContext(): PluginContext {
  const commands = new Map<string, () => Promise<void> | void>();
  return {
    layout: { registerEditor: vi.fn() },
    commands: {
      registerCommand: vi.fn((command: { id: string; handler: () => Promise<void> | void }) => {
        commands.set(command.id, command.handler);
      })
    },
    menu: { registerMenuItem: vi.fn() },
    files: {
      capabilities: {
        registerCapabilities: vi.fn(),
        registerContentCategory: vi.fn(),
        registerLabel: vi.fn()
      }
    },
    fileMediator: {
      openFile: vi.fn(async () => ({
        fileId: "plugins",
        version: 0,
        uri: PLUGIN_MANAGER_URI,
        mimeType: PLUGIN_MANAGER_MIME_TYPE,
        dirtyVsBackend: false,
        dirtyVsDisk: false,
        diskState: "inSync" as const,
        openedAt: new Date(0).toISOString()
      }))
    },
    _commands: commands
  } as unknown as PluginContext;
}

describe("core.plugins plugin", () => {
  const originalAppShell = window.appShell;
  let rootElement: HTMLDivElement;
  let root: Root;
  let getPluginInventory: ReturnType<typeof vi.fn>;
  let setPluginEnabled: ReturnType<typeof vi.fn>;
  let installPluginFromZip: ReturnType<typeof vi.fn>;
  let uninstallPlugin: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    rootElement = document.createElement("div");
    document.body.appendChild(rootElement);
    root = createRoot(rootElement);
    getPluginInventory = vi.fn(async () => ({
      pluginsDir: "C:/Users/example/AppData/Roaming/queryeer-desktop/plugins",
      lockfilePath: "C:/Users/example/AppData/Roaming/queryeer-desktop/settings/plugins-lock.json",
      safeMode: false,
      plugins: [
        {
          id: "external.one",
          name: "External One",
          version: "1.0.0",
          enabled: true,
          sourcePath: "C:/Users/example/AppData/Roaming/queryeer-desktop/plugins/external-one",
          sourceType: "folder" as const,
          status: "available" as const,
          hasFrontend: true,
          hasBackend: true,
          restartRequired: false
        }
      ]
    }));
    setPluginEnabled = vi.fn(async () => ({ accepted: true, restartRequired: true }));
    installPluginFromZip = vi.fn(async () => ({ accepted: true, restartRequired: true }));
    uninstallPlugin = vi.fn(async () => ({ accepted: true, restartRequired: true, removedPluginId: "external.one" }));
    Object.defineProperty(window, "appShell", {
      configurable: true,
      value: {
        getPluginInventory,
        setPluginEnabled,
        installPluginFromZip,
        uninstallPlugin,
        showDialogOpen: vi.fn(async () => ({ canceled: true, filePaths: [] })),
        getBackendStatus: vi.fn(async () => null)
      }
    });
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    rootElement.remove();
    Object.defineProperty(window, "appShell", {
      configurable: true,
      value: originalAppShell
    });
    vi.clearAllMocks();
  });

  it("registers a managed external plugin editor and command", async () => {
    const context = makePluginContext();
    const commands = (context as unknown as { _commands: Map<string, () => Promise<void> | void> })._commands;

    await corePluginsPlugin.activate(context);

    expect(context.layout.registerEditor).toHaveBeenCalledWith(expect.objectContaining({
      id: PLUGIN_MANAGER_EDITOR_ID,
      supportedMimeTypes: [PLUGIN_MANAGER_MIME_TYPE]
    }));
    expect(context.menu.registerMenuItem).toHaveBeenCalledWith(expect.objectContaining({
      id: "core.menu.tools.plugins",
      commandId: "core.plugins.open"
    }));

    await commands.get("core.plugins.open")?.();

    expect(context.fileMediator.openFile).toHaveBeenCalledWith(PLUGIN_MANAGER_URI, {
      mimeType: PLUGIN_MANAGER_MIME_TYPE,
      editorId: PLUGIN_MANAGER_EDITOR_ID
    });
  });

  it("links each plugin to Observability when a handler is given", async () => {
    const onShowInObservability = vi.fn();
    await act(async () => {
      root.render(<PluginManagerEditor onShowInObservability={onShowInObservability} />);
      await Promise.resolve();
    });

    const link = Array.from(rootElement.querySelectorAll("button")).find((button) => button.textContent === "Show in Observability");
    await act(async () => {
      link?.click();
    });

    expect(onShowInObservability).toHaveBeenCalledWith("external.one");
  });

  it("hides the Observability link without a handler", async () => {
    await act(async () => {
      root.render(<PluginManagerEditor />);
      await Promise.resolve();
    });

    expect(rootElement.textContent).toContain("External One");
    expect(rootElement.textContent).not.toContain("Show in Observability");
  });

  it("renders external inventory and toggles restart-based enablement", async () => {
    await act(async () => {
      root.render(<PluginManagerEditor />);
      await Promise.resolve();
    });

    expect(rootElement.textContent).toContain("External One");
    expect(rootElement.textContent).toContain("Built-in plugins are always active");

    const disableButton = Array.from(rootElement.querySelectorAll("button")).find((button) => button.textContent === "Disable");
    expect(disableButton).toBeDefined();

    await act(async () => {
      disableButton?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(setPluginEnabled).toHaveBeenCalledWith({ pluginId: "external.one", enabled: false });
  });

  it("groups plugins by category, filters them, and shows the selected one's details", async () => {
    const plugin = (id: string, name: string, extra: object) => ({
      id,
      name,
      version: "1.0.0",
      enabled: true,
      sourcePath: `C:/plugins/${id}`,
      sourceType: "folder" as const,
      status: "available" as const,
      hasFrontend: true,
      hasBackend: false,
      categories: [],
      origin: "installed" as const,
      ...extra
    });
    getPluginInventory.mockResolvedValue({
      pluginsDir: "C:/plugins",
      lockfilePath: "C:/settings/plugins-lock.json",
      safeMode: false,
      plugins: [
        plugin("com.example.postgres", "PostgreSQL", { categories: ["jdbc-dialect"], origin: "bundled", description: "PostgreSQL dialect" }),
        plugin("com.example.mongo", "MongoDB", { categories: ["queryengine", "payloadbuilder-catalog"] }),
        plugin("com.example.gone", "Gone", { status: "missing", lastError: "Plugin source is no longer present" })
      ]
    });

    await act(async () => {
      root.render(<PluginManagerEditor />);
      await Promise.resolve();
    });

    const groups = Array.from(rootElement.querySelectorAll(".plugin-manager-group h3")).map((heading) => heading.textContent);
    expect(groups).toEqual(["Query engines", "JDBC dialects", "Other"]);
    const rowText = (row: Element) => row.querySelector(".plugin-manager-row-name")?.textContent;
    expect(Array.from(rootElement.querySelectorAll(".plugin-manager-row")).map(rowText)).toEqual(["MongoDB", "PostgreSQL", "Gone"]);
    expect(rootElement.querySelector(".plugin-manager-row-origin")?.textContent).toBe("Bundled");

    // The first plugin is selected: both of MongoDB's categories are shown
    const details = () => rootElement.querySelector(".plugin-manager-details")?.textContent ?? "";
    expect(details()).toContain("Query engine");
    expect(details()).toContain("Payloadbuilder catalog");

    const problems = Array.from(rootElement.querySelectorAll("button")).find((button) => button.textContent?.startsWith("Problems"));
    expect(problems?.textContent).toBe("Problems 1");
    await act(async () => {
      problems?.click();
    });
    expect(Array.from(rootElement.querySelectorAll(".plugin-manager-row")).map(rowText)).toEqual(["Gone"]);
    expect(details()).toContain("Plugin source is no longer present");

    const all = Array.from(rootElement.querySelectorAll("button")).find((button) => button.textContent?.startsWith("All"));
    await act(async () => {
      all?.click();
    });
    const search = rootElement.querySelector<HTMLInputElement>(".plugin-manager-search")!;
    await act(async () => {
      const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      setValue.call(search, "dialect");
      search.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(Array.from(rootElement.querySelectorAll(".plugin-manager-row")).map(rowText)).toEqual(["PostgreSQL"]);
    expect(details()).toContain("PostgreSQL dialect");
  });

  it("installs from zip and supports uninstall", async () => {
    const showDialogOpen = vi.fn(async () => ({ canceled: false, filePaths: ["C:/downloads/external-one.zip"] }));
    Object.defineProperty(window, "appShell", {
      configurable: true,
      value: {
        getPluginInventory,
        setPluginEnabled,
        installPluginFromZip,
        uninstallPlugin,
        showDialogOpen,
        getBackendStatus: vi.fn(async () => null)
      }
    });

    await act(async () => {
      root.render(<PluginManagerEditor />);
      await Promise.resolve();
    });

    const installButton = Array.from(rootElement.querySelectorAll("button")).find((button) => button.textContent === "Install ZIP");
    expect(installButton).toBeDefined();

    await act(async () => {
      installButton?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(showDialogOpen).toHaveBeenCalled();
    expect(installPluginFromZip).toHaveBeenCalledWith({ zipFilePath: "C:/downloads/external-one.zip" });

    const uninstallButton = Array.from(rootElement.querySelectorAll("button")).find((button) => button.textContent === "Uninstall");
    expect(uninstallButton).toBeDefined();

    await act(async () => {
      uninstallButton?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(uninstallPlugin).toHaveBeenCalledWith({ pluginId: "external.one" });
  });

  it("offers the catalog's update on an installed plugin, and shows the catalog's tabs", async () => {
    const catalogState: MarketplaceState = {
      catalogUrl: "https://plugins.example.test/list.json",
      catalog: {
        fetchedAt: "2026-12-01T10:00:00Z",
        keyId: "catalog-test-1",
        plugins: [
          { id: "external.one", name: "External One", categories: [], installedVersion: "1.0.0", available: { version: "1.1.0" }, update: { version: "1.1.0" } },
          { id: "external.two", name: "External Two", categories: [], available: { version: "0.1.0" } }
        ]
      }
    };
    const getMarketplaceState = vi.fn(async () => catalogState);
    const checkMarketplace = vi.fn(async () => catalogState);
    const installFromMarketplace = vi.fn(async () => ({ accepted: true, restartRequired: true }));
    Object.defineProperty(window, "appShell", {
      configurable: true,
      value: {
        getPluginInventory,
        setPluginEnabled,
        installPluginFromZip,
        uninstallPlugin,
        showDialogOpen: vi.fn(async () => ({ canceled: true, filePaths: [] })),
        getBackendStatus: vi.fn(async () => null),
        getMarketplaceState,
        checkMarketplace,
        installFromMarketplace,
        openExternal: vi.fn(async () => undefined)
      }
    });
    const click = async (text: string) => {
      const button = Array.from(rootElement.querySelectorAll("button")).find((candidate) => candidate.textContent?.startsWith(text));
      expect(button).toBeDefined();
      await act(async () => {
        button?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
        await Promise.resolve();
        await Promise.resolve();
      });
    };

    await act(async () => {
      root.render(<PluginManagerEditor />);
      await Promise.resolve();
    });
    // The installed tab reads the catalog read last, without reading it again
    expect(getMarketplaceState).toHaveBeenCalled();
    expect(checkMarketplace).not.toHaveBeenCalled();
    expect(rootElement.querySelector(".plugin-manager-row-update")?.textContent).toBe("Update");
    expect(rootElement.textContent).toContain("Version 1.1.0 is available.");

    // Updated: the catalog no longer offers it, and the marker goes
    const plugins = catalogState.catalog!.plugins;
    const offered = plugins[0];
    plugins[0] = { ...offered, installedVersion: "1.1.0", update: undefined };
    await click("Update to 1.1.0");
    expect(installFromMarketplace).toHaveBeenCalledWith({ pluginId: "external.one" });
    expect(rootElement.querySelector(".plugin-manager-row-update")).toBeNull();
    expect(rootElement.textContent).not.toContain("Version 1.1.0 is available.");
    plugins[0] = offered;

    await click("Updates");
    expect(checkMarketplace).toHaveBeenCalledWith({ force: false });
    expect(rootElement.textContent).toContain("1 update available");
    expect(rootElement.textContent).not.toContain("Install ZIP");

    await click("Available");
    expect(rootElement.textContent).toContain("External Two");
  });

  it("opens on a requested tab once, then on Installed again", async () => {
    Object.defineProperty(window, "appShell", {
      configurable: true,
      value: {
        getPluginInventory,
        getBackendStatus: vi.fn(async () => null),
        getMarketplaceState: vi.fn(async () => ({ catalogUrl: "https://plugins.example.test/list.json" })),
        checkMarketplace: vi.fn(async () => ({ catalogUrl: "https://plugins.example.test/list.json" })),
        installFromMarketplace: vi.fn()
      }
    });
    const selectedTab = () => rootElement.querySelector('[role="tab"][aria-selected="true"]')?.textContent;
    marketplaceStore.requestTab("updates");

    await act(async () => {
      root.render(<PluginManagerEditor key="first" />);
      await Promise.resolve();
    });
    expect(selectedTab()).toContain("Updates");

    await act(async () => {
      root.render(<PluginManagerEditor key="second" />);
      await Promise.resolve();
    });
    expect(selectedTab()).toContain("Installed");

    // An open Plugin Manager switches when asked
    await act(async () => {
      marketplaceStore.requestTab("available");
      await Promise.resolve();
    });
    expect(selectedTab()).toContain("Available");
  });
});

describe("listItems", () => {
  const installed = (extra: object = {}) => ({
    id: "com.example.one",
    name: "One",
    version: "1.0.0",
    enabled: true,
    sourcePath: "C:/plugins/com.example.one",
    sourceType: "folder" as const,
    status: "available" as const,
    hasFrontend: false,
    hasBackend: true,
    ...extra
  });
  const inventory = (plugins: object[], extra: object = {}) =>
    ({ pluginsDir: "C:/plugins", lockfilePath: "C:/lock.json", safeMode: false, plugins, ...extra }) as never;
  const known = { frontend: true, backend: true, safeMode: false };
  const row = (health: "ok" | "error", reason?: string) =>
    ({ id: "com.example.one", name: "One", dependencies: [], requiredCapabilities: [], providedCapabilities: [], contributions: [], health, backend: { state: health === "ok" ? "activated" : "failed", reason } }) as never;
  const status = (items: ReturnType<typeof listItems>) => items.map(({ health, label, problem, note }) => ({ health, label, problem, note }));

  it("is a problem only when the plugin failed, or when it should have loaded and didn't", () => {
    expect(status(listItems(inventory([installed()]), [row("ok")], known))).toEqual([{ health: "ok", label: "Running", problem: undefined, note: undefined }]);
    expect(status(listItems(inventory([installed()]), [row("error", "boom")], known))[0]).toMatchObject({ health: "error", problem: "boom" });
    expect(status(listItems(inventory([installed()]), [], known))[0]).toMatchObject({ health: "warning", label: "Not loaded" });
    expect(status(listItems(inventory([installed({ status: "missing", lastError: "gone" })]), [], known))[0]).toMatchObject({ health: "error", problem: "gone" });
  });

  it("doesn't call a backend plugin unloaded while the backend's state isn't known", () => {
    expect(status(listItems(inventory([installed()]), [], { ...known, backend: false }))[0]).toMatchObject({ health: "inactive", label: "Checking" });
  });

  it("shows pending restarts, uninstalls, safe mode and disabled plugins as states, not problems", () => {
    expect(status(listItems(inventory([installed({ restartRequired: true })]), [], known))[0]).toMatchObject({ health: "inactive", label: "Restart pending", note: "It loads on the next start." });
    expect(status(listItems(inventory([installed({ restartRequired: true, enabled: false })]), [row("ok")], known))[0]).toMatchObject({
      health: "inactive",
      note: "Disabled; it stops on the next start."
    });
    expect(status(listItems(inventory([installed({ uninstallPending: true, enabled: false, restartRequired: true })]), [], known))[0]).toMatchObject({
      note: "It is uninstalled on the next start."
    });
    expect(status(listItems(inventory([installed()]), [], { ...known, safeMode: true }))[0]).toMatchObject({ health: "inactive", label: "Skipped" });
    expect(status(listItems(inventory([installed({ enabled: false })]), [], known))[0]).toMatchObject({ health: "inactive", label: "Disabled" });
  });

  it("lists a developer folder first and the installed plugin it replaces as replaced", () => {
    const items = listItems(
      inventory([installed()], { developmentPlugins: [{ id: "com.example.one", name: "One (dev)", version: "1.1.0", sourcePath: "C:/dev/one", hasFrontend: false, hasBackend: true }] }),
      [row("ok")],
      known
    );
    expect(items.map((item) => [item.origin, item.label])).toEqual([
      ["development", "Running"],
      ["installed", "Replaced"]
    ]);
  });
});
