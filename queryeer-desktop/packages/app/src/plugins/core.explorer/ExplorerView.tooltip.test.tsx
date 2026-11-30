import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FileEntity } from "@queryeer/api/files/FileEntity";
import type { FilesRegistry } from "@queryeer/api/files/FilesRegistry";
import type { PluginContext } from "@queryeer/api/plugin/Plugin";
import { ExplorerView } from "./ExplorerView";
import { ExplorerStore } from "./store";

void React;

function file(metadata: Record<string, unknown> = {}): FileEntity {
  return {
    fileId: "f1",
    version: 1,
    uri: "file:///C:/work/query.sql",
    mimeType: "application/sql",
    dirtyVsBackend: false,
    dirtyVsDisk: false,
    diskState: "inSync",
    openedAt: "2026-12-01T10:00:00Z",
    metadata
  } as FileEntity;
}

describe("Explorer's workspace tooltip", () => {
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

  it("follows the file's metadata, which the row itself ignores", () => {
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
      tooltip: {
        listTooltipSections: () => [
          { id: "session", order: 10, render: ({ file: f }: { file: FileEntity }) => ({ label: "Session Id", value: String(f.metadata?.sessionId ?? "none") }) }
        ]
      },
      dialog: { showMessage: vi.fn() }
    } as unknown as PluginContext;

    act(() => root.render(<ExplorerView context={context} filesRegistry={filesRegistry} store={new ExplorerStore()} />));
    act(() => publish([file()]));
    const row = rootElement.querySelector<HTMLElement>(".explorer-workspace-file");
    expect(row).not.toBeNull();
    act(() => row!.dispatchEvent(new MouseEvent("mouseover", { bubbles: true })));
    const tooltip = () => document.body.querySelector(".tab-tooltip")?.textContent;
    expect(tooltip()).toBe("Session Idnone");

    // A query run writes the session into the metadata while the row is hovered
    act(() => publish([file({ sessionId: "s-42" })]));
    expect(tooltip()).toBe("Session Ids-42");
  });
});
