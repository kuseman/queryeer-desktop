import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LayoutWelcomeContribution } from "@queryeer/api/extensions/LayoutExtension";
import { EditorPane } from "./EditorPane";
import { WelcomeLink, WelcomePage } from "./WelcomePage";
import { NewFileLinks, RecentFileLinks } from "../core.files/WelcomeEntries";
import { LearnWelcome } from "../core.about/LearnWelcome";

void React;

describe("welcome page", () => {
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

  const entry = (id: string, section: LayoutWelcomeContribution["section"], order: number, text: string | null): LayoutWelcomeContribution => ({
    id,
    ...(section ? { section } : {}),
    order,
    render: () => (text === null ? null : <span>{text}</span>)
  });

  it("puts entries in their sections by order, in two columns, and the rest as cards below", () => {
    act(() => {
      root.render(
        <WelcomePage
          welcomes={[
            entry("open", "start", 20, "Open"),
            entry("new", "start", 10, "New"),
            entry("learn", "learn", 10, "Docs"),
            entry("recent", "recent", 10, null),
            entry("card", undefined, 0, "A plugin's card")
          ]}
        />
      );
    });
    const columns = Array.from(rootElement.querySelectorAll(".welcome-column")).map((column) =>
      Array.from(column.querySelectorAll(".welcome-section h2")).map((heading) => heading.textContent)
    );
    // Recent has an entry that renders nothing: CSS hides the section; Connect and Plugins have none at all
    expect(columns).toEqual([["Start", "Recent"], ["Learn"]]);
    expect(rootElement.querySelector(".welcome-section-start")?.textContent).toBe("StartNewOpen");
    expect(rootElement.querySelector(".welcome-section-recent .welcome-entry")?.childElementCount).toBe(0);
    expect(rootElement.querySelector(".welcome-card")?.textContent).toBe("A plugin's card");
  });

  it("shows in the first editor group only", () => {
    const pane = (editorGroupIndex: number) => (
      <EditorPane
        activeFile={null}
        activeEditor={null}
        editorInstanceContext={{ editorInstanceId: "x", editorGroupId: "g", editorGroupIndex, editorGroupCount: 2, isActiveEditorGroup: true }}
        welcomes={[entry("new", "start", 10, "New")]}
      />
    );
    act(() => root.render(pane(1)));
    expect(rootElement.querySelector(".welcome-page")).toBeNull();
    act(() => root.render(pane(0)));
    expect(rootElement.querySelector(".welcome-page")).not.toBeNull();
  });

  it("offers New for each type, then Open, and the recent files by name and folder", async () => {
    const onNew = vi.fn();
    const onOpen = vi.fn();
    const open = vi.fn(async () => undefined);
    const icon = () => <svg />;
    const load = vi.fn(async () =>
      Array.from({ length: 10 }, (_, index) => ({ uri: `file:///C:/work/q${index}.sql`, lastOpenedAt: "2026-12-01T10:00:00Z" }))
    );
    await act(async () => {
      root.render(
        <>
          <NewFileLinks options={[{ mimeType: "application/sql", label: "SQL Query", icon }]} onNew={onNew} onOpen={onOpen} />
          <RecentFileLinks load={load} open={open} />
        </>
      );
    });
    const links = Array.from(rootElement.querySelectorAll(".welcome-link"));
    expect(links.map((link) => link.textContent).slice(0, 4)).toEqual(["New SQL Query", "Open File...", "q0.sqlC:\\work", "q1.sqlC:\\work"]);
    // Eight recent files at most
    expect(links).toHaveLength(2 + 8);
    act(() => (links[0] as HTMLButtonElement).click());
    expect(onNew).toHaveBeenCalledWith("application/sql");
    // By URI, and the list is read again afterwards: opening a missing file may remove it
    await act(async () => (links[3] as HTMLButtonElement).click());
    expect(open).toHaveBeenCalledWith("file:///C:/work/q1.sql");
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("shows a crashed entry's error in its section", () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const Crashing = () => {
      throw new Error("bad connection setting");
    };
    act(() => root.render(<WelcomePage welcomes={[{ id: "crashing", section: "connect", render: () => <Crashing /> }]} />));
    const entry = rootElement.querySelector(".welcome-section-connect .welcome-entry");
    expect(entry?.childElementCount).toBe(1);
    expect(entry?.textContent).toContain("bad connection setting");
    vi.restoreAllMocks();
  });

  it("renders nothing without recent files", async () => {
    await act(async () => root.render(<RecentFileLinks load={async () => []} open={vi.fn(async () => undefined)} />));
    expect(rootElement.innerHTML).toBe("");
  });

  it("offers What's New for this version, shortcuts, the documentation and About", async () => {
    const whatsNew = vi.fn();
    await act(async () => {
      root.render(<LearnWelcome appVersion={async () => "0.26.0"} whatsNew={whatsNew} shortcuts={vi.fn()} documentation={vi.fn()} about={vi.fn()} />);
    });
    expect(Array.from(rootElement.querySelectorAll(".welcome-link")).map((link) => link.textContent)).toEqual([
      "What's Newin 0.26.0",
      "Keyboard Shortcuts",
      "DocumentationGitHub",
      "About Queryeer"
    ]);
    act(() => rootElement.querySelector<HTMLButtonElement>(".welcome-link")?.click());
    expect(whatsNew).toHaveBeenCalled();
  });

  it("draws a codicon by name or an element", () => {
    act(() => {
      root.render(
        <>
          <WelcomeLink icon="file" label="A" onClick={vi.fn()} />
          <WelcomeLink icon={<svg data-testid="own" />} label="B" onClick={vi.fn()} />
        </>
      );
    });
    expect(rootElement.querySelector(".codicon-file")).not.toBeNull();
    expect(rootElement.querySelector(".welcome-link-icon svg")).not.toBeNull();
  });
});
