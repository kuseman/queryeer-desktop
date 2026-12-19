import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { JdbcDialectDriverState } from "@queryeer/api/queryengine/JdbcDriverExtension";

void React;

// The plugin context's `jdbcDrivers`
const service = vi.hoisted(() => ({
  state: "missing" as JdbcDialectDriverState,
  listeners: new Set<() => void>(),
  getDriverState: vi.fn(),
  getDriver: vi.fn(),
  subscribeToDriverStates: vi.fn(),
  installDriver: vi.fn(async () => {}),
  openDriverSettings: vi.fn(),
  restartBackend: vi.fn(async () => {})
}));

vi.mock("./jdbc-context", async () => {
  const { testControls } = await import("./jdbc-test-controls");
  return { getJdbcPluginContext: () => ({ components: testControls, jdbcDrivers: service }) };
});

import { JdbcDriverNotice } from "./JdbcDriverNotice";

describe("JdbcDriverNotice", () => {
  let element: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    service.state = "missing";
    service.listeners.clear();
    service.getDriverState.mockImplementation(() => service.state);
    service.getDriver.mockImplementation((dialectId: string) => (dialectId === "sqlite" ? { dialectId, displayName: "SQLite JDBC Driver" } : undefined));
    service.subscribeToDriverStates.mockImplementation((listener: () => void) => {
      service.listeners.add(listener);
      return { dispose: () => service.listeners.delete(listener) };
    });
    service.installDriver.mockClear();
    service.openDriverSettings.mockClear();
    service.restartBackend.mockClear();
    element = document.createElement("div");
    document.body.appendChild(element);
    root = createRoot(element);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    element.remove();
  });

  const render = async (readonly = false) => {
    await act(async () => {
      root.render(<JdbcDriverNotice dialectId="sqlite" readonly={readonly} manualHint={<span>Place it in libShared/</span>} />);
    });
  };

  const changeState = async (state: JdbcDialectDriverState) => {
    service.state = state;
    await act(async () => {
      for (const listener of service.listeners) listener();
    });
  };

  it("offers to install a missing driver, then to restart the backend", async () => {
    await render();
    expect(element.textContent).toContain("SQLite JDBC Driver isn't installed");
    const install = element.querySelector("button")!;
    expect(install.textContent).toBe("Install driver");

    await act(async () => install.click());
    expect(service.installDriver).toHaveBeenCalledWith("sqlite");

    await changeState("restartPending");
    expect(element.textContent).toContain("works after the backend restarts");
    await act(async () => element.querySelector("button")!.click());
    expect(service.restartBackend).toHaveBeenCalled();

    await changeState("installed");
    expect(element.textContent).toBe("");
  });

  it("shows where to place a driver core doesn't manage", async () => {
    service.state = "unmanaged";
    await render();
    expect(element.textContent).toBe("Place it in libShared/");
  });

  it("sends a driver whose files don't match to the driver settings", async () => {
    service.state = "incomplete";
    await render();
    expect(element.textContent).toContain("files don't match");
    await act(async () => element.querySelector("button")!.click());
    expect(service.openDriverSettings).toHaveBeenCalled();
  });

  it("doesn't install from a read-only editor", async () => {
    await render(true);
    expect(element.querySelector("button")!.disabled).toBe(true);
  });
});
