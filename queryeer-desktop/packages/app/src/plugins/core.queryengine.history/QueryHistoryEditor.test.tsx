import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { QueryHistoryListEntry } from "@queryeer/api/shell/QueryHistory.js";
import { QueryHistoryEditor, type QueryHistoryActions } from "./QueryHistoryEditor";
import { QueryHistoryFilters } from "./QueryHistoryFilters";
import { registerQueryHistoryToolbarAction } from "./toolbar-actions";
import { getQueryHistoryService } from "./service";
import { resetQueryHistoryViewStateForTests, setQueryHistoryScopeFile, updateQueryHistoryFilter } from "./view-state";

void React;
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const NOW = Date.parse("2026-12-18T12:00:00.000Z");

function entry(id: string, overrides: Partial<QueryHistoryListEntry> = {}): QueryHistoryListEntry {
  return {
    id,
    queryExecutionId: id,
    fileId: "file-1",
    fileName: "orders.sql",
    engineId: "jdbc",
    connectionName: "Prod",
    database: "sales",
    text: `select ${id} from orders`,
    intent: "query",
    startedAt: "2026-12-18T11:00:00.000Z",
    durationMs: 1234,
    rowCount: 3,
    status: "completed",
    planCount: 0,
    plansKept: false,
    ...overrides
  };
}

let entries: QueryHistoryListEntry[] = [];
let container: HTMLDivElement;
let root: Root;

function actions(overrides: Partial<QueryHistoryActions> = {}): QueryHistoryActions {
  return {
    goToFile: vi.fn(async () => undefined),
    canGoToFile: (entry) => entry.id !== "b",
    openInNewTab: vi.fn(async () => undefined),
    copySql: vi.fn(async () => undefined),
    showPlan: vi.fn(async () => undefined),
    remove: vi.fn(async () => undefined),
    ...overrides
  };
}

async function render(element: React.ReactElement): Promise<void> {
  await act(async () => {
    root.render(element);
  });
}

function rows(): HTMLTableRowElement[] {
  return [...container.querySelectorAll<HTMLTableRowElement>("tbody tr")];
}

function button(label: string): HTMLButtonElement {
  const found = [...container.querySelectorAll("button")].find((candidate) => candidate.textContent === label);
  if (!found) {
    throw new Error(`No button ${label}`);
  }
  return found;
}

async function click(element: Element, init: MouseEventInit = {}): Promise<void> {
  await act(async () => {
    element.dispatchEvent(new MouseEvent("click", { bubbles: true, ...init }));
  });
}

