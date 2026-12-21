import { describe, expect, it, vi } from "vitest";
import type { PluginContext } from "@queryeer/api/plugin/Plugin";

const engines = vi.hoisted(() => ({ ids: [] as string[] }));
vi.mock("./engine-registration", () => ({
  getRegisteredQueryExecutableEngines: () => engines.ids.map((engineId) => ({ engineId, mimeTypes: [] })),
  subscribeRegisteredQueryExecutableEngines: () => () => undefined
}));

import { getEditorNotice } from "../core.editor/texteditor/editor-notices";
import { findMissingEngine, OPEN_PLUGIN_MANAGER_COMMAND_ID, registerMissingEngineNotice } from "./missing-engine-notice";

const none = () => false;

describe("findMissingEngine", () => {
  it("names the plugin for a SQL or Payloadbuilder file nothing runs", () => {
    expect(findMissingEngine({ mimeType: "application/sql" }, none, new Set())).toMatchObject({
      key: "mime:application/sql",
      title: "No query engine for SQL files",
      message: expect.stringContaining("the JDBC plugin")
    });
    expect(findMissingEngine({ mimeType: "application/plbsql" }, none, new Set())?.message).toContain("the Payloadbuilder plugin");
  });

  it("names the engine of a file bound to one that isn't registered", () => {
    const missing = findMissingEngine({ mimeType: "application/x-other", engineBinding: { engineId: "other" } }, none, new Set());

    expect(missing).toMatchObject({ key: "engine:other", message: expect.stringContaining("'other'") });
    // A known file type is one message, bound or not
    expect(findMissingEngine({ mimeType: "application/sql", engineBinding: { engineId: "jdbc" } }, none, new Set()))
      .toMatchObject({ key: "mime:application/sql", message: expect.stringContaining("the JDBC plugin") });
  });

  it("is quiet when the engine is there, or for a file no engine runs", () => {
    expect(findMissingEngine({ mimeType: "application/sql" }, () => true, new Set())).toBeUndefined();
    expect(findMissingEngine({ mimeType: "application/sql", engineBinding: { engineId: "jdbc" } }, none, new Set(["jdbc"])))
      .toBeUndefined();
    // Bound to an engine that is gone, but another engine runs the type
    expect(findMissingEngine({ mimeType: "application/sql", engineBinding: { engineId: "gone" } }, () => true, new Set(["jdbc"])))
      .toBeUndefined();
    expect(findMissingEngine({ mimeType: "text/markdown" }, none, new Set())).toBeUndefined();
  });
});

describe("registerMissingEngineNotice", () => {
  const setup = (hasEngine: { value: boolean }) => {
    const executeCommand = vi.fn(async () => ({ handled: true }));
    const context = {
      files: { capabilities: { hasCapability: () => hasEngine.value } },
      commands: { executeCommand }
    } as unknown as PluginContext;
    return { context, executeCommand };
  };

  it("shows a bar above the text editor of a file without its engine, with a way to the Plugin Manager", async () => {
    engines.ids = [];
    const { context, executeCommand } = setup({ value: false });
    const registration = registerMissingEngineNotice(context);

    const notice = getEditorNotice({ fileId: "a", mimeType: "application/sql" });
    expect(notice).toMatchObject({ title: "No query engine for SQL files", severity: "warning", action: { label: "Open Plugin Manager" } });
    notice!.action!.run();
    expect(executeCommand).toHaveBeenCalledWith(OPEN_PLUGIN_MANAGER_COMMAND_ID);
    expect(getEditorNotice({ fileId: "md", mimeType: "text/markdown" })).toBeUndefined();

    registration.dispose();
    expect(getEditorNotice({ fileId: "a", mimeType: "application/sql" })).toBeUndefined();
  });

  it("shows nothing once an engine runs the file type", () => {
    engines.ids = ["jdbc"];
    const registration = registerMissingEngineNotice(setup({ value: true }).context);

    expect(getEditorNotice({ fileId: "a", mimeType: "application/sql", engineBinding: { engineId: "jdbc" } })).toBeUndefined();
    registration.dispose();
  });
});
