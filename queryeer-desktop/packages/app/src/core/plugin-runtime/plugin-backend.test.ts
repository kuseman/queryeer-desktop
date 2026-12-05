import { BACKEND_NOT_READY, BackendNotReadyError, isBackendNotReadyError } from "@queryeer/api/backend/BackendNotReadyError";
import type { PluginBackendError } from "@queryeer/api/plugin/PluginBackend";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createPluginBackend } from "./plugin-backend";

const securityMocks = vi.hoisted(() => ({
  getCoreSecurityServiceMock: vi.fn<() => unknown>(() => null)
}));

vi.mock("../../plugins/core.security/service", () => ({
  getCoreSecurityService: securityMocks.getCoreSecurityServiceMock
}));

function status(state: "healthy" | "starting") {
  return async () => ({
    mode: "mock-stdio" as const,
    state,
    supportedCapabilities: [],
    activeExecutionIds: [],
    recentExecutions: [],
    backendLogs: []
  });
}

/** The core tests run in node: a window holding only the shell calls plugin-backend uses. */
function stubShell(appShell: Partial<Window["appShell"]>): void {
  vi.stubGlobal("window", { appShell });
}

describe("createPluginBackend", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    securityMocks.getCoreSecurityServiceMock.mockReset();
    securityMocks.getCoreSecurityServiceMock.mockReturnValue(null);
    vi.restoreAllMocks();
  });

  it("calls the plugin's own backend action and resolves to its result", async () => {
    const invokeBackendPlugin = vi.fn(async () => ({ result: { topics: ["orders"] } }));
    stubShell({ getBackendStatus: status("healthy"), invokeBackendPlugin });

    const result = await createPluginBackend("com.example.kafka").invoke<{ topics: string[] }>("topics.list", { connectionId: "local" });

    expect(result).toEqual({ topics: ["orders"] });
    expect(invokeBackendPlugin).toHaveBeenCalledWith({ pluginId: "com.example.kafka", action: "topics.list", payload: { connectionId: "local" } }, undefined);
  });

  it("stops waiting when the signal aborts, and doesn't call when it already did", async () => {
    let answer: (value: { result: unknown }) => void = () => undefined;
    const invokeBackendPlugin = vi.fn(() => new Promise<{ result: unknown }>((resolve) => (answer = resolve)));
    stubShell({ getBackendStatus: status("healthy"), invokeBackendPlugin });
    const backend = createPluginBackend("com.example.mongodb");

    const controller = new AbortController();
    const pending = backend.invoke("serverStatus.sample", undefined, { signal: controller.signal });
    await vi.waitFor(() => expect(invokeBackendPlugin).toHaveBeenCalledTimes(1));
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: "AbortError", code: "ABORTED" });
    // The late answer is dropped
    answer({ result: { time: 1 } });

    await expect(backend.invoke("serverStatus.sample", undefined, { signal: controller.signal })).rejects.toMatchObject({ code: "ABORTED" });
    expect(invokeBackendPlugin).toHaveBeenCalledTimes(1);

    // Not aborted: answers as usual
    invokeBackendPlugin.mockImplementation(async () => ({ result: { time: 2 } }));
    await expect(backend.invoke("serverStatus.sample", undefined, { signal: new AbortController().signal })).resolves.toEqual({ time: 2 });
  });

  it("passes a timeout on", async () => {
    const invokeBackendPlugin = vi.fn(async () => ({ result: null }));
    stubShell({ getBackendStatus: status("healthy"), invokeBackendPlugin });

    await expect(createPluginBackend("com.example.kafka").invoke("topics.list", undefined, { timeoutMs: 30_000 })).resolves.toBeUndefined();
    expect(invokeBackendPlugin).toHaveBeenCalledWith({ pluginId: "com.example.kafka", action: "topics.list" }, { timeoutMs: 30_000 });
  });

  it("rejects with the backend's message", async () => {
    const invokeBackendPlugin = vi.fn(async () => ({ error: { code: "VALIDATION", message: "Kafka connection 'x' was not found" } }));
    stubShell({ getBackendStatus: status("healthy"), invokeBackendPlugin });

    const rejection = createPluginBackend("com.example.kafka").invoke("topics.list");
    await expect(rejection).rejects.toThrow("Kafka connection 'x' was not found");
    await expect(rejection).rejects.toMatchObject({ code: "VALIDATION" });
  });

  it("rejects without calling while the backend isn't up", async () => {
    const invokeBackendPlugin = vi.fn(async () => ({ result: {} }));
    stubShell({ getBackendStatus: status("starting"), invokeBackendPlugin });

    await expect(createPluginBackend("com.example.kafka").invoke("topics.list")).rejects.toBeInstanceOf(BackendNotReadyError);
    expect(invokeBackendPlugin).not.toHaveBeenCalled();
  });

  it("rejects with a code a plugin's own copy of the API recognises", async () => {
    stubShell({ getBackendStatus: status("starting"), invokeBackendPlugin: vi.fn() });

    const error = await createPluginBackend("com.example.kafka")
      .invoke("topics.list")
      .catch((e: unknown) => e);
    expect((error as PluginBackendError).code).toBe(BACKEND_NOT_READY);
    expect(isBackendNotReadyError(error)).toBe(true);
    // As from another copy of the class: only the code is shared
    expect(isBackendNotReadyError(Object.assign(new Error("not up"), { code: BACKEND_NOT_READY }))).toBe(true);
    expect(isBackendNotReadyError(new Error("Backend is not up and running yet"))).toBe(false);
  });

  it("retries through the vault when the security session is closed, asking only when not silent", async () => {
    const invokeBackendPlugin = vi
      .fn()
      .mockResolvedValueOnce({ error: { code: "SECURITY_SESSION_CLOSED", message: "Vault locked" } })
      .mockResolvedValueOnce({ result: "ok" });
    const withVaultRetry = vi.fn(async (operation: () => Promise<unknown>, options: { interactive: boolean }) => {
      try {
        return await operation();
      } catch (error) {
        expect(String(error)).toContain("SECURITY_SESSION_CLOSED");
        expect(options.interactive).toBe(false);
        return await operation();
      }
    });
    securityMocks.getCoreSecurityServiceMock.mockReturnValue({ withVaultRetry });
    stubShell({ getBackendStatus: status("healthy"), invokeBackendPlugin });

    await expect(createPluginBackend("com.example.kafka").invoke("connection.test", {}, { silent: true })).resolves.toBe("ok");
    expect(invokeBackendPlugin).toHaveBeenCalledTimes(2);
  });
});
