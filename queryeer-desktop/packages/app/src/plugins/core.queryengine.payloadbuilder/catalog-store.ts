import type { FilesRegistry } from "@queryeer/api/files/FilesRegistry";
import {
  applyEngineStatePatch,
  isEngineStateCurrent,
  emptyCatalogDocument,
  readDocumentFromFile,
  setSelectedEnvironmentId,
  setInstanceProperty,
  type PayloadbuilderCatalogInstance,
  type PayloadbuilderCatalogsDocument,
  PAYLOADBUILDER_CATALOGS_VIEW_STATE_KEY,
  validateAlias
} from "./catalog-state";
import { getPayloadbuilderCatalogContribution } from "./catalog-contributions";
import { getConfiguredCatalogAliases } from "./catalog-settings";

type Listener = () => void;

let instance: PayloadbuilderCatalogStore | undefined;

export function getPayloadbuilderCatalogStore(): PayloadbuilderCatalogStore {
  if (!instance) {
    instance = new PayloadbuilderCatalogStore();
  }
  return instance;
}

export class PayloadbuilderCatalogStore {
  private filesRegistry: FilesRegistry | null = null;
  private readonly listeners = new Set<Listener>();
  private readonly runtimeDocumentsByFileId = new Map<string, PayloadbuilderCatalogsDocument>();

