import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { showWhatsNewAfterUpgrade } from "./plugin";
import { WhatsNewDialogHost } from "./WhatsNewDialogHost";
import { getWhatsNewState, openWhatsNew, resetWhatsNewForTests, setWhatsNewActions, settleWhatsNewDecision, deliverUpgradeReport } from "./whats-new-service";

void React;

const settingsValues = new Map<string, unknown>();
vi.mock("../core.settings/service", () => ({
  getCoreSettingsService: () => ({
    getValue: (id: string) => settingsValues.get(id),
    setValue: vi.fn(async (id: string, value: unknown) => {
      settingsValues.set(id, value);
      return { valid: true };
    }),
    subscribe: () => () => undefined
  }),
  runCoreSettingsOncePerVersion: vi.fn()
}));

const changelog = "## v0.26.0\n\n### Highlights\n\n- **Plugins update** without a new Queryeer.\n\n## v0.25.0\n\n### Highlights\n\n- **Grouped plugins.**\n";

function appShell(extra: object = {}) {
  return {
    getDesktopChangelog: vi.fn(async () => changelog),
    getBundledPluginOutcomes: vi.fn(async () => [{ id: "com.queryeer.kafka", version: "0.2.0", previousVersion: "0.1.0", result: "upgraded" }]),
    getPluginInventory: vi.fn(async () => ({ plugins: [{ id: "com.queryeer.kafka", name: "Kafka" }] })),
    openExternal: vi.fn(),
    ...extra
  };
}

describe("What's New", () => {
  const originalAppShell = window.appShell;
  let rootElement: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    rootElement = document.createElement("div");
    document.body.appendChild(rootElement);
    root = createRoot(rootElement);
    settingsValues.clear();
    Object.defineProperty(window, "appShell", { configurable: true, value: appShell() });
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    rootElement.remove();
    resetWhatsNewForTests();
    Object.defineProperty(window, "appShell", { configurable: true, value: originalAppShell });
  });

  it("shows after an upgrade: every version since the previous one and the plugins it updated", async () => {
    expect(await showWhatsNewAfterUpgrade({ previousVersion: "0.24.0", currentVersion: "0.26.0" }, () => true)).toBe(true);
    expect(getWhatsNewState().content).toEqual({
      currentVersion: "0.26.0",
      previousVersion: "0.24.0",
      versions: [
        { version: "0.26.0", highlights: "- **Plugins update** without a new Queryeer." },
        { version: "0.25.0", highlights: "- **Grouped plugins.**" }
      ],
      updatedPlugins: [{ id: "com.queryeer.kafka", name: "Kafka", version: "0.2.0", previousVersion: "0.1.0" }]
    });
  });

  it("doesn't show on a fresh install, a downgrade, the same version, with the setting off, or with nothing to tell", async () => {
    expect(await showWhatsNewAfterUpgrade({ currentVersion: "0.26.0" }, () => true)).toBe(false);
    expect(await showWhatsNewAfterUpgrade({ previousVersion: "0.27.0", currentVersion: "0.26.0" }, () => true)).toBe(false);
    expect(await showWhatsNewAfterUpgrade({ previousVersion: "0.26.0", currentVersion: "0.26.0" }, () => true)).toBe(false);
    expect(await showWhatsNewAfterUpgrade({ previousVersion: "0.25.0", currentVersion: "0.26.0" }, () => false)).toBe(false);
    Object.defineProperty(window, "appShell", {
      configurable: true,
      value: appShell({ getDesktopChangelog: vi.fn(async () => null), getBundledPluginOutcomes: vi.fn(async () => []) })
    });
    expect(await showWhatsNewAfterUpgrade({ previousVersion: "0.25.0", currentVersion: "0.26.0" }, () => true)).toBe(false);
    expect(getWhatsNewState().open).toBe(false);
  });

  it("renders the highlights, the plugins, and the plugins that need attention; the checkbox turns it off", async () => {
    const openChangelog = vi.fn();
    const openObservability = vi.fn();
    setWhatsNewActions({ openChangelog, openObservability });
    await showWhatsNewAfterUpgrade({ previousVersion: "0.24.0", currentVersion: "0.26.0" }, () => true);
    settleWhatsNewDecision(true);
    await act(async () => {
      root.render(<WhatsNewDialogHost />);
      await deliverUpgradeReport({ appVersion: "0.26.0", plugins: [{ pluginId: "com.example.a", name: "Example", reason: "needs Queryeer 0.27" }] });
    });

    const text = rootElement.textContent ?? "";
    expect(text).toContain("What's new in Queryeer 0.26.0");
    expect(text).toContain("Updated from 0.24.0.");
    expect(text).toContain("Queryeer 0.25.0");
    expect(rootElement.querySelector(".about-markdown-content strong")?.textContent).toBe("Plugins update");
    expect(text).toContain("Kafka 0.1.0 → 0.2.0");
    expect(text).toContain("A plugin needs attention");
    expect(text).toContain("Example: needs Queryeer 0.27");

    const checkbox = rootElement.querySelector<HTMLInputElement>('input[type="checkbox"]');
    expect(checkbox?.checked).toBe(true);
    await act(async () => {
      checkbox?.click();
    });
    expect(settingsValues.get("core.about.whatsNew.showAfterUpgrade")).toBe(false);

    const button = (label: string) => Array.from(rootElement.querySelectorAll("button")).find((candidate) => candidate.textContent === label);
    await act(async () => {
      button("Open Observability")?.click();
    });
    expect(openObservability).toHaveBeenCalled();
    await act(async () => {
      button("Full Changelog")?.click();
    });
    expect(openChangelog).toHaveBeenCalled();
    expect(rootElement.textContent).toBe("");
  });

  it("closes with Escape and says when a version has no highlights", async () => {
    openWhatsNew({ currentVersion: "0.26.0", versions: [], updatedPlugins: [] });
    await act(async () => {
      root.render(<WhatsNewDialogHost />);
    });
    expect(rootElement.textContent).toContain("This version's release notes have no highlights.");
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    });
    expect(getWhatsNewState().open).toBe(false);
  });
});
