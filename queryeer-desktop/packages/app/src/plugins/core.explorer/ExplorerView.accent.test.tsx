import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TabHeaderStyleContribution } from "@queryeer/api/extensions/LayoutExtension";
import type { FileEntity } from "@queryeer/api/files/FileEntity";
import type { FilesRegistry } from "@queryeer/api/files/FilesRegistry";
import type { PluginContext } from "@queryeer/api/plugin/Plugin";
import { ExplorerView } from "./ExplorerView";
import { ExplorerStore } from "./store";

void React;

function file(fileId: string, engineBinding?: FileEntity["engineBinding"]): FileEntity {
  return {
    fileId,
    version: 1,
    uri: `file:///C:/work/${fileId}.sql`,
    mimeType: "application/sql",
    dirtyVsBackend: false,
    dirtyVsDisk: false,
    diskState: "inSync",
    openedAt: "2026-12-01T10:00:00Z",
    engineBinding
  } as FileEntity;
}

/** A query engine's style: its connection's colour on files bound to it, like JDBC's. */
const engineStyle: TabHeaderStyleContribution = {
  id: "engine.connectionColor",
  order: 60,
  render: ({ file: f }) =>
    f.engineBinding?.engineId === "someengine" && f.engineBinding.connectionId === "c1"
      ? { accentColor: "#ff0000" }
      : null
};

/** The MIME type's colour, like core.files', set the pre-0.28 way: the host's class and variable still count. */
const mimeStyle: TabHeaderStyleContribution = {
  id: "mime",
  order: 50,
  render: () => ({ className: "tab-accent", style: { "--tab-accent-color": "#00ff00" } as React.CSSProperties })
};

describe("Explorer's workspace file colours", () => {
  let rootElement: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    rootElement = document.createElement("div");
    document.body.append(rootElement);
    root = createRoot(rootElement);
  });

  afterEach(() => {
    act(() => root.unmount());
    rootElement.remove();
  });

  function render(styles: TabHeaderStyleContribution[] | undefined, files: FileEntity[]) {
    let publish: (files: FileEntity[]) => void = () => undefined;
    const filesRegistry = {
      subscribe: (listener: (files: FileEntity[]) => void) => {
        publish = listener;
        return { dispose: () => undefined };
      },
      capabilities: { hasCapability: () => true }
    } as unknown as FilesRegistry;
    const context = {
      fileMediator: {
        getActiveFileId: () => null,
        onActiveFileChanged: () => ({ dispose: () => undefined }),
        setActiveFileId: vi.fn(),
        setContextFileId: vi.fn()
      },
      layout: styles ? { listTabHeaderStyles: () => styles } : {},
      tooltip: { listTooltipSections: () => [] },
      dialog: { showMessage: vi.fn() }
    } as unknown as PluginContext;

    act(() => root.render(<ExplorerView context={context} filesRegistry={filesRegistry} store={new ExplorerStore()} />));
    act(() => publish(files));
    return [...rootElement.querySelectorAll<HTMLElement>(".explorer-workspace-file")].map((row) =>
      row.style.getPropertyValue("--tab-accent-color")
    );
  }

  it("takes each file's colour from the tab header styles, as its tab does", () => {
    const colours = render([engineStyle, mimeStyle], [
      file("bound", { engineId: "someengine", connectionId: "c1" }),
      file("unbound")
    ]);

    expect(colours).toEqual(["#ff0000", "#00ff00"]);
  });

  it("has no colour without tab header styles", () => {
    expect(render(undefined, [file("bound", { engineId: "someengine", connectionId: "c1" })])).toEqual([""]);
  });

  it("keeps the other styles' colour when one style throws", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const failing: TabHeaderStyleContribution = {
      id: "explorer.test.failing",
      order: 60,
      render: () => {
        throw new Error("boom");
      }
    };

    expect(render([failing, mimeStyle], [file("a")])).toEqual(["#00ff00"]);
    warn.mockRestore();
  });

  it("follows metadata changes, which the rows' list ignores", () => {
    // A style that colours by metadata, e.g. an engine's environment
    const byMetadata: TabHeaderStyleContribution = {
      id: "byMetadata",
      render: ({ file: f }) => (typeof f.metadata?.env === "string" ? { accentColor: f.metadata.env } : null)
    };
    let publish: (files: FileEntity[]) => void = () => undefined;
    const filesRegistry = {
      subscribe: (listener: (files: FileEntity[]) => void) => {
        publish = listener;
        return { dispose: () => undefined };
      },
      capabilities: { hasCapability: () => true }
    } as unknown as FilesRegistry;
    const context = {
      fileMediator: {
        getActiveFileId: () => null,
        onActiveFileChanged: () => ({ dispose: () => undefined }),
        setActiveFileId: vi.fn(),
        setContextFileId: vi.fn()
      },
      layout: { listTabHeaderStyles: () => [byMetadata] },
      tooltip: { listTooltipSections: () => [] },
      dialog: { showMessage: vi.fn() }
    } as unknown as PluginContext;
    const colour = () => rootElement.querySelector<HTMLElement>(".explorer-workspace-file")!.style.getPropertyValue("--tab-accent-color");

    act(() => root.render(<ExplorerView context={context} filesRegistry={filesRegistry} store={new ExplorerStore()} />));
    act(() => publish([{ ...file("a"), metadata: { env: "#111111" } }]));
    expect(colour()).toBe("#111111");

    act(() => publish([{ ...file("a"), metadata: { env: "#222222" } }]));
    // The next render of the explorer, e.g. hovering a row, shows the new colour
    act(() => rootElement.querySelector(".explorer-workspace-file")!.dispatchEvent(new MouseEvent("mouseover", { bubbles: true })));
    expect(colour()).toBe("#222222");
  });
});
