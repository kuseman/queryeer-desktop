import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import type { PluginContext } from "@queryeer/api/plugin/Plugin";
import type { FileEntity } from "@queryeer/api/files/FileEntity";
import type { GraphDocument } from "@queryeer/api/graph";
import { getGraphDocumentRepository } from "./GraphDocumentRepository";
import { TextField } from "../../renderer/components/Controls";
import { getVisibleVertexIds, setAllVerticesVisible, subscribeToVisibleVertices, toggleVisibleVertex } from "./graph-visible-vertices-store";

/** The sidebar list of the active graph's vertices, to filter them and pick the ones the graph editor shows. */
export function GraphVerticesView({ context }: { context: PluginContext }): ReactNode {
  const [activeFileId, setActiveFileId] = useState<string | null>(() => context.fileMediator.getActiveFileId());
  const [activeFile, setActiveFile] = useState<FileEntity | null>(() => (activeFileId ? context.files.getFile(activeFileId) ?? null : null));
  const [query, setQuery] = useState("");
  const [graph, setGraph] = useState<GraphDocument | null>(() => (activeFile ? getGraphDocumentRepository().getGraphForFile(activeFile) : null));

  useEffect(() => {
    const subscription = context.fileMediator.onActiveFileChanged((id) => setActiveFileId(id));
    return () => subscription.dispose();
  }, [context.fileMediator]);

  useEffect(() => {
    const read = () => {
      const next = activeFileId ? context.files.getFile(activeFileId) ?? null : null;
      // A new object on every change of any file: keep the one we have while this file's identity holds
      setActiveFile((previous) => (previous && next && previous.fileId === next.fileId && previous.uri === next.uri ? previous : next));
    };
    read();
    const subscription = context.files.subscribe(read);
    return () => subscription.dispose();
  }, [activeFileId, context.files]);

  useEffect(() => {
    if (!activeFile) {
      setGraph(null);
      return;
    }
    const repository = getGraphDocumentRepository();
    let disposed = false;
    const unsubscribe = repository.subscribe((fileId) => {
      if (fileId === activeFile.fileId) {
        setGraph(repository.getGraphForFile(activeFile));
      }
    });
    const existing = repository.getGraphForFile(activeFile);
    setGraph(existing);
    if (!existing) {
      void repository.openFile(activeFile).then((loaded) => {
        if (!disposed) {
          setGraph(loaded);
        }
      });
    }
    return () => {
      disposed = true;
      unsubscribe();
    };
  }, [activeFile]);

  const graphId = graph?.id ?? "";
  const [, forceRender] = useState(0);
  useEffect(() => subscribeToVisibleVertices(() => forceRender((n) => n + 1)), []);
  const visibleVertexIds = getVisibleVertexIds(graphId);

  const toggle = useCallback((id: string, visible: boolean) => {
    if (graphId) toggleVisibleVertex(graphId, id, visible);
  }, [graphId]);

  const vertices = useMemo(() => graph?.vertices ?? [], [graph]);

  const filtered = useMemo(() => {
    if (!query) return vertices;
    const q = query.toLowerCase();
    return vertices.filter((v) => v.label.toLowerCase().includes(q));
  }, [vertices, query]);

  const allVisible = graphId ? visibleVertexIds.size > 0 && visibleVertexIds.size === vertices.length : false;

  const handleToggleAll = useCallback(() => {
    if (!graphId) return;
    if (allVisible) {
      for (const v of vertices) toggleVisibleVertex(graphId, v.id, false);
    } else {
      setAllVerticesVisible(graphId, vertices.map((v) => v.id));
    }
  }, [graphId, allVisible, vertices]);

  if (!graph || vertices.length === 0) {
    return (
      <div className="graph-vertices-view">
        <div className="graph-vertices-empty">No graph is active.</div>
      </div>
    );
  }

  return (
    <div className="graph-vertices-view">
      <div className="graph-vertices-search">
        <TextField
          size="small"
          placeholder="Filter vertices..."
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      </div>
      <div className="graph-vertices-count">
        <button type="button" className="graph-vertices-toggle-all" onClick={handleToggleAll}>
          {allVisible ? "Deselect all" : "Select all"}
        </button>
        <span>{visibleVertexIds.size}/{vertices.length}</span>
      </div>
      <div className="graph-vertices-list">
        {filtered.map((v) => (
          <label key={v.id} className="graph-vertices-item">
            <input
              type="checkbox"
              checked={visibleVertexIds.has(v.id)}
              onChange={(e) => toggle(v.id, e.target.checked)}
            />
            <span className="graph-vertices-item-label">{v.label}</span>
          </label>
        ))}
      </div>
    </div>
  );
}
