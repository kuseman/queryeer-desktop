import type { Plugin } from "@queryeer/api/plugin/Plugin";
import type { FilesRegistry } from "@queryeer/api/files/FilesRegistry";
import type { PayloadbuilderEngineState } from "@queryeer/api/backend/Types";
import { setPayloadbuilderPluginContext } from "./payloadbuilder-context";
import { CatalogInstancesSettingsEditor } from "./CatalogInstancesSettingsEditor";
import { PayloadbuilderEnvironmentsSettingsEditor } from "./PayloadbuilderEnvironmentsSettingsEditor";
import { getPayloadbuilderCatalogStore, type PayloadbuilderCatalogStore } from "./catalog-store";
import {
  parseCatalogAliasDefinitions,
  PAYLOADBUILDER_CATALOG_INSTANCES_SETTING_ID
} from "./catalog-settings";
import {
  parsePayloadbuilderEnvironments,
  getPayloadbuilderEnvironments,
  PAYLOADBUILDER_ENVIRONMENTS_SETTING_ID
} from "./environment-settings";
import { PayloadbuilderCatalogSidebar } from "./PayloadbuilderCatalogSidebar";
import { PAYLOADBUILDER_SERVICE } from "@queryeer/api/queryengine/PayloadbuilderService";
import {
  createPayloadbuilderCatalogRegistry,
  listPayloadbuilderCatalogContributions,
  subscribePayloadbuilderCatalogContributions
} from "./catalog-contributions";
import { LetterPIcon } from "./LetterPIcon";

const PLB_SESSION_ID_METADATA_KEY = "core.queryengine.payloadbuilder.sessionId";

