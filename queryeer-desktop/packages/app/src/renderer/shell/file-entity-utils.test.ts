import { describe, expect, it } from "vitest";
import type { FileEntity } from "@queryeer/api/files/FileEntity";
import { filesAreIdenticalForList, filesAreStructurallyIdentical } from "./file-entity-utils";

function makeFile(overrides: Partial<FileEntity> = {}): FileEntity {
  return {
    fileId: "file-1",
    version: 1,
    uri: "file:///query.sql",
    mimeType: "application/sql",
    dirtyVsBackend: false,
    dirtyVsDisk: false,
    diskState: "inSync",
    openedAt: "2026-01-01T00:00:00.000Z",
    ...overrides
  };
}

describe("filesAreStructurallyIdentical", () => {
  it("detects dirty state changes", () => {
    const previous = [makeFile({ dirtyVsDisk: false, version: 1 })];
    const next = [makeFile({ dirtyVsDisk: true, version: 2 })];

    expect(filesAreStructurallyIdentical(previous, next)).toBe(false);
  });

  it("ignores typing-time version changes after the file is dirty", () => {
    const previous = [makeFile({ dirtyVsDisk: true, version: 2 })];
    const next = [makeFile({ dirtyVsDisk: true, version: 20 })];

    expect(filesAreStructurallyIdentical(previous, next)).toBe(true);
  });

  it("detects layout-relevant file changes", () => {
    const previous = [makeFile({ editorId: "core.editor.text" })];
    const next = [makeFile({ editorId: "core.graph.viewer" })];

    expect(filesAreStructurallyIdentical(previous, next)).toBe(false);
  });
});

describe("filesAreIdenticalForList", () => {
  it("ignores metadata, view state and what else a list doesn't show", () => {
    const previous = [makeFile({ metadata: { schedule: "idle" } })];
    expect(filesAreIdenticalForList(previous, [makeFile({ metadata: { schedule: "running", sessionId: "s1" } })])).toBe(true);
    expect(filesAreIdenticalForList(previous, [makeFile({ runtimeViewState: { scroll: 10 } })])).toBe(true);
    expect(filesAreIdenticalForList(previous, [makeFile({ persistentViewState: { folded: [1] } })])).toBe(true);
    expect(filesAreIdenticalForList(previous, [makeFile({ version: 7, editorId: "core.graph.viewer", backupUri: "file:///b", hasRecoveredBackup: true })])).toBe(true);
    expect(filesAreIdenticalForList(previous, [makeFile({ engineBinding: { engineId: "jdbc", connectionId: "pg" } })])).toBe(false);
  });

  it("compares the engine binding by value, and sees what the list shows", () => {
    const bound = (connectionId: string) => [makeFile({ engineBinding: { engineId: "jdbc", connectionId } })];
    expect(filesAreIdenticalForList(bound("pg"), bound("pg"))).toBe(true);
    expect(filesAreIdenticalForList(bound("pg"), bound("mssql"))).toBe(false);
    for (const change of [
      { fileId: "file-2" },
      { uri: "file:///other.sql" },
      { mimeType: "text/plain" },
      { dirtyVsBackend: true },
      { dirtyVsDisk: true },
      { diskState: "deleted" },
      { openedAt: "2026-02-01T00:00:00.000Z" }
    ] as Partial<FileEntity>[]) {
      expect(filesAreIdenticalForList([makeFile()], [makeFile(change)]), JSON.stringify(change)).toBe(false);
    }
    expect(filesAreIdenticalForList([makeFile()], [])).toBe(false);
  });
});
