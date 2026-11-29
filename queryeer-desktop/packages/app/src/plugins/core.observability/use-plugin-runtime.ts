import { useMemo } from "react";
import { getRegisteredQueryExecutableEngines } from "../core.queryengine/engine-registration";
import { buildPluginRows, collectContributions } from "./model";
import { getRuntimeData } from "./runtime-data";
import { useObservabilityPolling } from "./use-observability-data";

/**
 * Each plugin's runtime: whether its frontend and backend loaded and why not, its health and its contributions,
 * re-read on every poll while a view uses it. Observability and the Plugin Manager both show it.
 */
export function usePluginRuntime() {
  const { backendStatus, tick, refresh } = useObservabilityPolling();

  // The frontend state has no change events: re-read it on every poll
  const runtime = useMemo(() => getRuntimeData(), [tick]);
  const engines = useMemo(() => getRegisteredQueryExecutableEngines(), [tick]);
  const contributions = useMemo(() => (runtime ? collectContributions(runtime, engines) : []), [runtime, engines]);
  const rows = useMemo(() => (runtime ? buildPluginRows(runtime, backendStatus, contributions) : []), [runtime, backendStatus, contributions]);

  return { backendStatus, tick, refresh, runtime, engines, contributions, rows };
}
