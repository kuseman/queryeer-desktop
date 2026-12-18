import { useMemo } from "react";
import type { OutputContext } from "@queryeer/api/queryengine/OutputExtension";
import type { PluginContext } from "@queryeer/api/plugin/Plugin";
import { getOutputRegistry } from "../output/OutputRegistry";
import { QUERY_PLAN_OUTPUT_ID } from "./constants";
import { createQueryPlanAssistantContextContributions, createQueryPlanAssistantTools } from "./assistant-tools";
import { getQueryPlanInteractionStore } from "./interaction-store";
import { QueryPlanStatements } from "./QueryPlanStatements";
import outputGraphIconUrl from "./output.svg";
import "./output.css";

const artifactViewStateIds = new WeakMap<object, number>();
let nextArtifactViewStateId = 1;

function getArtifactViewStateKey(context: OutputContext, artifact: OutputContext["artifacts"][number]): string {
  // Plan graph ids are deterministic per statement, so object identity separates executions.
  let instanceId = artifactViewStateIds.get(artifact);
  if (instanceId === undefined) {
    instanceId = nextArtifactViewStateId++;
    artifactViewStateIds.set(artifact, instanceId);
  }
  return [
    "query-plan",
    context.outputSessionId ?? "default-session",
    context.fileId ?? "unknown-file",
    artifact.id,
    artifact.graph.id,
    instanceId
  ].join(":");
}

export function registerQueryPlanOutput(context: PluginContext): void {
  const queryPlanInteractionStore = getQueryPlanInteractionStore();

  for (const contribution of createQueryPlanAssistantContextContributions(context)) {
    context.assistant.registerContextContribution(contribution);
  }
  for (const tool of createQueryPlanAssistantTools(context)) {
    context.assistant.registerToolContribution(tool);
  }

  getOutputRegistry().register({
    id: QUERY_PLAN_OUTPUT_ID,
    capability: "plan",
    mode: "adhoc",
    title: "Plan",
    icon: outputGraphIconUrl,
    priority: 50,
    render: (outputContext) => <QueryPlanGraphOutput context={outputContext} interactionStore={queryPlanInteractionStore} />
  });
}

function QueryPlanGraphOutput({
  context,
  interactionStore
}: {
  context: OutputContext;
  interactionStore: ReturnType<typeof getQueryPlanInteractionStore>;
}): JSX.Element {
  const artifacts = useMemo(
    () => context.artifacts.filter((candidate) => candidate.kind === "graph" && candidate.capability === "plan" && Boolean(candidate.graph)),
    [context.artifacts]
  ) as Array<OutputContext["artifacts"][number] & { graph: NonNullable<OutputContext["artifacts"][number]["graph"]> }>;

  if (artifacts.length === 0) {
    return <div className="graph-output-empty">Query plan feature was reported, but no graph artifact was provided.</div>;
  }
  return (
    <QueryPlanStatements
      plans={artifacts}
      viewStateKey={(artifact) => getArtifactViewStateKey(context, artifact)}
      interactionStore={interactionStore}
    />
  );
}
