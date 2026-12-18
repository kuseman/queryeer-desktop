import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { QueryOutputArtifact } from "@queryeer/api/backend/Types.js";
import type { QueryHistoryEntry } from "@queryeer/api/shell/QueryHistory.js";

vi.mock("electron", () => ({ ipcMain: { handle: vi.fn() } }));

const { QueryHistoryStore } = await import("./query-history-store.js");

function entry(id: string, overrides: Partial<QueryHistoryEntry> = {}): QueryHistoryEntry {
  return {
    id,
    queryExecutionId: `exec-${id}`,
    fileId: "file-1",
    fileName: "query.sql",
    engineId: "jdbc",
    text: `select ${id}`,
    intent: "query",
    startedAt: "2026-12-18T10:00:00.000Z",
    status: "completed",
    planCount: 0,
    ...overrides
  };
}

function plan(id: string): QueryOutputArtifact {
  return { id, capability: "plan", kind: "graph", graph: { id, vertices: [], edges: [] } };
}

describe("QueryHistoryStore", () => {
  let historyDir: string;

  beforeEach(() => {
    historyDir = join(mkdtempSync(join(tmpdir(), "queryeer-history-")), "query-history");
  });

  afterEach(() => {
    rmSync(join(historyDir, ".."), { recursive: true, force: true });
  });

  it("lists nothing before the first run", async () => {
    const store = new QueryHistoryStore({ historyDir });
    expect(await store.list()).toEqual([]);
  });

  it("lists entries newest first and keeps them across instances", async () => {
    const store = new QueryHistoryStore({ historyDir });
    await store.append(entry("a"));
    await store.append(entry("b"));

    const reopened = new QueryHistoryStore({ historyDir });
    expect((await reopened.list()).map((listed) => listed.id)).toEqual(["b", "a"]);
  });

  it("stores plans apart and returns them", async () => {
    const store = new QueryHistoryStore({ historyDir });
    await store.append(entry("a", { planCount: 1 }), [plan("p1")]);
    await store.append(entry("b"));

    expect((await store.list()).map((listed) => [listed.id, listed.plansKept])).toEqual([["b", false], ["a", true]]);
    expect((await store.getPlans("a"))?.map((artifact) => artifact.id)).toEqual(["p1"]);
    expect(await store.getPlans("b")).toBeNull();
    expect(readFileSync(join(historyDir, "entries.jsonl"), "utf8")).not.toContain("p1");
  });

  it("keeps plans only for the newest entries with plans", async () => {
    const store = new QueryHistoryStore({ historyDir, maxPlans: 2 });
    for (const id of ["a", "b", "c"]) {
      await store.append(entry(id, { planCount: 1 }), [plan(id)]);
    }

    const listed = await store.list();
    expect(listed.map((item) => [item.id, item.plansKept, item.planCount])).toEqual([["c", true, 1], ["b", true, 1], ["a", false, 1]]);
    expect(existsSync(join(historyDir, "plans", "a.json"))).toBe(false);
    expect(await store.getPlans("a")).toBeNull();
  });

  it("drops the oldest entries and their plans once a tenth over the limit", async () => {
    const store = new QueryHistoryStore({ historyDir, maxEntries: 10 });
    await store.append(entry("e0", { planCount: 1 }), [plan("e0")]);
    for (let index = 1; index < 11; index++) {
      await store.append(entry(`e${index}`));
    }
    // A tenth over: all listed, as they are on disk
    expect(await store.list()).toHaveLength(11);
    await store.append(entry("e11"));
    // Rewritten to the limit at 12
    expect((await store.list()).map((item) => item.id).at(-1)).toBe("e2");
    expect(existsSync(join(historyDir, "plans", "e0.json"))).toBe(false);
    await store.append(entry("e12"));

    const listed = await new QueryHistoryStore({ historyDir, maxEntries: 10 }).list();
    expect(listed).toHaveLength(11);
    expect(listed[0]?.id).toBe("e12");
    expect(readFileSync(join(historyDir, "entries.jsonl"), "utf8").trim().split("\n")).toHaveLength(11);
  });

  it("drops runs older than the maximum age, with their plans, also when a later run ended first", async () => {
    const now = Date.parse("2026-12-18T12:00:00.000Z");
    const store = new QueryHistoryStore({ historyDir, maxAgeDays: 30, now: () => now });
    await store.append(entry("old", { startedAt: "2026-10-01T10:00:00.000Z", planCount: 1 }), [plan("old")]);
    expect((await store.list()).map((item) => item.id)).toEqual([]);
    expect(existsSync(join(historyDir, "plans", "old.json"))).toBe(false);

    await store.append(entry("recent", { startedAt: "2026-12-01T10:00:00.000Z" }));
    // A long run that started before "recent" and ended after it
    await store.append(entry("long", { startedAt: "2026-11-30T10:00:00.000Z" }));
    await store.append(entry("today", { startedAt: "2026-12-18T10:00:00.000Z" }));
    expect((await store.list()).map((item) => item.id)).toEqual(["today", "long", "recent"]);

    await store.configure({ maxEntries: 1000, maxPlans: 100, maxAgeDays: 7, maxPlanMegabytes: 0 });
    await store.append(entry("now", { startedAt: "2026-12-18T11:00:00.000Z" }));
    expect((await store.list()).map((item) => item.id)).toEqual(["now", "today"]);
    expect((await new QueryHistoryStore({ historyDir }).list()).map((item) => item.id)).toEqual(["now", "today"]);
  });

  it("keeps the plans within their disk space, the oldest going first and the newest kept", async () => {
    const store = new QueryHistoryStore({ historyDir });
    const big = (id: string): QueryOutputArtifact => ({ ...plan(id), title: "x".repeat(600 * 1024) });
    for (const id of ["a", "b", "c"]) {
      await store.append(entry(id, { planCount: 1 }), [big(id)]);
    }
    // 3 plans of about 0.6 MB, then a small one, in 1 MB: the two newest
    await store.configure({ maxEntries: 1000, maxPlans: 100, maxAgeDays: 0, maxPlanMegabytes: 1 });
    await store.append(entry("d", { planCount: 1 }), [plan("d")]);
    expect((await store.list()).map((item) => [item.id, item.plansKept])).toEqual([["d", true], ["c", true], ["b", false], ["a", false]]);
    expect(existsSync(join(historyDir, "plans", "b.json"))).toBe(false);

    // The sizes of plans written before are read from disk; a plan bigger than the space alone stays while it is the
    // newest, and goes once a newer one comes
    const reopened = new QueryHistoryStore({ historyDir, maxPlanBytes: 1024 });
    await reopened.append(entry("e", { planCount: 1 }), [big("e")]);
    expect((await reopened.list()).slice(0, 3).map((item) => [item.id, item.plansKept])).toEqual([["e", true], ["d", false], ["c", false]]);
    await reopened.append(entry("f", { planCount: 1 }), [plan("f")]);
    expect((await reopened.list()).slice(0, 2).map((item) => [item.id, item.plansKept])).toEqual([["f", true], ["e", false]]);
  });

  it("applies lowered limits at the next run, not while they are typed", async () => {
    const store = new QueryHistoryStore({ historyDir });
    for (let index = 0; index < 5; index++) {
      await store.append(entry(`e${index}`, { planCount: 1, startedAt: "2026-01-01T10:00:00.000Z" }), [plan(`e${index}`)]);
    }
    // "3" on the way to "365" days, and 0 plans while the field is cleared
    await store.configure({ maxEntries: 1000, maxPlans: 0, maxAgeDays: 3, maxPlanMegabytes: 0 });
    await store.configure({ maxEntries: 1000, maxPlans: 100, maxAgeDays: 365, maxPlanMegabytes: 0 });
    expect((await store.list()).every((item) => item.plansKept)).toBe(true);
    expect(await store.list()).toHaveLength(5);

    await store.configure({ maxEntries: 3, maxPlans: 1, maxAgeDays: 0, maxPlanMegabytes: 0 });
    expect(await store.list()).toHaveLength(5);
    await store.append(entry("e5"));
    // A tenth over 3 is 1: 6 entries go down to 3
    expect((await store.list()).map((item) => [item.id, item.plansKept])).toEqual([["e5", false], ["e4", true], ["e3", false]]);
  });

  it("trims nothing until it is told the user's limits, e.g. when settings failed to load", async () => {
    // Kept with the user's 200 plans
    const kept = new QueryHistoryStore({ historyDir, maxPlans: 200 });
    for (let index = 0; index < 101; index++) {
      await kept.append(entry(`e${index}`, { planCount: 1 }), [plan(`e${index}`)]);
    }
    // Started without limits, as main does: its own default would keep 100 plans
    const store = new QueryHistoryStore({ historyDir });
    await store.append(entry("e101", { planCount: 1 }), [plan("e101")]);
    expect((await store.list()).filter((item) => item.plansKept)).toHaveLength(102);

    await store.configure({ maxEntries: 1000, maxPlans: 2, maxAgeDays: 0, maxPlanMegabytes: 0 });
    await store.append(entry("e102"));
    expect((await store.list()).filter((item) => item.plansKept)).toHaveLength(2);
  });

  it("deletes nothing when the history can't be read, and reads it again next time", async () => {
    const store = new QueryHistoryStore({ historyDir, logError: vi.fn() });
    await store.append(entry("a", { planCount: 1 }), [plan("a")]);
    // E.g. locked by a virus scanner: here, a folder where the file should be
    const reopened = new QueryHistoryStore({ historyDir, logError: vi.fn() });
    const entriesFile = join(historyDir, "entries.jsonl");
    const saved = readFileSync(entriesFile, "utf8");
    rmSync(entriesFile);
    mkdirSync(entriesFile);
    await expect(reopened.append(entry("b"))).rejects.toThrow();
    await expect(reopened.list()).rejects.toThrow();
    expect(existsSync(join(historyDir, "plans", "a.json"))).toBe(true);

    rmSync(entriesFile, { recursive: true });
    writeFileSync(entriesFile, saved);
    expect((await reopened.list()).map((item) => [item.id, item.plansKept])).toEqual([["a", true]]);
  });

  it("removes entries with their plans, and clears", async () => {
    const store = new QueryHistoryStore({ historyDir });
    await store.append(entry("a", { planCount: 1 }), [plan("a")]);
    await store.append(entry("b", { planCount: 1 }), [plan("b")]);

    await store.remove(["a"]);
    expect((await store.list()).map((listed) => listed.id)).toEqual(["b"]);
    expect(existsSync(join(historyDir, "plans", "a.json"))).toBe(false);

    await store.clear();
    expect(await store.list()).toEqual([]);
    expect(await new QueryHistoryStore({ historyDir }).list()).toEqual([]);
    expect(existsSync(join(historyDir, "plans", "b.json"))).toBe(false);
  });

  it("skips lines it cannot read and repairs a last line cut short", async () => {
    mkdirSync(historyDir, { recursive: true });
    writeFileSync(join(historyDir, "entries.jsonl"), `${JSON.stringify(entry("a"))}\nnot json\n{"id":"../x"}\n{"id":"b","te`, "utf8");
    const logError = vi.fn();
    const store = new QueryHistoryStore({ historyDir, logError });

    await store.append(entry("c"));

    const reopened = new QueryHistoryStore({ historyDir });
    expect((await reopened.list()).map((listed) => listed.id)).toEqual(["c", "a"]);
    expect(logError).not.toHaveBeenCalled();
  });

  it("cuts long SQL text", async () => {
    const store = new QueryHistoryStore({ historyDir, maxTextLength: 5 });
    await store.append(entry("a", { text: "select 1234" }));
    const [listed] = await store.list();
    expect(listed?.text).toBe("selec");
    expect(listed?.textTruncated).toBe(true);
  });

  it("refuses an entry id that is not a plain file name", async () => {
    const store = new QueryHistoryStore({ historyDir });
    await expect(store.append(entry("../evil"))).rejects.toThrow("Invalid query history entry id");
    expect(await store.getPlans("../evil")).toBeNull();
    // A failed operation doesn't stop the next
    await store.append(entry("ok"));
    expect((await store.list()).map((listed) => listed.id)).toEqual(["ok"]);
  });

  it("runs concurrent appends one at a time", async () => {
    const store = new QueryHistoryStore({ historyDir });
    await Promise.all(["a", "b", "c", "d"].map((id) => store.append(entry(id))));
    const reopened = new QueryHistoryStore({ historyDir });
    expect((await reopened.list()).map((listed) => listed.id)).toEqual(["d", "c", "b", "a"]);
  });
});