export const coreQueryEnginePayloadbuilderPlugin: Plugin = {
  manifest: {
    id: "core.queryengine.payloadbuilder",
    name: "Core Query Engine Payloadbuilder",
    version: "0.1.0",
    kind: "core",
    description: "Payloadbuilder engine state and catalog sidebar contributions",
    dependencies: ["core.queryengine", "core.layout", "core.files", "core.editor", "core.settings"],
    requiredCapabilities: ["query.engine"],
    providesCapabilities: ["query.engine.payloadbuilder"]
  },
  activate: (context) => {
    setPayloadbuilderPluginContext(context);
    context.whenExpressions.registerVariables([
      { name: "activeFile.metadata.core.queryengine.payloadbuilder.enabledCatalogs", type: "string", description: "Comma-separated enabled PayloadBuilder catalog aliases (e.g. 'es1,oss2')" },
      { name: "activeFile.metadata.core.queryengine.payloadbuilder.selectedEnvironment", type: "string", description: "Title of the selected PayloadBuilder environment (e.g. 'Production')" },
      { name: "activeFile.metadata.core.queryengine.payloadbuilder.defaultCatalogAlias", type: "string", description: "Default PayloadBuilder catalog alias for the file" },
    ]);

    context.whenExpressions.registerTemplates([
      {
        name: "Payloadbuilder",
        description: "Match Payloadbuilder files where Elasticsearch is default",
        when: "activeFile.mimeType == 'application/plbsql' && activeFile.metadata.core.queryengine.payloadbuilder.defaultCatalogAlias.toLowerCase() == 'es'"
      }
    ]);

    context.symbolActions.registerTemplate({
      id: "core.queryengine.payloadbuilder.symbolAction.describe",
      title: "Payloadbuilder Top 500",
      description: "Top 500 row for a table",
      order: 20,
      action: {
        label: "Describe",
        when: "activeFile.mimeType == 'application/plbsql' && (symbol.kind == 'table' || symbol.kind == 'view')",
        query: "exec sp_help '${symbol.name}'"
      }
    });

    context.tableActions.registerTemplate({
      id: "core.queryengine.payloadbuilder.tableAction.correlatedDocuments",
      title: "Payloadbuilder Correlated Documents",
      description: "Find documents correlated by a common ID within a ±5 minute window using @timestamp",
      order: 10,
      action: {
        label: "Correlated documents of ${tableData.rows[tableData.primaryRowIndex].correlationId}",
        when: "activeFile.mimeType == 'application/plbsql' && tableData.columns.some(c => c.name == 'correlationId') && tableData.columns.some(c => c.name == '@timestamp')",
        query: "USE es\n\nSELECT *\nFROM es#_doc\nWHERE correlationId = ${fn.sql.literal(tableData.rows[tableData.primaryRowIndex].correlationId)}\nAND \"@timestamp\" >= '${fn.date.add(tableData.rows[tableData.primaryRowIndex][\"@timestamp\"], \"minute\", -5)}'\nAND \"@timestamp\" <= '${fn.date.add(tableData.rows[tableData.primaryRowIndex][\"@timestamp\"], \"minute\", 5)}'",
        mode: "render",
        outputTarget: "newFileAndExecute"
      }
    });

    getPayloadbuilderCatalogStore().initialize(context.files);
    context.queryEngines.registerEngine({
      engineId: "payloadbuilder",
      mimeTypes: ["application/plbsql"]
    });

    // For catalog plugins; the same registry as the deprecated context.payloadbuilderCatalog
    context.services.provide(PAYLOADBUILDER_SERVICE, () => ({ catalogs: createPayloadbuilderCatalogRegistry() }));

    context.files.capabilities.registerLabel?.("application/plbsql", "Payloadbuilder");
    context.files.capabilities.registerPreferredNewFileMimeType?.("application/plbsql", 20);

    context.files.mimeIcons.registerMimeIcon({
      moduleId: "core.queryengine.payloadbuilder",
      mimeType: "application/plbsql",
      icon: LetterPIcon
    });

    context.settings.registerAdvancedValidator({
      id: "core.queryengine.payloadbuilder.catalogInstances.validator",
      validate: ({ value }) => {
        if (!Array.isArray(value)) {
          return { ok: false, message: "Expected an array of alias definitions" };
        }

        const parsed = parseCatalogAliasDefinitions(value);
        if (parsed.length !== value.length) {
          return {
            ok: false,
            message:
              "Each item must be unique and include non-empty alias and catalogId"
          };
        }

        const multiplicity = validateMultiplicity(parsed);
        if (multiplicity) {
          return { ok: false, message: multiplicity };
        }

        return { ok: true };
      }
    });

    context.settings.registerAdvancedRenderer({
      id: "core.queryengine.payloadbuilder.catalogInstances.renderer",
      render: ({ value, setValue, readonly }) => (
        <CatalogInstancesSettingsEditor value={value} setValue={setValue} readonly={readonly} />
      )
    });

    context.settings.registerAdvancedValidator({
      id: "core.queryengine.payloadbuilder.environments.validator",
      validate: ({ value }) => {
        if (!Array.isArray(value)) {
          return { ok: false, message: "Expected an array of environments" };
        }
        const parsed = parsePayloadbuilderEnvironments(value);
        if (parsed.length !== value.length) {
          return { ok: false, message: "Environment entries must have unique id/title and valid variables" };
        }
        return { ok: true };
      }
    });

    context.settings.registerAdvancedRenderer({
      id: "core.queryengine.payloadbuilder.environments.renderer",
      render: ({ value, setValue, readonly }) => (
        <PayloadbuilderEnvironmentsSettingsEditor value={value} setValue={setValue} readonly={readonly} />
      )
    });

    context.settings.registerSettings({
      moduleId: "core.queryengine.payloadbuilder",
      title: "Query Engine Payloadbuilder",
      order: 30,
      settings: [
        {
          id: PAYLOADBUILDER_CATALOG_INSTANCES_SETTING_ID,
          moduleId: "core.queryengine.payloadbuilder",
          title: "Catalog Alias Mapping",
          description:
            "Define aliases and mapped catalog ids. Example: [{\"alias\":\"es1\",\"catalogId\":\"elasticsearch\"}]",
          sectionPath: ["Query Engine", "Payloadbuilder"],
          tags: ["payloadbuilder", "catalog", "alias"],
          type: "json",
          defaultValue: [],
          advanced: {
            rendererId: "core.queryengine.payloadbuilder.catalogInstances.renderer",
            validatorId: "core.queryengine.payloadbuilder.catalogInstances.validator"
          }
        }
      ]
    });

    context.settings.registerSettings({
      moduleId: "core.queryengine.payloadbuilder.environments",
      title: "Query Engine Payloadbuilder Environments",
      order: 31,
      settings: [
        {
          id: PAYLOADBUILDER_ENVIRONMENTS_SETTING_ID,
          moduleId: "core.queryengine.payloadbuilder.environments",
          title: "Environment Profiles",
          description: "Define payloadbuilder environments and their variables.",
          sectionPath: ["Query Engine", "Payloadbuilder", "Environment"],
          tags: ["payloadbuilder", "environment", "variables"],
          type: "json",
          defaultValue: [],
          advanced: {
            rendererId: "core.queryengine.payloadbuilder.environments.renderer",
            validatorId: "core.queryengine.payloadbuilder.environments.validator"
          }
        }
      ]
    });

    // Each catalog gets an alias: once when settings have loaded (the subscription's first call) and when a catalog
    // is added. Not on every settings change, or a row the user just removed would come back at once.
    let adaptedOnLoad = false;
    context.settings.subscribe(() => {
      if (adaptedOnLoad) {
        return;
      }
      adaptedOnLoad = true;
      void adaptCatalogInstancesSettings(context.settings);
    });
    subscribePayloadbuilderCatalogContributions(() => {
      void adaptCatalogInstancesSettings(context.settings);
    });

    context.layout.registerTabTitle({
      id: "core.queryengine.payloadbuilder.tabTitle.session",
      order: 20,
      render: ({ file, hasCapability }) => {
        if (!hasCapability("queryexecutable") || file.mimeType !== "application/plbsql") {
          return null;
        }
        const sessionId = file.metadata?.[PLB_SESSION_ID_METADATA_KEY];
        if (typeof sessionId !== "string" || sessionId.length === 0) {
          return null;
        }
        return { prefix: `(${sessionId}) ` };
      }
    });

    context.layout.registerView({
      id: "core.queryengine.payloadbuilder.catalogs",
      title: "Payloadbuilder",
      defaultZone: "primarySidebar",
      order: 40,
      canMoveZones: true,
      panelActions: [
        {
          id: "core.queryengine.payloadbuilder.catalogs.settings",
          icon: "⚙",
          title: "Open catalog alias mapping settings",
          commandId: "core.queryengine.payloadbuilder.catalogs.openSettings"
        }
      ],
      when: "activeFile?.mimeType == 'application/plbsql'",
      render: ({ activeFile }) => <PayloadbuilderCatalogSidebar fileId={activeFile?.fileId} />
    });

    context.commands.registerCommand({
      id: "core.queryengine.payloadbuilder.catalogs.openSettings",
      title: "Open Payloadbuilder Catalog Alias Mapping",
      category: "Preferences",
      handler: () => {
        context.settings.open(PAYLOADBUILDER_CATALOG_INSTANCES_SETTING_ID);
      }
    });

    context.queryEngines.registerExecutionContextProvider("payloadbuilder", (params) => {
      return {
        engineState: getPayloadbuilderCatalogStore().buildEngineState(params.fileId)
      };
    });

    context.queryEngines.onQueryEvent("payloadbuilder", (event, executeContext) => {
      if (event.method !== "queryengine.completed" && event.method !== "queryengine.failed") {
        return;
      }
      // A run on its own engine state only shows its output in the file: not the file's catalogs
      if (!executeContext.fileId || executeContext.standalone) {
        return;
      }
      const file = context.files.getFile(executeContext.fileId);
      if (!file || file.mimeType !== "application/plbsql") {
        return;
      }
      // A completed run's patch, or a failed run's: a catalog changed to match the query, which couldn't run again
      // because it had already published results (BACKEND_PROTOCOL §5.3)
      const engineState =
        event.method === "queryengine.completed"
          ? (event.params as { engineState?: unknown }).engineState
          : (event.params as { error?: { details?: { engineState?: unknown } } }).error?.details?.engineState;
      if (!engineState) {
        return;
      }
      const catalogStore = getPayloadbuilderCatalogStore();
      const payloadbuilderState = engineState as PayloadbuilderEngineState;
      const sessionId = payloadbuilderState.payloadbuilder?.sessionId;
      const applied = catalogStore.applyEngineStatePatch(
        executeContext.fileId,
        engineState,
        executeContext.engineState
      );
      if (applied) {
        syncPayloadbuilderMetadata(executeContext.fileId, context.files, catalogStore, sessionId);
      }
    });

    const catalogStore = getPayloadbuilderCatalogStore();
    const syncAllPayloadbuilderMetadata = () => {
      for (const file of context.files.listFiles()) {
        if (file.mimeType === "application/plbsql") {
          syncPayloadbuilderMetadata(file.fileId, context.files, catalogStore);
        }
      }
    };
    catalogStore.subscribe(syncAllPayloadbuilderMetadata);
    // The enabled catalogs and the default come from Settings too: once loaded, and when the user changes them
    context.settings.subscribe(syncAllPayloadbuilderMetadata);

    // Write metadata for any PLB file the first time it appears in the registry
    // (covers workspace restore before catalog store receives a runtime update).
    const syncedPlbFileIds = new Set<string>();
    context.files.subscribe((files) => {
      for (const file of files) {
        if (file.mimeType !== "application/plbsql" || syncedPlbFileIds.has(file.fileId)) {
          continue;
        }
        syncedPlbFileIds.add(file.fileId);
        syncPayloadbuilderMetadata(file.fileId, context.files, catalogStore);
      }
    });
  }
};

