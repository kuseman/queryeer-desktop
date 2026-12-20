import { describe, expect, it, vi } from "vitest";
import type { FileEntity } from "@queryeer/api/files/FileEntity";
import type { PluginContext } from "@queryeer/api/plugin/Plugin";

const engines = vi.hoisted(() => ({ ids: [] as string[] }));
vi.mock("./engine-registration", () => ({
  getRegisteredQueryExecutableEngines: () => engines.ids.map((engineId) => ({ engineId, mimeTypes: [] }))
}));

import {
  findMissingEngine,
  MISSING_ENGINE_SETTLE_MS,
  OPEN_PLUGIN_MANAGER_COMMAND_ID,
  registerMissingEngineNotice
} from "./missing-engine-notice";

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
  const setup = (files: Record<string, Partial<FileEntity>>) => {
    let activeFileId: string | null = null;
    let onActive: (fileId: string | null) => void = () => undefined;
    const notify = vi.fn();
    const executeCommand = vi.fn(async () => ({ handled: true }));
    const context = {
      files: { getFile: (fileId: string) => files[fileId], capabilities: { hasCapability: () => false } },
      fileMediator: {
        getActiveFileId: () => activeFileId,
        onActiveFileChanged: (listener: (fileId: string | null) => void) => {
          onActive = listener;
          return { dispose: () => undefined };
        }
      },
      notifications: { notify },
      commands: { executeCommand }
    } as unknown as PluginContext;
    const activate = (fileId: string | null) => {
      activeFileId = fileId;
      onActive(fileId);
    };
    return { context, notify, executeCommand, activate };
  };

  it("checks only the file still active once a workspace is restored", () => {
    vi.useFakeTimers();
    engines.ids = [];
    const { context, notify, activate } = setup({
      a: { fileId: "a", mimeType: "application/sql", engineBinding: { engineId: "jdbc" } },
      md: { fileId: "md", mimeType: "text/markdown" }
    });

    registerMissingEngineNotice(context);
    // Restoring opens each file in turn; the markdown file ends up active
    activate("a");
    activate("md");
    vi.advanceTimersByTime(MISSING_ENGINE_SETTLE_MS);
    expect(notify).not.toHaveBeenCalled();

    activate("a");
    vi.advanceTimersByTime(MISSING_ENGINE_SETTLE_MS);
    expect(notify).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });

  it("notifies once per file type when a file without its engine becomes active, with a way to the Plugin Manager", async () => {
    vi.useFakeTimers();
    engines.ids = [];
    const files: Record<string, Partial<FileEntity>> = {
      a: { fileId: "a", mimeType: "application/sql", engineBinding: { engineId: "jdbc" } },
      b: { fileId: "b", mimeType: "application/sql" },
      md: { fileId: "md", mimeType: "text/markdown" }
    };
    const { context, notify, executeCommand, activate } = setup(files);

    registerMissingEngineNotice(context);
    for (const fileId of ["md", null, "a", "b"]) {
      activate(fileId);
      vi.advanceTimersByTime(MISSING_ENGINE_SETTLE_MS);
    }
    vi.useRealTimers();

    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify.mock.calls[0][0]).toMatchObject({ title: "No query engine for SQL files", severity: "warning" });
    await notify.mock.calls[0][0].actions[0].run();
    expect(executeCommand).toHaveBeenCalledWith(OPEN_PLUGIN_MANAGER_COMMAND_ID);
  });
});