  initialize(filesRegistry: FilesRegistry): void {
    this.filesRegistry = filesRegistry;
    this.runtimeDocumentsByFileId.clear();
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /**
   * The catalog aliases from Settings, with this file's properties for each. A file keeps entries for aliases that were
   * removed from Settings since; they aren't listed (nothing adds an alias to a single file).
   */
  listInstances(fileId: string | undefined): PayloadbuilderCatalogInstance[] {
    const document = this.readDocument(fileId);
    return getConfiguredCatalogAliases().map((definition) => ({
      alias: definition.alias,
      catalogId: definition.catalogId,
      title: definition.title,
      enabled: definition.enabled,
      properties: document.instancesByAlias[definition.alias]?.properties ?? {}
    }));
  }

  buildEngineState(fileId: string | undefined): unknown {
    const document = this.readDocument(fileId);
    const instances = this.listInstances(fileId);
    if (!document.selectedEnvironmentId && instances.length === 0) {
      return undefined;
    }
    const catalogs: Record<string, { catalogId: string; properties: Record<string, unknown> }> = {};
    for (const instance of instances) {
      if (!instance.enabled) {
        continue;
      }
      catalogs[instance.alias] = {
        catalogId: instance.catalogId,
        properties: resolveRuntimeProperties(instance.catalogId, instance.properties)
      };
    }
    if (!document.selectedEnvironmentId && Object.keys(catalogs).length === 0) {
      return undefined;
    }
    const defaultCatalogAlias = this.effectiveDefaultCatalogAlias(document);
    return {
      payloadbuilder: {
        ...(document.selectedEnvironmentId
          ? { selectedEnvironmentId: document.selectedEnvironmentId }
          : {}),
        defaultCatalogAlias,
        catalogs
      }
    };
  }

  getCatalogMeta(fileId: string | undefined): {
    enabledAliases: string[];
    selectedEnvironmentId: string | undefined;
    defaultCatalogAlias: string | undefined;
  } {
    const document = this.readDocument(fileId);
    const enabledAliases = this.listInstances(fileId)
      .filter((i) => i.enabled)
      .map((i) => i.alias);
    return {
      enabledAliases,
      selectedEnvironmentId: document.selectedEnvironmentId,
      defaultCatalogAlias: this.effectiveDefaultCatalogAlias(document)
    };
  }

  /**
   * The file's default catalog alias if it is enabled in Settings. A file keeps a default that was disabled or removed
   * since (it applies again if the alias comes back), but it isn't submitted, shown or compared.
   */
  private effectiveDefaultCatalogAlias(document: PayloadbuilderCatalogsDocument): string | undefined {
    const alias = document.defaultCatalogAlias;
    if (!alias) {
      return undefined;
    }
    return getConfiguredCatalogAliases().some((definition) => definition.alias === alias && definition.enabled)
      ? alias
      : undefined;
  }

  setSelectedEnvironmentId(fileId: string, environmentId: string | undefined): void {
    const document = this.readDocument(fileId);
    this.writeDocument(fileId, setSelectedEnvironmentId(document, environmentId));
  }

  setDefaultCatalogAlias(fileId: string, alias: string | undefined): void {
    const document = this.readDocument(fileId);
    const next = {
      ...document,
      defaultCatalogAlias: alias?.trim() || undefined
    };
    this.writeDocument(fileId, next);
  }

  setProperty(fileId: string, alias: string, propertyKey: string, value: unknown): void {
    const document = this.readDocument(fileId);
    const normalizedAlias = validateAlias(alias);
    const configured = getConfiguredCatalogAliases().find((x) => x.alias === normalizedAlias);
    if (configured && !document.instancesByAlias[normalizedAlias]) {
      document.instancesByAlias[normalizedAlias] = {
        catalogId: configured.catalogId,
        properties: {}
      };
    }
    const next = setInstanceProperty(document, normalizedAlias, propertyKey, value);
    this.writeDocument(fileId, next);
  }

  applyEngineStatePatch(fileId: string, engineStatePatch: unknown, submittedEngineState?: unknown): boolean {
    const current = this.readDocument(fileId);
    // Compared as it was submitted: with the default alias that buildEngineState sends
    const submittedView = { ...current, defaultCatalogAlias: this.effectiveDefaultCatalogAlias(current) };
    if (submittedEngineState !== undefined && !isEngineStateCurrent(submittedView, submittedEngineState, engineStatePatch)) {
      return false;
    }
    const next = applyEngineStatePatch(current, engineStatePatch);
    this.writeDocument(fileId, next);
    return true;
  }

  private readDocument(fileId: string | undefined): PayloadbuilderCatalogsDocument {
    if (!fileId || !this.filesRegistry) {
      return emptyCatalogDocument();
    }
    const persistedDocument = readDocumentFromFile(this.filesRegistry.getFile(fileId));
    const runtimeDocument = this.runtimeDocumentsByFileId.get(fileId);
    return withoutChangedCatalogTypes(
      runtimeDocument ? mergeDocuments(persistedDocument, runtimeDocument) : persistedDocument
    );
  }

  private writeDocument(fileId: string, document: PayloadbuilderCatalogsDocument): void {
    if (!this.filesRegistry) {
      return;
    }
    const file = this.filesRegistry.getFile(fileId);
    if (!file) {
      return;
    }

    this.runtimeDocumentsByFileId.set(fileId, document);

    const sanitizedDocument = sanitizeDocument(document);

    this.filesRegistry.updateFile(fileId, {
      persistentViewState: {
        ...(file.persistentViewState ?? {}),
        [PAYLOADBUILDER_CATALOGS_VIEW_STATE_KEY]: sanitizedDocument
      }
    });

    for (const listener of this.listeners) {
      listener();
    }
  }
}

/**
 * Drops a file's entry for an alias whose catalog type in Settings is no longer the one the entry was saved with: its
 * properties belong to the other catalog. Entries for aliases not in Settings are kept, as Settings may not have loaded.
 */
function withoutChangedCatalogTypes(document: PayloadbuilderCatalogsDocument): PayloadbuilderCatalogsDocument {
  const catalogIdByAlias = new Map(getConfiguredCatalogAliases().map((definition) => [definition.alias, definition.catalogId]));
  const changedAliases = Object.entries(document.instancesByAlias)
    .filter(([alias, instance]) => {
      const configuredCatalogId = catalogIdByAlias.get(alias);
      return configuredCatalogId !== undefined && configuredCatalogId !== instance.catalogId;
    })
    .map(([alias]) => alias);
  if (changedAliases.length === 0) {
    return document;
  }
  const instancesByAlias = { ...document.instancesByAlias };
  for (const alias of changedAliases) {
    delete instancesByAlias[alias];
  }
  return { ...document, instancesByAlias };
}

function sanitizeDocument(document: PayloadbuilderCatalogsDocument): PayloadbuilderCatalogsDocument {
  const instancesByAlias: PayloadbuilderCatalogsDocument["instancesByAlias"] = {};
  for (const [alias, instance] of Object.entries(document.instancesByAlias)) {
    instancesByAlias[alias] = {
      ...instance,
      properties: sanitizePersistedProperties(instance.catalogId, instance.properties ?? {})
    };
  }
  return {
    ...document,
    instancesByAlias
  };
}

function sanitizePersistedProperties(
  catalogId: string,
  properties: Record<string, unknown>
): Record<string, unknown> {
  const contribution = getPayloadbuilderCatalogContribution(catalogId);
  if (!contribution?.filterPersistedProperties) {
    return properties;
  }
  return contribution.filterPersistedProperties(properties);
}

function resolveRuntimeProperties(
  catalogId: string,
  properties: Record<string, unknown>
): Record<string, unknown> {
  const contribution = getPayloadbuilderCatalogContribution(catalogId);
  if (!contribution?.resolveRuntimeProperties) {
    return properties;
  }
  return contribution.resolveRuntimeProperties(properties);
}

function mergeDocuments(
  persistedDocument: PayloadbuilderCatalogsDocument,
  runtimeDocument: PayloadbuilderCatalogsDocument
): PayloadbuilderCatalogsDocument {
  const instancesByAlias: PayloadbuilderCatalogsDocument["instancesByAlias"] = {
    ...persistedDocument.instancesByAlias
  };
  for (const [alias, runtimeInstance] of Object.entries(runtimeDocument.instancesByAlias)) {
    const persistedInstance = persistedDocument.instancesByAlias[alias];
    instancesByAlias[alias] = {
      catalogId: runtimeInstance.catalogId,
      properties: {
        ...(persistedInstance?.properties ?? {}),
        ...(runtimeInstance.properties ?? {})
      }
    };
  }
  return {
    schemaVersion: runtimeDocument.schemaVersion,
    defaultCatalogAlias: runtimeDocument.defaultCatalogAlias ?? persistedDocument.defaultCatalogAlias,
    selectedEnvironmentId:
      runtimeDocument.selectedEnvironmentId ?? persistedDocument.selectedEnvironmentId,
    instancesByAlias
  };
}