beforeEach(() => {
  entries = [];
  window.appShell = {
    ...window.appShell,
    listQueryHistory: async () => entries,
    removeQueryHistory: async (ids: string[]) => {
      entries = entries.filter((item) => !ids.includes(item.id));
      return { removed: true };
    }
  } as typeof window.appShell;
  resetQueryHistoryViewStateForTests();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

describe("QueryHistoryEditor", () => {
  it("says when there is no history yet", async () => {
    await render(<QueryHistoryEditor actions={actions()} now={() => NOW} />);
    expect(container.textContent).toContain("No queries yet");
  });

  it("lists runs and previews the selected run's SQL", async () => {
    entries = [entry("b", { status: "failed", error: "Invalid column", durationMs: undefined }), entry("a", { planCount: 1, plansKept: true })];
    await render(<QueryHistoryEditor actions={actions()} now={() => NOW} />);

    expect(rows()).toHaveLength(2);
    expect(rows()[1]?.textContent).toContain("Prod / sales");
    expect(rows()[1]?.textContent).toContain("1.23 s");
    expect(rows()[1]?.textContent).toContain("Plan");
    expect(rows()[0]?.textContent).toContain("Failed");

    await click(rows()[0]!);
    expect(container.querySelector(".qh-preview-sql")?.textContent).toBe("select b from orders");
    expect(container.querySelector(".qh-preview-error")?.textContent).toBe("Invalid column");
  });

  it("keeps the preview's size whether a run is selected or not, and resizes it", async () => {
    entries = [entry("a")];
    await render(<QueryHistoryEditor actions={actions()} now={() => NOW} />);
    const preview = () => container.querySelector<HTMLElement>(".qh-preview")!;
    expect(preview().textContent).toBe("Select a run to see its SQL.");
    expect(preview().style.flexBasis).toBe("35%");
    await click(rows()[0]!);
    expect(preview().style.flexBasis).toBe("35%");

    const divider = container.querySelector<HTMLElement>("[role=separator]")!;
    await act(async () => {
      divider.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true }));
    });
    expect(preview().style.flexBasis).toBe("40%");
    expect(container.querySelector<HTMLElement>(".qh-table-scroll")!.style.flexBasis).toBe("60%");
    expect(divider.getAttribute("aria-valuenow")).toBe("40");
  });

  it("runs the actions on the selected run", async () => {
    entries = [entry("a", { planCount: 1, plansKept: true }), entry("b")];
    const handlers = actions();
    await render(<QueryHistoryEditor actions={handlers} now={() => NOW} />);

    expect(button("Open in New Tab").disabled).toBe(true);
    await click(rows()[0]!);
    await click(button("Open in New Tab"));
    await click(button("Copy SQL"));
    await click(button("Show Plan"));
    await click(button("Go to File"));
    expect(handlers.goToFile).toHaveBeenCalledWith(entries[0]);
    expect(handlers.openInNewTab).toHaveBeenCalledWith(entries[0]);
    expect(handlers.copySql).toHaveBeenCalledWith(entries[0]);
    expect(handlers.showPlan).toHaveBeenCalledWith(entries[0]);

    await click(rows()[1]!);
    expect(button("Show Plan").disabled).toBe(true);
    // Its file was never saved and is closed
    expect(button("Go to File").disabled).toBe(true);
  });

  it("goes to the run's file on double-click and Enter, or opens its SQL when the file can't be gone to", async () => {
    entries = [entry("a"), entry("b")];
    const handlers = actions();
    await render(<QueryHistoryEditor actions={handlers} now={() => NOW} />);

    await act(async () => {
      rows()[0]!.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    });
    expect(handlers.goToFile).toHaveBeenCalledWith(entries[0]);
    // "b" was never saved and is closed
    await act(async () => {
      rows()[1]!.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    });
    expect(handlers.openInNewTab).toHaveBeenCalledWith(entries[1]);

    await click(rows()[0]!);
    await act(async () => {
      rows()[0]!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    expect(handlers.goToFile).toHaveBeenCalledTimes(2);
    expect(handlers.openInNewTab).toHaveBeenCalledTimes(1);
  });

  it("extends a selection with Shift and an arrow key from the row last moved to, and acts on the row last clicked", async () => {
    entries = ["a", "b", "c", "d", "e"].map((id) => entry(id, { fileUri: `file:///c:/work/${id}.sql` }));
    const handlers = actions({ canGoToFile: () => true });
    await render(<QueryHistoryEditor actions={handlers} now={() => NOW} />);
    const key = async (init: KeyboardEventInit) => {
      await act(async () => {
        rows()[0]!.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, ...init }));
      });
    };
    const selectedIds = () => rows().filter((row) => row.getAttribute("aria-selected") === "true").map((row) => row.cells[1]?.textContent);

    await click(rows()[4]!);
    await key({ key: "ArrowUp", shiftKey: true });
    await key({ key: "ArrowUp", shiftKey: true });
    expect(selectedIds()).toHaveLength(3);
    await key({ key: "Enter" });
    expect(handlers.goToFile).toHaveBeenLastCalledWith(entries[2]);

    await click(rows()[0]!);
    await click(rows()[3]!, { ctrlKey: true });
    await click(rows()[1]!, { ctrlKey: true });
    await key({ key: "Enter" });
    expect(handlers.goToFile).toHaveBeenLastCalledWith(entries[1]);
  });

  it("shows the buttons other plugins add, enabled for the selected runs they apply to", async () => {
    entries = [entry("a", { planCount: 1, plansKept: true }), entry("b"), entry("c", { planCount: 1, plansKept: true })];
    const run = vi.fn(async () => undefined);
    const added = registerQueryHistoryToolbarAction({
      id: "test.both",
      label: "Both",
      isEnabled: (selected) => selected.length === 2,
      title: (selected) => `${selected.length} selected`,
      run
    });
    try {
      await render(<QueryHistoryEditor actions={actions()} now={() => NOW} />);
      expect(button("Both").disabled).toBe(true);
      await click(rows()[0]!);
      await click(rows()[2]!, { ctrlKey: true });
      expect(button("Both").title).toBe("2 selected");
      await click(button("Both"));
      expect(run).toHaveBeenCalledWith([entries[0], entries[2]]);
    } finally {
      await act(async () => added.dispose());
    }
    expect(container.textContent).not.toContain("Both");
  });

  it("selects a range with Shift and deletes it", async () => {
    entries = [entry("a"), entry("b"), entry("c")];
    const [first, second] = entries;
    const remove = vi.fn(async (removed: QueryHistoryListEntry[]) => {
      await getQueryHistoryService().remove(removed.map((item) => item.id));
    });
    await render(<QueryHistoryEditor actions={actions({ remove })} now={() => NOW} />);

    await click(rows()[0]!);
    await click(rows()[1]!, { shiftKey: true });
    await click(button("Delete"));
    expect(remove).toHaveBeenCalledWith([first, second]);
    expect(rows().map((row) => row.cells[7]?.textContent)).toEqual(["select c from orders"]);
  });

  it("shows an action's failure", async () => {
    entries = [entry("a")];
    await render(<QueryHistoryEditor actions={actions({ openInNewTab: async () => { throw new Error("Engine gone"); } })} now={() => NOW} />);
    await click(rows()[0]!);
    await click(button("Open in New Tab"));
    expect(container.querySelector(".qh-error")?.textContent).toBe("Engine gone");
  });

  it("keeps showing the chosen connection when its runs are gone", async () => {
    entries = [entry("a", { connectionName: "Dev" })];
    updateQueryHistoryFilter({ connection: "Prod" });
    await render(
      <>
        <QueryHistoryFilters />
        <QueryHistoryEditor actions={actions()} now={() => NOW} />
      </>
    );
    const connection = [...container.querySelectorAll<HTMLSelectElement>("select")][0]!;
    expect(connection.value).toBe("Prod");
    expect(rows()).toHaveLength(0);
  });

  it("follows the filters of the sidebar", async () => {
    entries = [
      entry("a", { text: "select * from customers with (forceseek)" }),
      entry("b", { fileId: "file-2", connectionName: "Test", planCount: 1, plansKept: true })
    ];
    setQueryHistoryScopeFile({ fileId: "file-2" }, "other.sql");
    await render(
      <>
        <QueryHistoryFilters />
        <QueryHistoryEditor actions={actions()} now={() => NOW} />
      </>
    );
    expect(rows()).toHaveLength(2);

    const search = container.querySelector<HTMLInputElement>("input[type=search]")!;
    await act(async () => {
      const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      setValue.call(search, "FORCESEEK");
      search.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(rows().map((row) => row.cells[7]?.textContent)).toEqual(["select * from customers with (forceseek)"]);

    await act(async () => {
      const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      setValue.call(search, "");
      search.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const thisFile = [...container.querySelectorAll<HTMLInputElement>("input[type=radio]")][1]!;
    expect(thisFile.parentElement?.textContent).toContain("other.sql");
    await click(thisFile);
    expect(rows().map((row) => row.cells[1]?.textContent)).toEqual(["orders.sql"]);
    expect(rows()).toHaveLength(1);
    expect(container.textContent).toContain("1 of 2 runs");
  });
});
