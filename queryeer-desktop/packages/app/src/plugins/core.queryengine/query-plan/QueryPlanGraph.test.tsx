import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getQueryPlanInteractionStore } from "./interaction-store";
import { resolveQueryPlanOperatorIcon } from "./icons";
import { testPlan } from "./test-plans";

const viewer = vi.hoisted(() => ({ props: undefined as Record<string, unknown> | undefined }));
// The graph viewer draws with React Flow, which jsdom can't
vi.mock("../../core.graph/GraphViewer", () => ({
  GraphViewer: (props: Record<string, unknown>) => {
    viewer.props = props;
    return <div data-testid="graph" />;
  }
}));

const { QueryPlanGraph, QueryPlanMessage } = await import("./QueryPlanGraph");

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  viewer.props = undefined;
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

describe("QueryPlanGraph", () => {
  it("draws a plan with the operators' icons, in the query plans' selection store", async () => {
    const graph = testPlan("plan", { id: "r0", label: "Index Seek", table: "Orders" });
    const onSelectionChanged = vi.fn();
    await act(async () => root.render(<QueryPlanGraph graph={graph} viewStateKey="key-1" initialPropertiesPanelCollapsed onSelectionChanged={onSelectionChanged} />));
    expect(viewer.props).toMatchObject({
      graph,
      viewStateKey: "key-1",
      iconResolver: resolveQueryPlanOperatorIcon,
      interactionStore: getQueryPlanInteractionStore(),
      initialPropertiesPanelCollapsed: true,
      onSelectionChanged
    });
  });
});

describe("QueryPlanMessage", () => {
  it("says why there is no plan as an alert, and that it is read without one", async () => {
    await act(async () => root.render(<QueryPlanMessage alert>Gone</QueryPlanMessage>));
    expect(container.querySelector("[role=alert]")?.textContent).toBe("Gone");
    await act(async () => root.render(<QueryPlanMessage>Reading…</QueryPlanMessage>));
    expect(container.querySelector("[role=alert]")).toBeNull();
    expect(container.textContent).toBe("Reading…");
  });
});
