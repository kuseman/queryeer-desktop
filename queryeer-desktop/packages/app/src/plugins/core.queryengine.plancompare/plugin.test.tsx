import { describe, expect, it } from "vitest";
import type { FileEntity } from "@queryeer/api/files/FileEntity";
import type { PluginContext } from "@queryeer/api/plugin/Plugin";
import { QUERY_HISTORY_SERVICE, type QueryHistoryApi } from "../core.queryengine.history/api";
import { PLAN_COMPARE_MIME_TYPE } from "./compare-document";
import { findPlanCompareSession, planCompareSessionFor } from "./compare-session";
import { coreQueryPlanComparePlugin } from "./plugin";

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

const history: QueryHistoryApi = {
  list: async () => [],
  getPlans: async () => null,
  subscribe: () => () => undefined,
  open: async () => undefined,
  registerToolbarAction: () => ({ dispose: () => undefined })
};

describe("coreQueryPlanComparePlugin", () => {
  it("reaches the history only through its service, and adds Compare Plans to its toolbar", () => {
    const registered: string[] = [];
    const { context, calls } = fakeContext({
      "context.services.require": () => ({
        ...history,
        registerToolbarAction: (action: { label: string }) => {
          registered.push(action.label);
          return { dispose: () => undefined };
        }
      })
    });
    coreQueryPlanComparePlugin.activate(context);
    expect(calls.get("context.services.require")).toEqual([[QUERY_HISTORY_SERVICE]]);
    expect(registered).toEqual(["Compare Plans"]);
    expect(coreQueryPlanComparePlugin.manifest.dependencies).toContain("core.queryengine.history");
    coreQueryPlanComparePlugin.deactivate?.();
  });

  it("drops a compare tab's session when the tab closes", () => {
    let onFiles: (files: FileEntity[]) => void = () => undefined;
    const { context } = fakeContext({
      "context.services.require": () => history,
      "context.files.subscribe": (listener) => {
        onFiles = listener as typeof onFiles;
        return { dispose: () => undefined };
      }
    });
    coreQueryPlanComparePlugin.activate(context);
    const tab = { fileId: "compare-1", mimeType: PLAN_COMPARE_MIME_TYPE } as FileEntity;
    planCompareSessionFor("compare-1", { entryA: "a", entryB: "b", title: "Compare" }, {
      service: { list: async () => [], getPlans: async () => null },
      compareSupport: () => undefined,
      persist: () => undefined
    });

    onFiles([tab]);
    expect(findPlanCompareSession("compare-1")).toBeDefined();
    onFiles([]);
    expect(findPlanCompareSession("compare-1")).toBeUndefined();
    coreQueryPlanComparePlugin.deactivate?.();
  });
});
