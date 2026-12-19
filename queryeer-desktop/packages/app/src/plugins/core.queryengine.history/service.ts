import type { QueryOutputArtifact } from "@queryeer/api/backend/Types.js";
import { isPlanGraphArtifact } from "../core.queryengine/query-plan/artifact-store";
import type { QueryHistoryRun } from "./api";
import type { QueryHistoryAppendParams, QueryHistoryLimits, QueryHistoryListEntry } from "@queryeer/api/shell/QueryHistory.js";

export type QueryHistoryBackend = Pick<
  Window["appShell"],
  "appendQueryHistory" | "listQueryHistory" | "getQueryHistoryPlans" | "removeQueryHistory" | "clearQueryHistory" | "configureQueryHistory"
>;

/** The renderer's way to the query history in main; tells its listeners when the history changed. */
export class QueryHistoryService {
  private readonly listeners = new Set<() => void>();

  public constructor(private readonly backend: () => QueryHistoryBackend) {}

  public async append(params: QueryHistoryAppendParams): Promise<void> {
    await this.backend().appendQueryHistory(params);
    this.notify();
  }

  /** Newest first. */
  public list(): Promise<QueryHistoryListEntry[]> {
    return this.backend().listQueryHistory();
  }

  public getPlans(entryId: string): Promise<QueryOutputArtifact[] | null> {
    return this.backend().getQueryHistoryPlans(entryId);
  }

  /** A run with its plan graphs (none when they are no longer kept); undefined when it is no longer in the history. */
  public async getRun(entryId: string): Promise<QueryHistoryRun | undefined> {
    const entry = (await this.list()).find((candidate) => candidate.id === entryId);
    if (!entry) {
      return undefined;
    }
    return { entry, plans: ((await this.getPlans(entryId)) ?? []).filter(isPlanGraphArtifact) };
  }

  public async remove(entryIds: string[]): Promise<void> {
    await this.backend().removeQueryHistory(entryIds);
    this.notify();
  }

  public async clear(): Promise<void> {
    await this.backend().clearQueryHistory();
    this.notify();
  }

  /** Applies the limits; what they trim leaves the history at once. */
  public async configure(limits: QueryHistoryLimits): Promise<void> {
    await this.backend().configureQueryHistory(limits);
    this.notify();
  }

  public subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private notify(): void {
    for (const listener of [...this.listeners]) {
      try {
        listener();
      } catch (error) {
        console.error("[queryhistory] A listener failed", error);
      }
    }
  }
}

let instance: QueryHistoryService | undefined;

export function getQueryHistoryService(): QueryHistoryService {
  instance ??= new QueryHistoryService(() => window.appShell);
  return instance;
}
