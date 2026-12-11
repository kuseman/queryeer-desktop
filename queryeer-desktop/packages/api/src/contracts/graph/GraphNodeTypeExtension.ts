import type { Disposable } from "../editor/EditorApi.js";
import type { ComponentType, CSSProperties } from "react";
import type { GraphLayoutDirection, GraphVertex } from "./GraphDocument.js";

export type GraphVertexNodeData = {
  vertex: GraphVertex;
  direction?: GraphLayoutDirection;
  iconResolver?: (label?: string, kind?: string) => string | undefined;
};

export type GraphNodeTypeProps = {
  data: GraphVertexNodeData;
  selected: boolean;
};

export type GraphNodeTypeComponent = ComponentType<GraphNodeTypeProps>;

/** A side of a node; the same values as React Flow's `Position`. Since 0.27. */
export type GraphHandlePosition = "top" | "right" | "bottom" | "left";

/**
 * Props of `context.components.GraphHandle`, a point on a node type's component where edges start (`"source"`) or end
 * (`"target"`). An edge's `sourceHandle` and `targetHandle` name a handle by its `id`. Since 0.27.
 */
export type GraphHandleProps = {
  type: "source" | "target";
  position: GraphHandlePosition;
  id?: string;
  className?: string;
  style?: CSSProperties;
  isConnectable?: boolean;
};

export type GraphNodeTypeContribution = {
  kind: string | string[];
  component: GraphNodeTypeComponent;
};

export type GraphNodeTypeRegistry = {
  registerNodeType(contribution: GraphNodeTypeContribution): Disposable;
  unregisterNodeType(kind: string): void;
  getComponent(kind: string): GraphNodeTypeComponent | undefined;
  getAll(): ReadonlyMap<string, GraphNodeTypeComponent>;
};