const PLB_CTX_ENABLED_CATALOGS = "core.queryengine.payloadbuilder.enabledCatalogs";
const PLB_CTX_SELECTED_ENV = "core.queryengine.payloadbuilder.selectedEnvironment";
const PLB_CTX_DEFAULT_CATALOG = "core.queryengine.payloadbuilder.defaultCatalogAlias";

function syncPayloadbuilderMetadata(
  fileId: string,
  files: FilesRegistry,
  catalogStore: PayloadbuilderCatalogStore,
  sessionId?: string
): void {
  const file = files.getFile(fileId);
  if (!file) return;

  const meta = catalogStore.getCatalogMeta(fileId);
  const metadata = { ...(file.metadata ?? {}) };

  if (sessionId !== undefined && sessionId.length > 0) {
    metadata[PLB_SESSION_ID_METADATA_KEY] = sessionId;
  }

  // If the catalog store has no data for this file (all fields empty/default),
  // preserve existing metadata, e.g. from a cloned file, instead of clearing it.
  const hasCatalogData = meta.enabledAliases.length > 0 || !!meta.selectedEnvironmentId || !!meta.defaultCatalogAlias;

  if (hasCatalogData) {
    if (meta.enabledAliases.length > 0) {
      metadata[PLB_CTX_ENABLED_CATALOGS] = meta.enabledAliases.join(",");
    } else {
      delete metadata[PLB_CTX_ENABLED_CATALOGS];
    }

    if (meta.selectedEnvironmentId) {
      const envTitle = getPayloadbuilderEnvironments().find((e) => e.id === meta.selectedEnvironmentId)?.title;
      if (envTitle) {
        metadata[PLB_CTX_SELECTED_ENV] = envTitle;
      } else {
        delete metadata[PLB_CTX_SELECTED_ENV];
      }
    } else {
      delete metadata[PLB_CTX_SELECTED_ENV];
    }

    if (meta.defaultCatalogAlias) {
      metadata[PLB_CTX_DEFAULT_CATALOG] = meta.defaultCatalogAlias;
    } else {
      delete metadata[PLB_CTX_DEFAULT_CATALOG];
    }
  }

  const current = file.metadata ?? {};
  const keys = new Set([...Object.keys(current), ...Object.keys(metadata)]);
  if ([...keys].every((key) => Object.is(current[key], metadata[key]))) {
    return;
  }
  files.updateFile(fileId, { metadata });
}

