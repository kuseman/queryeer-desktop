import { beforeEach, describe, expect, it, vi } from "vitest";
import { createPluginLog } from "./plugin-log";

const consoleState = vi.hoisted(() => ({ addFrontendLogEntry: vi.fn() }));
vi.mock("../../plugins/core.panel.console/console-state", () => consoleState);

describe("context.log", () => {
  beforeEach(() => {
    consoleState.addFrontendLogEntry.mockClear();
  });

  it("writes to the Console with the plugin's id as the source", () => {
    const log = createPluginLog("com.example.plugin");

    log.info("connected");
    log.warn("slow");

    expect(consoleState.addFrontendLogEntry).toHaveBeenNthCalledWith(1, "info", "com.example.plugin", "connected");
    expect(consoleState.addFrontendLogEntry).toHaveBeenNthCalledWith(2, "warn", "com.example.plugin", "slow");
  });

  it("adds an error's message, and passes the error to the developer tools' console", () => {
    const devtools = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const log = createPluginLog("com.example.plugin");
    const failure = new Error("connection refused");

    log.error("Action failed", failure);
    log.error("Action failed");

    expect(consoleState.addFrontendLogEntry).toHaveBeenNthCalledWith(1, "error", "com.example.plugin", "Action failed: connection refused");
    expect(consoleState.addFrontendLogEntry).toHaveBeenNthCalledWith(2, "error", "com.example.plugin", "Action failed");
    expect(devtools).toHaveBeenCalledTimes(1);
    expect(devtools).toHaveBeenCalledWith("[com.example.plugin] Action failed", failure);
    devtools.mockRestore();
  });
});
