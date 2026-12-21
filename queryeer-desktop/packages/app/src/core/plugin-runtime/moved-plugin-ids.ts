/**
 * The frontend ids the query engines had while they were built into Queryeer, and the plugins that took them over when
 * they moved out (documentation/ENGINE_MOVE_SPEC.md, D3). A plugin released before the move depends on an old id; it
 * resolves to the successor when no plugin has the old id. For the 0.x series.
 *
 * No imports: the release scripts read it through main/plugins/catalog-compatibility.ts, run directly by Node.
 */
export const MOVED_PLUGIN_IDS: Readonly<Record<string, string>> = Object.freeze({
  "core.queryengine.jdbc": "queryengine.jdbc",
  "core.queryengine.payloadbuilder.jdbc": "queryengine.jdbc",
  "core.queryengine.payloadbuilder": "queryengine.payloadbuilder",
  "core.queryengine.payloadbuilder.filesystem": "queryengine.payloadbuilder",
  "core.queryengine.payloadbuilder.http": "queryengine.payloadbuilder"
});

/** Whether Queryeer itself provides the plugin `id`: a `core.` id that didn't move out. */
export function isCorePluginId(id: string): boolean {
  return id.startsWith("core.") && MOVED_PLUGIN_IDS[id] === undefined;
}
