import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

void React;

let connections: unknown[] = [];
const listeners = new Set<() => void>();
vi.mock("./jdbc-settings", () => ({ getConfiguredJdbcConnections: () => connections }));
const settings = {
  subscribe: (listener: () => void) => {
    listeners.add(listener);
    return { dispose: () => void listeners.delete(listener) };
  }
};

const { JdbcConnectWelcome } = await import("./JdbcConnectWelcome");

describe("JdbcConnectWelcome", () => {
  let rootElement: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    rootElement = document.createElement("div");
    document.body.append(rootElement);
    root = createRoot(rootElement);
    connections = [];
  });

  afterEach(() => {
    act(() => root.unmount());
    rootElement.remove();
  });

  it("offers a connection while there is none, and goes once one is added", () => {
    const openSettings = vi.fn();
    act(() => root.render(<JdbcConnectWelcome settings={settings} openSettings={openSettings} />));
    const link = rootElement.querySelector<HTMLButtonElement>(".welcome-link");
    expect(link?.textContent).toBe("Add a Database Connection...JDBC");
    act(() => link?.click());
    expect(openSettings).toHaveBeenCalled();

    connections = [{ id: "pg" }];
    act(() => listeners.forEach((listener) => listener()));
    expect(rootElement.innerHTML).toBe("");
  });

  it("unsubscribes when it goes", () => {
    act(() => root.render(<JdbcConnectWelcome settings={settings} openSettings={vi.fn()} />));
    expect(listeners.size).toBe(1);
    act(() => root.unmount());
    expect(listeners.size).toBe(0);
    root = createRoot(rootElement);
  });
});
