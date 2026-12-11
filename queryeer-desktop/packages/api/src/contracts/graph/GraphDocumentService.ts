import type { GraphDocument } from "./GraphDocument.js";

/** `context.graphs`: the graphs of files shown in Queryeer's graph editor (`GRAPH_DOCUMENT_EDITOR_ID`). Since 0.27. */
export type GraphDocumentService = {
  /**
   * Replaces the graph of an open file, e.g. after a refresh: the graph editor shows the new graph and the file is
   * marked dirty. Throws for a file that isn't open. To create a graph file, pass the graph as JSON in
   * `fileMediator.createUntitledFile({ initialContent })`.
   */
  setGraph(fileId: string, graph: GraphDocument): void;
};
