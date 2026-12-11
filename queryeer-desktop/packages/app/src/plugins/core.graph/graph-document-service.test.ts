import { beforeEach, describe, expect, it, vi } from "vitest";
import type { FileEntity } from "@queryeer/api/files/FileEntity";
import type { GraphDocument } from "@queryeer/api/graph";
import { createGraphDocumentService } from "./graph-document-service";
import { getGraphDocumentRepository } from "./GraphDocumentRepository";

const file: FileEntity = {
  fileId: "file-1",
  version: 0,
  uri: "untitled:Schema.qjdbcgraph",
  mimeType: "application/vnd.example.graph",
  dirtyVsBackend: false,
  dirtyVsDisk: true,
  diskState: "inSync",
  openedAt: new Date().toISOString()
};
const graph: GraphDocument = { id: "graph-1", vertices: [{ id: "v1", label: "Orders" }], edges: [] };

describe("context.graphs", () => {
  beforeEach(() => {
    getGraphDocumentRepository().clearForTests();
  });

  it("shows a new graph for an open file and marks it dirty", () => {
    const files = { getFile: vi.fn((id: string) => (id === file.fileId ? file : undefined)), markDirty: vi.fn() };
    const changed = vi.fn();
    const dirty = vi.fn();
    getGraphDocumentRepository().subscribe(changed);
    getGraphDocumentRepository().onContentDirty(dirty);

    createGraphDocumentService(files).setGraph(file.fileId, graph);

    expect(getGraphDocumentRepository().getGraphForFile(file)).toEqual(graph);
    expect(changed).toHaveBeenCalledWith(file.fileId);
    expect(dirty).toHaveBeenCalledWith(file.fileId, expect.stringContaining('"graph-1"'));
    expect(files.markDirty).toHaveBeenCalledWith(file.fileId);
  });

  it("throws for a file that isn't open", () => {
    const files = { getFile: vi.fn(() => undefined), markDirty: vi.fn() };

    expect(() => createGraphDocumentService(files).setGraph("missing", graph)).toThrow("no open file");
    expect(files.markDirty).not.toHaveBeenCalled();
  });
});
