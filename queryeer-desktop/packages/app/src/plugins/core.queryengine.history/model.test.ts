import { describe, expect, it } from "vitest";
import type { QueryFileRef } from "./api";
import type { QueryHistoryListEntry } from "@queryeer/api/shell/QueryHistory.js";
import {
  connectionOptions,
  DEFAULT_QUERY_HISTORY_FILTER,
  filterQueryHistory,
  formatDuration,
  resultSetLines,
  rowsSummary,
  sqlSummary,
  type QueryHistoryFilter
} from "./model";

const NOW = Date.parse("2026-12-18T12:00:00.000Z");

function entry(id: string, overrides: Partial<QueryHistoryListEntry> = {}): QueryHistoryListEntry {
  return {
    id,
    queryExecutionId: id,
    fileId: "file-1",
    fileName: "a.sql",
    engineId: "jdbc",
    text: "select * from orders",
    intent: "query",
    startedAt: "2026-12-18T11:00:00.000Z",
    status: "completed",
    planCount: 0,
    plansKept: false,
    ...overrides
  };
}

const ENTRIES = [
  entry("a", { connectionName: "Prod", plansKept: true, planCount: 1 }),
  entry("b", { fileId: "file-2", fileUri: "file:///c:/work/other.sql", connectionId: "conn-2", text: "select id from customers with (forceseek)" }),
  entry("c", { status: "failed", connectionName: "Prod", startedAt: "2026-12-01T10:00:00.000Z" }),
  entry("d", { status: "cancelled", startedAt: "2026-10-01T10:00:00.000Z" })
];

function ids(filter: Partial<QueryHistoryFilter>, file: QueryFileRef | null = { fileId: "file-1" }): string[] {
  return filterQueryHistory(ENTRIES, { ...DEFAULT_QUERY_HISTORY_FILTER, ...filter }, { file, nowMs: NOW }).map((item) => item.id);
}

describe("query history filter", () => {
  it("keeps everything by default", () => {
    expect(ids({})).toEqual(["a", "b", "c", "d"]);
  });

  it("filters by file, connection, status and plans", () => {
    expect(ids({ scope: "file" })).toEqual(["a", "c", "d"]);
    expect(ids({ scope: "file" }, null)).toEqual([]);
    // The same saved file in an earlier tab or session
    expect(ids({ scope: "file" }, { fileId: "file-9", fileUri: "file:///c:/work/other.sql" })).toEqual(["b"]);
    expect(ids({ scope: "file" }, { fileId: "file-9" })).toEqual([]);
    expect(ids({ connection: "Prod" })).toEqual(["a", "c"]);
    expect(ids({ connection: "conn-2" })).toEqual(["b"]);
    expect(ids({ status: "completed" })).toEqual(["a", "b"]);
    expect(ids({ status: "failed" })).toEqual(["c", "d"]);
    expect(ids({ withPlanOnly: true })).toEqual(["a"]);
  });

  it("searches every word of the SQL, case ignored", () => {
    expect(ids({ search: "FORCESEEK customers" })).toEqual(["b"]);
    expect(ids({ search: "select nothing" })).toEqual([]);
  });

  it("filters by date range", () => {
    expect(ids({ dateRange: "7d" })).toEqual(["a", "b"]);
    expect(ids({ dateRange: "30d" })).toEqual(["a", "b", "c"]);
  });

  it("lists the connections", () => {
    expect(connectionOptions(ENTRIES)).toEqual(["conn-2", "Prod"]);
  });
});

describe("formatting", () => {
  it("formats durations", () => {
    expect(formatDuration(undefined)).toBe("");
    expect(formatDuration(42)).toBe("42 ms");
    expect(formatDuration(1_234)).toBe("1.23 s");
    expect(formatDuration(42_500)).toBe("42.5 s");
    expect(formatDuration(125_000)).toBe("2 min 5 s");
  });

  it("collapses and cuts SQL", () => {
    expect(sqlSummary("select *\n  from   orders")).toBe("select * from orders");
    expect(sqlSummary("abcdefghij", 5)).toBe("abcd…");
  });
});

describe("rows", () => {
  it("sums up a run's rows and says how many result sets they came in", () => {
    const sets = [{ rowCount: 1000, columnCount: 3 }, { rowCount: 1, columnCount: 1 }];
    expect(rowsSummary({})).toBe("");
    expect(rowsSummary({ rowCount: 7 })).toBe("7");
    expect(rowsSummary({ rowCount: 7, resultSets: [{ rowCount: 7, columnCount: 2 }] })).toBe("7");
    expect(rowsSummary({ resultSets: sets })).toBe(`${(1001).toLocaleString()} in 2 sets`);
    expect(resultSetLines({ resultSets: sets })).toEqual([`#1 ${(1000).toLocaleString()} rows × 3 columns`, "#2 1 row × 1 column"]);
  });
});
