import { describe, expect, it, vi } from "vitest";
import type { FileEntity } from "@queryeer/api/files/FileEntity";

const invoke = vi.hoisted(() => vi.fn());

vi.mock("./QueryEngineService", () => ({
  getQueryEngineService: () => ({ invoke })
}));

vi.mock("./engine-registration", () => ({
  getRegisteredQueryExecutableEngines: () => []
}));

import { resolveSymbolAtPosition } from "./symbol-action-invoke";

function file(metadata: Record<string, unknown>): FileEntity {
  return {
    fileId: "f1",
    version: 1,
    uri: "file:///C:/work/q.sql",
    mimeType: "application/sql",
    dirtyVsBackend: false,
    dirtyVsDisk: false,
    diskState: "inSync",
    openedAt: "2026-12-01T10:00:00Z",
    engineBinding: { engineId: "someengine", connectionId: "c1" },
    metadata
  } as FileEntity;
}

describe("resolveSymbolAtPosition", () => {
  it("sends the file's database from the generic metadata key, whatever the engine", async () => {
    invoke.mockResolvedValue(null);

    await resolveSymbolAtPosition({ line: 1, column: 1 }, file({ "core.queryengine.database": "sales" }), "select 1");

    expect(invoke).toHaveBeenCalledWith(
      expect.objectContaining({ engineId: "someengine", action: "sql.symbolAtPosition" }),
      { silent: true }
    );
    expect(invoke.mock.calls[0][0].payload).toMatchObject({ connectionId: "c1", database: "sales" });
  });

  it("sends no database when the file has none, or only an engine's own key", async () => {
    invoke.mockReset();
    invoke.mockResolvedValue(null);

    await resolveSymbolAtPosition({ line: 1, column: 1 }, file({ "core.queryengine.jdbc.database": "legacy" }), "select 1");

    expect(invoke.mock.calls[0][0].payload.database).toBeUndefined();
  });
});
