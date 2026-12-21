import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FileEntity } from "@queryeer/api/files/FileEntity";
import { EditorNoticeBar } from "./EditorNoticeBar";
import { registerEditorNoticeProvider } from "./editor-notices";

describe("EditorNoticeBar", () => {
  let container: HTMLDivElement;
  let root: Root;
  const file = { fileId: "a", mimeType: "application/sql" } as FileEntity;

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("shows the file's notice with its action, and goes when the provider no longer gives one", () => {
    let missing = true;
    let changed: () => void = () => undefined;
    const run = vi.fn();
    const registration = registerEditorNoticeProvider({
      getNotice: (candidate) =>
        missing && candidate.mimeType === "application/sql"
          ? { title: "No query engine for SQL files", message: "Install it", severity: "warning", action: { label: "Open Plugin Manager", run } }
          : undefined,
      subscribe: (listener) => {
        changed = listener;
        return () => undefined;
      }
    });

    try {
      act(() => root.render(<EditorNoticeBar file={file} />));
      expect(container.querySelector(".text-editor-notice-warning")?.textContent).toContain("No query engine for SQL files");
      act(() => container.querySelector("button")!.click());
      expect(run).toHaveBeenCalledTimes(1);

      missing = false;
      act(() => changed());
      expect(container.querySelector(".text-editor-notice")).toBeNull();
    } finally {
      registration.dispose();
    }
  });

  it("renders nothing without a provider or a file", () => {
    act(() => root.render(<EditorNoticeBar file={undefined} />));
    expect(container.innerHTML).toBe("");
  });
});