function validateMultiplicity(definitions: ReturnType<typeof parseCatalogAliasDefinitions>): string | undefined {
  const contributions = listPayloadbuilderCatalogContributions();
  const byCatalogId = new Map(contributions.map((item) => [item.catalogId, item]));
  const catalogUsage = new Map<string, number>();
  for (const definition of definitions) {
    const count = (catalogUsage.get(definition.catalogId) ?? 0) + 1;
    catalogUsage.set(definition.catalogId, count);
    const contribution = byCatalogId.get(definition.catalogId);
    if (contribution && !contribution.allowMultiple && count > 1) {
      return `Catalog '${definition.catalogId}' does not allow multiple aliases`;
    }
  }
  return undefined;
}

async function adaptCatalogInstancesSettings(settingsService: {
  getValue: (settingId: string) => unknown;
  setValue: (settingId: string, value: unknown) => Promise<{ ok: boolean }>;
}): Promise<void> {
  const contributions = listPayloadbuilderCatalogContributions();
  const byCatalogIdInsensitive = new Map(
    contributions.map((contribution) => [contribution.catalogId.toLowerCase(), contribution])
  );

  const current = parseCatalogAliasDefinitions(
    settingsService.getValue(PAYLOADBUILDER_CATALOG_INSTANCES_SETTING_ID)
  );
  const merged = current.map((entry) => {
    const contribution = byCatalogIdInsensitive.get(entry.catalogId.toLowerCase());
    if (!contribution) {
      return entry;
    }
    return {
      ...entry,
      catalogId: contribution.catalogId
    };
  });

  const byCatalogId = new Map<string, number>();
  for (const entry of merged) {
    byCatalogId.set(entry.catalogId, (byCatalogId.get(entry.catalogId) ?? 0) + 1);
  }

  const takenAliases = new Set(merged.map((item) => item.alias));
  for (const contribution of contributions) {
    const currentCount = byCatalogId.get(contribution.catalogId) ?? 0;
    if (currentCount > 0) {
      continue;
    }
    const alias = createUniqueAlias(contribution.defaultAlias, takenAliases);
    merged.push({
      alias,
      catalogId: contribution.catalogId,
      title: contribution.title,
      enabled: true
    });
    takenAliases.add(alias);
    byCatalogId.set(contribution.catalogId, 1);
  }

  const changed =
    merged.length !== current.length ||
    merged.some((entry, index) => {
      const prev = current[index];
      return !prev || prev.alias !== entry.alias || prev.catalogId !== entry.catalogId || prev.title !== entry.title || prev.enabled !== entry.enabled;
    });
  if (!changed) {
    return;
  }
  await settingsService.setValue(PAYLOADBUILDER_CATALOG_INSTANCES_SETTING_ID, merged);
}

function createUniqueAlias(baseAlias: string, taken: Set<string>): string {
  const normalized = baseAlias.trim() || "catalog";
  if (!taken.has(normalized)) {
    return normalized;
  }
  let suffix = 2;
  while (taken.has(`${normalized}${suffix}`)) {
    suffix++;
  }
  return `${normalized}${suffix}`;
}
