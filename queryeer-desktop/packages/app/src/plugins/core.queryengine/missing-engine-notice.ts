import type { Disposable } from "@queryeer/api/editor/EditorApi";
import type { FileEntity } from "@queryeer/api/files/FileEntity";
import type { PluginContext } from "@queryeer/api/plugin/Plugin";
import { registerEditorNoticeProvider } from "../core.editor/texteditor/editor-notices";
import { getRegisteredQueryExecutableEngines, subscribeRegisteredQueryExecutableEngines } from "./engine-registration";

/**
 * The file types the bundled query engine plugins run, by MIME type, for the message when none of them is active: the
 * engines are plugins (documentation/ENGINE_MOVE_SPEC.md, D6), so a user can disable or uninstall them. Without its
 * engine a file opens as text and nothing runs it.
 */
const ENGINE_PLUGIN_BY_MIME_TYPE: Readonly<Record<string, { fileLabel: string; pluginName: string }>> = Object.freeze({
  "application/sql": { fileLabel: "SQL", pluginName: "JDBC" },
  "application/plbsql": { fileLabel: "Payloadbuilder", pluginName: "Payloadbuilder" }
});

export const OPEN_PLUGIN_MANAGER_COMMAND_ID = "core.plugins.open";

type MissingEngine = { key: string; title: string; message: string };

/** What is missing to run `file`, or nothing when its engine is there (or it isn't a query file). */
export function findMissingEngine(
  file: Pick<FileEntity, "mimeType" | "engineBinding">,
  hasQueryEngine: (mimeType: string) => boolean,
  registeredEngineIds: ReadonlySet<string>
): MissingEngine | undefined {
  const boundEngineId = file.engineBinding?.engineId;
  if (boundEngineId && registeredEngineIds.has(boundEngineId)) {
    return undefined;
  }
  if (hasQueryEngine(file.mimeType)) {
    return undefined;
  }
  // A known type is one message, bound or not: it names the same plugin
  const known = ENGINE_PLUGIN_BY_MIME_TYPE[file.mimeType];
  if (known) {
    return {
      key: `mime:${file.mimeType}`,
      title: `No query engine for ${known.fileLabel} files`,
      message: `${known.fileLabel} files run with the ${known.pluginName} plugin, which isn't installed, is disabled or didn't start. Install or enable it in the Plugin Manager to run them.`
    };
  }
  if (boundEngineId) {
    return {
      key: `engine:${boundEngineId}`,
      title: "This file's query engine isn't active",
      message: `This file runs with the query engine '${boundEngineId}', whose plugin isn't installed, is disabled or didn't start. Install or enable it in the Plugin Manager to run it.`
    };
  }
  return undefined;
}

/**
 * A bar above the text editor of a file whose query engine plugin is missing, with a way to the Plugin Manager. Without
 * its engine a SQL or Payloadbuilder file opens in the text editor (the query editor needs an engine), so the bar shows
 * there, for as long as the file is open; it goes once an engine registers.
 */
export function registerMissingEngineNotice(context: PluginContext): Disposable {
  return registerEditorNoticeProvider({
    getNotice: (file) => {
      const missing = findMissingEngine(
        file,
        (mimeType) => context.files.capabilities.hasCapability(mimeType, "queryexecutable"),
        new Set(getRegisteredQueryExecutableEngines().map((engine) => engine.engineId))
      );
      if (!missing) {
        return undefined;
      }
      return {
        title: missing.title,
        message: missing.message,
        severity: "warning",
        action: {
          label: "Open Plugin Manager",
          run: () => {
            context.commands.executeCommand(OPEN_PLUGIN_MANAGER_COMMAND_ID).then(() => undefined, () => undefined);
          }
        }
      };
    },
    // After the registration finishes: an engine is listed before its file types get their capability
    subscribe: (listener) => subscribeRegisteredQueryExecutableEngines(() => queueMicrotask(listener))
  });
}
