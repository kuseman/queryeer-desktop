import { describe, expect, it, vi } from "vitest";
import type { LayoutViewContribution } from "@queryeer/api/extensions/LayoutExtension";
import type { PluginContext } from "@queryeer/api/plugin/Plugin";
import { QUERY_HISTORY_SERVICE, type QueryHistoryApi } from "./api";
import { getQueryHistoryViewState, resetQueryHistoryViewStateForTests } from "./view-state";
import { CLEAR_QUERY_HISTORY_COMMAND_ID, OPEN_QUERY_HISTORY_SETTINGS_COMMAND_ID, QUERY_HISTORY_ENABLED_SETTING_ID, coreQueryHistoryPlugin } from "./plugin";

/** A context whose every method is a stand-in returning a disposable, recorded by path. */
function fakeContext(respond: Record<string, (...args: unknown[]) => unknown> = {}) {
  const calls = new Map<string, unknown[][]>();
  const make = (path: string): unknown => new Proxy(function () {}, {
    get: (_target, key) => (typeof key === "string" ? make(`${path}.${key}`) : undefined),
    apply: (_target, _this, args: unknown[]) => {
      calls.set(path, [...(calls.get(path) ?? []), args]);
      return respond[path] ? respond[path](...args) : { dispose: () => undefined };
    }
  });
  return { context: make("context") as PluginContext, calls };
}

describe("coreQueryHistoryPlugin", () => {
  it("puts Clear Query History and a cog to its settings in the filters' panel", async () => {
    const { context, calls } = fakeContext();
    coreQueryHistoryPlugin.activate(context);

    const views = (calls.get("context.layout.registerView") ?? []).map(([view]) => view as LayoutViewContribution);
    const filters = views.find((view) => view.id === "core.queryengine.history.filters");
    expect(filters?.panelActions?.map((action) => action.commandId)).toEqual([CLEAR_QUERY_HISTORY_COMMAND_ID, OPEN_QUERY_HISTORY_SETTINGS_COMMAND_ID]);

    const commands = (calls.get("context.commands.registerCommand") ?? []).map(([command]) => command as { id: string; handler: () => unknown });
    await commands.find((command) => command.id === OPEN_QUERY_HISTORY_SETTINGS_COMMAND_ID)!.handler();
    expect(calls.get("context.settings.open")).toEqual([[QUERY_HISTORY_ENABLED_SETTING_ID]]);
    coreQueryHistoryPlugin.deactivate?.();
  });

  it("clears the history only when the user says Clear", async () => {
    const clearQueryHistory = vi.fn(async () => ({ cleared: true }));
    window.appShell = { ...window.appShell, clearQueryHistory };
    let answer = "cancel";
    const { context, calls } = fakeContext({ "context.dialog.showMessage": async () => ({ action: answer }) });
    coreQueryHistoryPlugin.activate(context);
    const clear = (calls.get("context.commands.registerCommand") ?? [])
      .map(([command]) => command as { id: string; handler: () => Promise<void> })
      .find((command) => command.id === CLEAR_QUERY_HISTORY_COMMAND_ID)!;

    await clear.handler();
    expect(clearQueryHistory).not.toHaveBeenCalled();
    answer = "clear";
    await clear.handler();
    expect(clearQueryHistory).toHaveBeenCalledTimes(1);
    coreQueryHistoryPlugin.deactivate?.();
  });

  it("offers its runs and its toolbar to other plugins as a service", async () => {
    const { context, calls } = fakeContext();
    coreQueryHistoryPlugin.activate(context);
    const [key, create] = (calls.get("context.services.provide") ?? [])[0] as [string, (consumer: unknown) => QueryHistoryApi];
    expect(key).toBe(QUERY_HISTORY_SERVICE);
    const api = create({ pluginId: "core.queryengine.plancompare" });

    await api.open({ withPlanOnly: true });
    expect(getQueryHistoryViewState().filter.withPlanOnly).toBe(true);
    expect(calls.get("context.fileMediator.openFile")?.[0]?.[0]).toBe("queryhistory://history");
    expect(typeof api.registerToolbarAction).toBe("function");
    coreQueryHistoryPlugin.deactivate?.();
    resetQueryHistoryViewStateForTests();
  });
});

vi.mock("../core.settings/service", () => ({ getCoreSettingsService: () => undefined, isCoreSettingsServiceReady: () => false, onCoreSettingsServiceInitialized: () => () => undefined }));
