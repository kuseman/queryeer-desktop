import type { Disposable } from "@queryeer/api/editor/EditorApi";
import type { FileEntity } from "@queryeer/api/files/FileEntity";
import type { NativeQueryPlanSupport, QueryPlanCompareRun, QueryPlanCompareSupport } from "@queryeer/api/queryengine/NativeQueryEngineExtension";
import { getQueryEngineMimeOwner } from "../../../core/plugin-runtime/QueryEngineMimeRegistry";

type Registration = { engineId: string; support: NativeQueryPlanSupport; subscription?: Disposable };

const registrations: Registration[] = [];
const listeners = new Set<() => void>();
let version = 0;

function notify(): void {
  version++;
  for (const listener of [...listeners]) {
    listener();
  }
}

/** An engine's files can show query plans when `support` says so; see `NativeQueryEngineRegistry.registerQueryPlanSupport`. */
export function registerQueryPlanSupport(engineId: string, support: NativeQueryPlanSupport): Disposable {
  const normalizedEngineId = engineId.trim();
  if (normalizedEngineId.length === 0) {
    throw new Error("registerQueryPlanSupport requires an engineId");
  }
  // Subscribed first: when subscribe throws, nothing stays registered
  const registration: Registration = { engineId: normalizedEngineId, support, subscription: support.subscribe?.(notify) };
  registrations.push(registration);
  notify();
  let disposed = false;
  return {
    dispose: () => {
      if (disposed) {
        return;
      }
      disposed = true;
      registration.subscription?.dispose();
      const index = registrations.indexOf(registration);
      if (index >= 0) {
        registrations.splice(index, 1);
      }
      notify();
    }
  };
}

/** Called when what `supportsQueryPlan` answers may have changed. */
export function subscribeQueryPlanSupport(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Changes whenever the listeners of `subscribeQueryPlanSupport` are called, for `useSyncExternalStore`. */
export function getQueryPlanSupportVersion(): number {
  return version;
}

/** How to compare the run's plans: from the first registration of its engine that says; one that throws says nothing. */
export function getQueryPlanCompareSupport(run: QueryPlanCompareRun): QueryPlanCompareSupport | undefined {
  for (const registration of registrations) {
    const compare = registration.engineId === run.engineId ? registration.support.compare : undefined;
    if (!compare) {
      continue;
    }
    try {
      const support = typeof compare === "function" ? compare(run) : compare;
      if (support) {
        return support;
      }
    } catch (error) {
      console.error(`[queryengine] Query plan compare support of engine ${run.engineId} failed`, error);
    }
  }
  return undefined;
}

/**
 * The engine a file's query plans come from: its bound engine, or else the engine that owns its MIME type, which runs
 * a file not bound yet (e.g. a new `.mongo` file before a connection is picked), as completion and hover do.
 */
export function queryPlanEngineId(file: FileEntity | null | undefined): string | undefined {
  if (!file) {
    return undefined;
  }
  return file.engineBinding?.engineId ?? getQueryEngineMimeOwner(file.mimeType);
}

/**
 * Whether the file's engine can show its query plans (the `hasActiveQueryPlanDialect` context value, for the active
 * file); a registration that throws counts as no.
 */
export function supportsQueryPlan(file: FileEntity | null | undefined): boolean {
  const engineId = queryPlanEngineId(file);
  if (!file || !engineId) {
    return false;
  }
  return registrations.some((registration) => {
    if (registration.engineId !== engineId) {
      return false;
    }
    try {
      return registration.support.supportsQueryPlan(file) === true;
    } catch (error) {
      console.error(`[queryengine] Query plan support of engine ${engineId} failed`, error);
      return false;
    }
  });
}
