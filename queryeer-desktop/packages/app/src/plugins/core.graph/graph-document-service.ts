import type { GraphDocumentService } from "@queryeer/api/graph/GraphDocumentService";
import type { FilesRegistry } from "@queryeer/api/files/FilesRegistry";
import { getGraphDocumentRepository } from "./GraphDocumentRepository";

/** `context.graphs`. */
export function createGraphDocumentService(files: Pick<FilesRegistry, "getFile" | "markDirty">): GraphDocumentService {
  return {
    setGraph(fileId, graph) {
      const file = files.getFile(fileId);
      if (!file) {
        throw new Error(`graphs.setGraph: no open file ${fileId}`);
      }
      // The dirty notification lets the workspace back up the new content
      getGraphDocumentRepository().seedFile(file, graph, { notifyDirty: true });
      files.markDirty(fileId);
    }
  };
}
