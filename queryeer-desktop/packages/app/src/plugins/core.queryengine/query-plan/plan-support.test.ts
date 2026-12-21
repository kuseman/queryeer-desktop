import { describe, expect, it, vi } from "vitest";
import type { FileEntity } from "@queryeer/api/files/FileEntity";
import { registerQueryEngineMimeOwner } from "../../../core/plugin-runtime/QueryEngineMimeRegistry";
import { getQueryPlanCompareSupport, getQueryPlanSupportVersion, queryPlanEngineId, registerQueryPlanSupport, subscribeQueryPlanSupport, supportsQueryPlan } from "./plan-support";

function createFile(overrides: Partial<FileEntity> = {}): FileEntity {
  return {
    fileId: "file-1",
    version: 1,
    uri: "file:///tmp/test.sql",
    mimeType: "application/sql",
    dirtyVsBackend: false,
    dirtyVsDisk: false,
    diskState: "inSync",
    openedAt: new Date().toISOString(),
    ...overrides
  };
}

describe("query plan support", () => {
  it("asks the registrations of the file's engine", () => {
    const registration = registerQueryPlanSupport("engine-a", { supportsQueryPlan: (file) => file.metadata?.plans === true });
    try {
      expect(supportsQueryPlan(createFile({ engineBinding: { engineId: "engine-a" }, metadata: { plans: true } }))).toBe(true);
      expect(supportsQueryPlan(createFile({ engineBinding: { engineId: "engine-a" }, metadata: { plans: false } }))).toBe(false);
      // Another engine's file, an unbound one, none
      expect(supportsQueryPlan(createFile({ engineBinding: { engineId: "engine-b" }, metadata: { plans: true } }))).toBe(false);
      expect(supportsQueryPlan(createFile({ metadata: { plans: true } }))).toBe(false);
      expect(supportsQueryPlan(undefined)).toBe(false);
    } finally {
      registration.dispose();
    }
    expect(supportsQueryPlan(createFile({ engineBinding: { engineId: "engine-a" }, metadata: { plans: true } }))).toBe(false);
  });

  it("supports a file when any registration for its engine does, and a throwing one counts as no", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const failing = registerQueryPlanSupport("engine-c", { supportsQueryPlan: () => { throw new Error("broken"); } });
    const file = createFile({ engineBinding: { engineId: "engine-c" } });
    try {
      expect(supportsQueryPlan(file)).toBe(false);
      const accepting = registerQueryPlanSupport("engine-c", { supportsQueryPlan: () => true });
      expect(supportsQueryPlan(file)).toBe(true);
      accepting.dispose();
    } finally {
      failing.dispose();
      error.mockRestore();
    }
  });

  it("notifies on registration, on the engine's own changes and on dispose, and stops listening to the engine", () => {
    const listener = vi.fn();
    const unsubscribe = subscribeQueryPlanSupport(listener);
    let engineListener: (() => void) | undefined;
    const engineSubscription = { dispose: vi.fn(() => { engineListener = undefined; }) };
    const versionBefore = getQueryPlanSupportVersion();

    const registration = registerQueryPlanSupport("engine-d", {
      supportsQueryPlan: () => true,
      subscribe: (next) => {
        engineListener = next;
        return engineSubscription;
      }
    });
    expect(listener).toHaveBeenCalledTimes(1);
    engineListener?.();
    expect(listener).toHaveBeenCalledTimes(2);

    registration.dispose();
    registration.dispose();
    expect(engineSubscription.dispose).toHaveBeenCalledTimes(1);
    expect(listener).toHaveBeenCalledTimes(3);
    expect(getQueryPlanSupportVersion()).toBe(versionBefore + 3);
    unsubscribe();
  });

  it("leaves nothing registered when the engine's subscribe throws", () => {
    expect(() => registerQueryPlanSupport("engine-e", {
      supportsQueryPlan: () => true,
      subscribe: () => { throw new Error("broken"); }
    })).toThrow("broken");
    expect(supportsQueryPlan(createFile({ engineBinding: { engineId: "engine-e" } }))).toBe(false);
  });

  it("takes a file without a binding as its MIME type's engine's, as running it does", () => {
    const owner = registerQueryEngineMimeOwner("engine-mime", ["application/x-plans"]);
    const support = registerQueryPlanSupport("engine-mime", { supportsQueryPlan: () => true });
    try {
      const unbound = createFile({ uri: "file:///tmp/test.plans", mimeType: "application/x-plans" });

      expect(queryPlanEngineId(unbound)).toBe("engine-mime");
      expect(supportsQueryPlan(unbound)).toBe(true);
      expect(queryPlanEngineId(createFile({ mimeType: "application/x-plans", engineBinding: { engineId: "engine-other" } }))).toBe("engine-other");
      expect(queryPlanEngineId(createFile({ mimeType: "text/plain" }))).toBeUndefined();
      expect(supportsQueryPlan(createFile({ mimeType: "text/plain" }))).toBe(false);
    } finally {
      support.dispose();
      owner.dispose();
    }
  });

  it("requires an engine id", () => {
    expect(() => registerQueryPlanSupport(" ", { supportsQueryPlan: () => true })).toThrow("engineId");
  });

  it("gives an engine's compare support, the same for every run or by the run", () => {
    const fixed = { metrics: [{ propertyId: "x", direction: "lowerIsBetter" as const }] };
    const byConnection = { metrics: [{ propertyId: "y", direction: "neutral" as const }] };
    const registrations = [
      registerQueryPlanSupport("engine-plain", { supportsQueryPlan: () => true }),
      registerQueryPlanSupport("engine-fixed", { supportsQueryPlan: () => true, compare: fixed }),
      registerQueryPlanSupport("engine-runs", { supportsQueryPlan: () => true, compare: (run) => (run.connectionId === "conn-1" ? byConnection : undefined) }),
      registerQueryPlanSupport("engine-broken", { supportsQueryPlan: () => true, compare: () => { throw new Error("broken"); } })
    ];
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      expect(getQueryPlanCompareSupport({ engineId: "engine-plain" })).toBeUndefined();
      expect(getQueryPlanCompareSupport({ engineId: "engine-fixed" })).toBe(fixed);
      expect(getQueryPlanCompareSupport({ engineId: "engine-runs", connectionId: "conn-1" })).toBe(byConnection);
      expect(getQueryPlanCompareSupport({ engineId: "engine-runs", connectionId: "conn-2" })).toBeUndefined();
      expect(getQueryPlanCompareSupport({ engineId: "engine-broken" })).toBeUndefined();
      expect(error).toHaveBeenCalled();
    } finally {
      error.mockRestore();
      registrations.forEach((registration) => registration.dispose());
    }
  });
});
