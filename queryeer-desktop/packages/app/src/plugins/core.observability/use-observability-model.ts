import { useMemo } from "react";
import type { FileEntity } from "@queryeer/api/files/FileEntity";
import { getQueryEngineService } from "../core.queryengine/QueryEngineService";
import { collectAttention } from "./model";
import { usePluginRuntime } from "./use-plugin-runtime";

/** What the editor and the sidebar menu show, re-read on every poll. */
export function useObservabilityModel(listFiles: () => FileEntity[]) {
  const { backendStatus, tick, refresh, runtime, engines, contributions, rows } = usePluginRuntime();
  // Re-read on every poll: open files and their bindings have no change events here
  const fileMatches = useMemo(
    () => listFiles().map((file) => ({ file, ...getQueryEngineService().getEngineResolverDiagnostics(file.fileId) })),
    [tick]
  );
  const attention = useMemo(
    () => (runtime ? collectAttention(runtime, rows, backendStatus, fileMatches) : []),
    [runtime, rows, backendStatus, fileMatches]
  );

  return { backendStatus, refresh, runtime, engines, contributions, rows, fileMatches, attention };
}
