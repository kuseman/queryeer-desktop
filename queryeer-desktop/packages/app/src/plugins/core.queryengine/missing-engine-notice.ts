import type { Disposable } from "@queryeer/api/editor/EditorApi";
import type { FileEntity } from "@queryeer/api/files/FileEntity";
import type { PluginContext } from "@queryeer/api/plugin/Plugin";
import { getRegisteredQueryExecutableEngines } from "./engine-registration";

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
      message: `${known.fileLabel} files run with the ${known.pluginName} plugin, which isn't installed, is disabled or didn't start. See the Plugin Manager to run them.`
    };
  }
  if (boundEngineId) {
    return {
      key: `engine:${boundEngineId}`,
      title: "This file's query engine isn't active",
      message: `This file runs with the query engine '${boundEngineId}', whose plugin isn't installed, is disabled or didn't start. See the Plugin Manager to run it.`
    };
  }
  return undefined;
}

/** How long the active file must stay active before it is checked: restoring a workspace opens every file in turn. */
export const MISSING_ENGINE_SETTLE_MS = 500;

/**
 * Tells the user, once per engine or file type in a session, when the active file's query engine plugin is missing, with
 * a way to the Plugin Manager. Plugins activate before the workspace is restored, so an installed engine has registered
 * by the time a file becomes active. Restoring a workspace makes each file active in turn: only the file still active
 * after `MISSING_ENGINE_SETTLE_MS` is checked.
 */
export function registerMissingEngineNotice(context: PluginContext): Disposable {
  const notified = new Set<string>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const check = () => {
    timer = undefined;
    const fileId = context.fileMediator.getActiveFileId();
    const file = fileId ? context.files.getFile(fileId) : undefined;
    if (!file) {
      return;
    }
    const missing = findMissingEngine(
      file,
      (mimeType) => context.files.capabilities.hasCapability(mimeType, "queryexecutable"),
      new Set(getRegisteredQueryExecutableEngines().map((engine) => engine.engineId))
    );
    if (!missing || notified.has(missing.key)) {
      return;
    }
    notified.add(missing.key);
    context.notifications.notify({
      title: missing.title,
      message: missing.message,
      severity: "warning",
      actions: [
        {
          id: "core.queryengine.missingEngine.openPlugins",
          label: "Open Plugin Manager",
          run: () => context.commands.executeCommand(OPEN_PLUGIN_MANAGER_COMMAND_ID).then(() => undefined, () => undefined)
        }
      ]
    });
  };
  const subscription = context.fileMediator.onActiveFileChanged(() => {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
    timer = setTimeout(check, MISSING_ENGINE_SETTLE_MS);
  });
  return {
    dispose: () => {
      if (timer !== undefined) {
        clearTimeout(timer);
      }
      subscription.dispose();
    }
  };
}
