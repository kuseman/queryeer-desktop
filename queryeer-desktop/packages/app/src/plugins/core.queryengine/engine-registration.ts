import type { FilesRegistry } from "@queryeer/api/files/FilesRegistry";
import type { Disposable } from "@queryeer/api/editor/EditorApi";
import type {
  NativeQueryEngineContribution,
  NativeQueryEngineRegistry
} from "@queryeer/api/queryengine/NativeQueryEngineExtension";
import { getQueryEngineService } from "./QueryEngineService";
import { registerQueryEditorStatusItem } from "./query-editor-status-registry";
import { registerQueryEditorHeaderItem } from "./query-editor-header-registry";
import { registerQueryPlanSupport } from "./query-plan/plan-support";
import { getOutputRegistry } from "./output/OutputRegistry";
import {
  getQueryEngineMimeOwner,
  registerQueryEngineMimeOwner
} from "../../core/plugin-runtime/QueryEngineMimeRegistry";

type QueryExecutableRegistration = {
  engineId: string;
  mimeTypes: string[];
};

const registrations: QueryExecutableRegistration[] = [];
const registrationListeners = new Set<() => void>();
let registrationSnapshot: QueryExecutableRegistration[] = [];

export function getRegisteredQueryExecutableEngines(): QueryExecutableRegistration[] {
  return registrationSnapshot;
}

export function subscribeRegisteredQueryExecutableEngines(listener: () => void): () => void {
  registrationListeners.add(listener);
  return () => registrationListeners.delete(listener);
}

function emitRegistrationsChanged(): void {
  const merged = new Map<string, Set<string>>();
  for (const entry of registrations) {
    const mimeTypes = merged.get(entry.engineId) ?? new Set<string>();
    entry.mimeTypes.forEach((mimeType) => mimeTypes.add(mimeType));
    merged.set(entry.engineId, mimeTypes);
  }
  registrationSnapshot = [...merged].map(([engineId, mimeTypes]) => ({ engineId, mimeTypes: [...mimeTypes] }));
  for (const listener of registrationListeners) {
    listener();
  }
}

function sanitizeRegisteredEngineBindings(files: FilesRegistry): void {
  for (const file of files.listFiles()) {
    const owner = getQueryEngineMimeOwner(file.mimeType);
    if (owner && file.engineBinding && file.engineBinding.engineId !== owner) {
      // Engine registration normally precedes workspace hydration. For a late claim,
      // frontend routing is corrected immediately; a stale backend session remains until
      // the next mediator bind, but execution routing and engine state come from the frontend.
      files.updateFile(file.fileId, { engineBinding: undefined });
    }
  }
}

export function registerQueryExecutableEngine(
  files: FilesRegistry,
  registration: NativeQueryEngineContribution
): Disposable {
  const mimeTypes = [...new Set(registration.mimeTypes)];
  const entry = { engineId: registration.engineId, mimeTypes };
  const mimeOwnerRegistration = registerQueryEngineMimeOwner(registration.engineId, mimeTypes);
  registrations.push(entry);
  emitRegistrationsChanged();

  sanitizeRegisteredEngineBindings(files);

  const capabilityRegistrations: Disposable[] = [];
  for (const mimeType of mimeTypes) {
    capabilityRegistrations.push(files.capabilities.registerCapabilities(mimeType, ["queryexecutable"]));
  }

  const unregisterResolver = getQueryEngineService().registerEngineResolver(
    ({ fileId }) => {
      if (!fileId) {
        return undefined;
      }
      const file = files.getFile(fileId);
      if (!file) {
        return undefined;
      }
      if (mimeTypes.includes(file.mimeType)) {
        return registration.engineId;
      }
      return undefined;
    },
    { id: `queryengine.${registration.engineId}.mime` }
  );
  return {
    dispose: () => {
      unregisterResolver();
      capabilityRegistrations.forEach((capability) => capability.dispose());
      mimeOwnerRegistration.dispose();
      sanitizeRegisteredEngineBindings(files);
      const index = registrations.indexOf(entry);
      if (index >= 0) {
        registrations.splice(index, 1);
        emitRegistrationsChanged();
      }
    }
  };
}

export function createNativeQueryEngineRegistry(files: FilesRegistry): NativeQueryEngineRegistry {
  return {
    registerEngine: (contribution) => registerQueryExecutableEngine(files, contribution),
    invoke: async <TResult>(params: Parameters<NativeQueryEngineRegistry["invoke"]>[0], options?: Parameters<NativeQueryEngineRegistry["invoke"]>[1]) => {
      return await getQueryEngineService().invoke(params, options) as TResult;
    },
    registerExecutionContextProvider: (engineId, provider) => {
      const unregister = getQueryEngineService().registerExecutionContextProvider((params) => {
        if (params.engineId !== engineId) {
          return undefined;
        }
        return provider({ ...params, engineId });
      });
      return { dispose: unregister };
    },
    onQueryEvent: (engineId, listener) => {
      const unregister = getQueryEngineService().onQueryEvent((event, context) => {
        if (context?.engineId === engineId) {
          listener(event, { ...context, engineId });
        }
      });
      return { dispose: unregister };
    },
    registerQueryPlanSupport,
    registerEditorHeaderItem: registerQueryEditorHeaderItem,
    registerEditorStatusItem: registerQueryEditorStatusItem,
    execute: ({ fileId, text, outputId, format, engineId, engineState }) => {
      if (!fileId?.trim()) {
        throw new Error("queryEngines.execute requires a fileId");
      }
      if ((engineId !== undefined || engineState !== undefined) && (!engineId?.trim() || engineState === undefined || text === undefined)) {
        throw new Error("queryEngines.execute requires engineId, engineState and text together");
      }
      getQueryEngineService().requestExecute({
        fileIdOverride: fileId,
        ...(engineId ? { engineOverride: { engineId, engineState } } : {}),
        ...(text !== undefined ? { textOverride: text } : {}),
        // A blank output or format means the user's choice
        ...(outputId?.trim() ? { outputIdOverride: outputId } : {}),
        ...(format?.trim() ? { formatOverride: format } : {})
      });
    },
    executeAndCollect: async ({ engineId, text, engineState, options }) => {
      if (!engineId?.trim()) {
        throw new Error("queryEngines.executeAndCollect requires an engineId");
      }
      // A run of its own, not of a file: no editor or file state takes part
      return getQueryEngineService().executeAndCollect({
        engineId,
        fileId: crypto.randomUUID(),
        text,
        ...(engineState !== undefined ? { engineState } : {}),
        ...(options !== undefined ? { options } : {})
      });
    },
    getOutputs: () =>
      getOutputRegistry().getSelectablePrimaryContributors().map((contributor) => ({ id: contributor.id, title: contributor.title })),
    readLargeValue: async (ref) => {
      if (typeof ref !== "string" || !ref.trim()) {
        throw new Error("queryEngines.readLargeValue requires the cell's ref");
      }
      return window.appShell.readBackendLargeValue({ ref });
    }
  };
}
