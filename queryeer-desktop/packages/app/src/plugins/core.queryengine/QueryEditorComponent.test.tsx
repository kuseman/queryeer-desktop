import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FileEntity } from "@queryeer/api/files/FileEntity";
import type { QueryExecuteOptions } from "@queryeer/api/backend/Types";
import type { ContentCategory } from "@queryeer/api/files/FilesRegistry";
import type { FilesRegistry } from "@queryeer/api/files/FilesRegistry";
import type { OutputContext } from "@queryeer/api/queryengine/OutputExtension";
import { defineStateKey } from "@queryeer/api/files/FileStateRegistry";
import { getFileStateRegistry } from "../../core/plugin-runtime/FileStateRegistryImpl";
import { getQueryViewStateStore } from "./QueryViewStateStore";
import { getQueryOutputFormatRegistry } from "./QueryOutputFormatRegistry";
import { TEXT_OUTPUT_FORMATTERS } from "../core.queryengine.output.text/formatters";
import { registerQueryEditorHeaderItem } from "./query-editor-header-registry";

const mocks = vi.hoisted(() => {
  type ActiveEditorMock = {
    getSelectedText?: () => string | undefined;
    getContent?: () => string;
    getSelection?: () => {
      selectionStartLineNumber: number;
      selectionStartColumn: number;
      positionLineNumber: number;
      positionColumn: number;
    } | null;
  };
  const subscribeByExecutionId = new Map<string, (event: { method: string; params?: unknown }) => void>();
  const executeRequestListeners = new Set<() => void>();
  const cancelRequestListeners = new Set<(options?: { fileIdOverride?: string; targetEditorGroupId?: string }) => void>();
  const scheduleRequestListeners = new Set<(options: { intervalSeconds: number; fileIdOverride?: string; targetEditorGroupId?: string }) => void>();
  const toggleOutputPanelRequestListeners = new Set<() => void>();
  const selectedPrimaryRef = { value: "core.queryengine.output.table" as string | null };
  const activeTextEditorFileIdRef = { value: null as string | null };
  const selectedPrimaryBySessionRef = new Map<string, string | null>();
  return {
    executeMock: vi.fn(async () => "exec-1"),
    consumeExecuteOptionsMock: vi.fn(() => null as { outputIdOverride?: string; optionsOverride?: QueryExecuteOptions; fileIdOverride?: string; textOverride?: string } | null),
    holdExecuteRequestMock: vi.fn(),
    discardExecuteRequestMock: vi.fn(),
    releaseExecuteRequestMock: vi.fn(),
    peekExecuteOptionsMock: vi.fn(() => null as { fileIdOverride?: string; textOverride?: string } | null),
    cancelMock: vi.fn(async () => {}),
    ensureUnlockedForSecretAccessMock: vi.fn(async () => true),
    notifyExecutionStartMock: vi.fn(),
    subscribeMock: vi.fn((executionId: string, listener: (event: { method: string; params?: unknown }) => void) => {
      subscribeByExecutionId.set(executionId, listener);
      return () => {
        subscribeByExecutionId.delete(executionId);
      };
    }),
    onExecuteRequestMock: vi.fn((listener: () => void) => {
      executeRequestListeners.add(listener);
      return () => executeRequestListeners.delete(listener);
    }),
    onCancelRequestMock: vi.fn((listener: (options?: { fileIdOverride?: string; targetEditorGroupId?: string }) => void) => {
      cancelRequestListeners.add(listener);
      return () => cancelRequestListeners.delete(listener);
    }),
    onScheduleRequestMock: vi.fn((listener: (options: { intervalSeconds: number; fileIdOverride?: string; targetEditorGroupId?: string }) => void) => {
      scheduleRequestListeners.add(listener);
      return () => scheduleRequestListeners.delete(listener);
    }),
    notifyScheduleChangedMock: vi.fn(),
    onToggleOutputPanelRequestMock: vi.fn((listener: () => void) => {
      toggleOutputPanelRequestListeners.add(listener);
      return () => toggleOutputPanelRequestListeners.delete(listener);
    }),
    getActiveEditorMock: vi.fn<() => ActiveEditorMock>(() => ({
      getSelectedText: () => "",
      getContent: () => "select 1",
      getSelection: () => null
    })),
    selectedPrimaryRef,
    activeTextEditorFileIdRef,
    selectedPrimaryBySessionRef,
    subscribeByExecutionId,
    executeRequestListeners,
    cancelRequestListeners,
    scheduleRequestListeners,
    toggleOutputPanelRequestListeners,
  };
});

vi.mock("../core.editor/texteditor/TextEditorComponent", () => ({
  TextEditorComponent: () => <div data-testid="mock-editor" />
}));

vi.mock("./output/OutputPanel", () => ({
  OutputPanel: ({
    context,
    selectedPrimaryId,
    onSelectPrimary
  }: {
    context: {
      state: string;
      textOutputFormat?: string;
      rowsTargetPrimaryId?: string | null;
      output?: Array<{ message: string }>;
      resultSets?: Array<{ rowLimitExceeded: boolean; exportPath?: string }>;
    };
    selectedPrimaryId?: string | null;
    onSelectPrimary?: (id: string) => void;
  }) => (
    <div
      data-testid="mock-output"
      data-state={context.state}
      data-output-messages={(context.output ?? []).map((m) => m.message).join("|")}
      data-export-pending={(context.resultSets ?? []).some((rs) => rs.rowLimitExceeded && !rs.exportPath) ? "true" : "false"}
      data-selected-primary={selectedPrimaryId ?? ""}
      data-text-format={context.textOutputFormat ?? ""}
      data-rows-target-primary={context.rowsTargetPrimaryId ?? ""}
      data-has-select-callback={onSelectPrimary ? "true" : "false"}
    />
  )
}));

vi.mock("./QueryTextEditorRegistry", () => ({
  queryTextRegistry: {
    getActiveEditor: () => mocks.getActiveEditorMock(),
    getActiveFile: () => mocks.activeTextEditorFileIdRef.value
      ? { fileId: mocks.activeTextEditorFileIdRef.value }
      : null,
    getModelForFile: () => undefined
  }
}));

vi.mock("./QueryEngineService", () => ({
  getQueryEngineService: () => ({
    execute: mocks.executeMock,
    cancel: mocks.cancelMock,
    subscribe: mocks.subscribeMock,
    onExecuteRequest: mocks.onExecuteRequestMock,
    onCancelRequest: mocks.onCancelRequestMock,
    onScheduleRequest: mocks.onScheduleRequestMock,
    notifyScheduleChanged: mocks.notifyScheduleChangedMock,
    onToggleOutputPanelRequest: mocks.onToggleOutputPanelRequestMock,
    consumeExecuteOptions: mocks.consumeExecuteOptionsMock,
    peekExecuteOptions: mocks.peekExecuteOptionsMock,
    holdExecuteRequest: mocks.holdExecuteRequestMock,
    discardExecuteRequest: mocks.discardExecuteRequestMock,
    releaseExecuteRequest: mocks.releaseExecuteRequestMock
  })
}));

vi.mock("../core.security/service", () => ({
  getCoreSecurityService: () => ({
    ensureUnlockedForSecretAccess: mocks.ensureUnlockedForSecretAccessMock
  })
}));

vi.mock("./output/OutputRegistry", () => ({
  getOutputRegistry: () => ({
    setSelectedPrimary: (id: string | null) => {
      mocks.selectedPrimaryRef.value = id;
    },
    setSelectedPrimaryForSession: (sessionId: string | undefined, id: string | null) => {
      if (!sessionId) {
        mocks.selectedPrimaryRef.value = id;
        return;
      }
      mocks.selectedPrimaryBySessionRef.set(sessionId, id);
    },
    getSelectedPrimaryId: () => mocks.selectedPrimaryRef.value,
    getSelectedPrimaryIdForSession: (sessionId?: string) => {
      if (sessionId && mocks.selectedPrimaryBySessionRef.has(sessionId)) {
        return mocks.selectedPrimaryBySessionRef.get(sessionId) ?? null;
      }
      return mocks.selectedPrimaryRef.value;
    },
    notifyChunkRows: vi.fn(),
    notifyExecutionStart: mocks.notifyExecutionStartMock,
    getContributors: () => [],
    getSelectablePrimaryContributors: () => [
      { id: "core.queryengine.output.table", mode: "primary", capability: "rows", title: "Results", render: () => null },
      { id: "core.queryengine.output.text", mode: "primary", capability: "rows", title: "Text", render: () => null },
      { id: "core.queryengine.output.file", mode: "primary", capability: "rows", title: "File", render: () => null }
    ],
    subscribe: () => () => {}
  })
}));

import { QueryEditorComponent } from "./QueryEditorComponent";
import type { EditorRegistryHost } from "@queryeer/api/editor/EditorCapability";
import type { OutlineRegistry } from "@queryeer/api/extensions/OutlineExtension";

void React;

const mockEditorRegistryHost: EditorRegistryHost = {
  getActiveEditor: () => {
    const editor = mocks.getActiveEditorMock();
    if (!editor) return null;
    return {
      editorId: "test",
      fileId: "file-1",
      focus: { focus: () => {} },
      selection: {
        getSelectedText: () => editor.getSelectedText?.() ?? null,
        getContent: () => editor.getContent?.() ?? "",
        getSelection: () => editor.getSelection?.() ?? null
      }
    };
  },
  onActiveEditorChanged: () => ({ dispose: () => {} }),
  setActiveEditor: () => {},
  registerContentRepository: () => () => {},
  resolveFileContent: () => undefined,
  broadcastContentUpdate: () => {},
  applyRecoveredContent: () => {},
  onContentDirty: () => () => {}
};

const mockOutlineRegistry: OutlineRegistry = {
  registerOutlineProvider: () => ({ dispose: () => {} }),
  registerSupplementaryOutlineProvider: () => ({ dispose: () => {} }),
  hasProvider: () => false,
  getProvider: () => undefined,
  getSymbols: async () => []
};

const queryFilesById = new Map<string, FileEntity>();
const OUTPUT_CONTEXT_KEY = defineStateKey<Record<string, OutputContext>>("core.queryengine.outputContextBySession");

function readOutputContext(fileId: string, outputSessionId?: string): OutputContext | undefined {
  const bySession = getFileStateRegistry().get(fileId, OUTPUT_CONTEXT_KEY);
  if (!bySession) {
    return undefined;
  }
  const key = outputSessionId ?? fileId;
  return bySession[key];
}

function makeFile(overrides: Partial<FileEntity>): FileEntity {
  const file: FileEntity = {
    fileId: "file-1",
    uri: "file:///test.sql",
    mimeType: "application/sql",
    dirtyVsBackend: false,
    dirtyVsDisk: false,
    diskState: "inSync",
    version: 1,
    openedAt: new Date().toISOString(),
    ...overrides
  };
  queryFilesById.set(file.fileId, file);
  return file;
}

describe("QueryEditorComponent execution state across tab switches", () => {
  let rootElement: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    mocks.executeMock.mockReset();
    mocks.consumeExecuteOptionsMock.mockReset();
    mocks.consumeExecuteOptionsMock.mockReturnValue(null);
    mocks.peekExecuteOptionsMock.mockReset();
    mocks.peekExecuteOptionsMock.mockReturnValue(null);
    mocks.holdExecuteRequestMock.mockClear();
    mocks.discardExecuteRequestMock.mockClear();
    mocks.releaseExecuteRequestMock.mockClear();
    mocks.cancelMock.mockReset();
    mocks.subscribeMock.mockClear();
    mocks.onExecuteRequestMock.mockClear();
    mocks.onCancelRequestMock.mockClear();
    mocks.onScheduleRequestMock.mockClear();
    mocks.notifyScheduleChangedMock.mockClear();
    mocks.notifyExecutionStartMock.mockClear();
    mocks.ensureUnlockedForSecretAccessMock.mockReset();
    mocks.ensureUnlockedForSecretAccessMock.mockResolvedValue(true);
    mocks.getActiveEditorMock.mockClear();
    mocks.subscribeByExecutionId.clear();
    mocks.executeRequestListeners.clear();
    mocks.cancelRequestListeners.clear();
    mocks.scheduleRequestListeners.clear();
    mocks.toggleOutputPanelRequestListeners.clear();
    mocks.selectedPrimaryRef.value = "core.queryengine.output.table";
    mocks.activeTextEditorFileIdRef.value = null;
    mocks.selectedPrimaryBySessionRef.clear();
    queryFilesById.clear();
    getQueryViewStateStore().evict("file-1", "file-1");
    getQueryViewStateStore().evict("file-2", "file-2");
    getQueryViewStateStore().evict("file-plan", "file-plan");
    getQueryViewStateStore().evict("file-1", "core.queryengine:left");
    getQueryViewStateStore().evict("file-1", "core.queryengine:right");
    getFileStateRegistry().evict("file-1");
    getFileStateRegistry().evict("file-2");
    mocks.executeMock.mockResolvedValue("exec-1");

const filesRegistry = {
      capabilities: {
        registerCapabilities: vi.fn(),
        registerLabel: vi.fn(),
        registerPreferredNewFileMimeType: vi.fn(),
        listPreferredNewFileMimeTypes: vi.fn(() => []),
        getLabel: vi.fn(),
        hasCapability: vi.fn(() => true),
        listMimeTypesByCapability: vi.fn(() => []),
        listAllMimeTypes: vi.fn(() => []),
        registerContentCategory: vi.fn(),
        getContentCategory: vi.fn(() => "text" as ContentCategory)
      },
      mimeIcons: {
        registerMimeIcon: vi.fn(),
        getMimeIcon: vi.fn(),
        listMimeIcons: vi.fn(() => [])
      },
      openFile: vi.fn(),
      closeFile: vi.fn(),
      getFile: (fileId: string) => queryFilesById.get(fileId),
      listFiles: () => [...queryFilesById.values()],
      updateFile: (fileId: string, update: Partial<FileEntity>) => {
        const existing = queryFilesById.get(fileId);
        if (!existing) {
          return undefined;
        }
        const next = { ...existing, ...update };
        queryFilesById.set(fileId, next);
        return next;
      },
      subscribe: vi.fn(() => ({ dispose: vi.fn() })),
      registerMimeResolver: vi.fn(),
      registerEditorResolver: vi.fn(),
      classifyUri: vi.fn(),
      resolveEditor: vi.fn(),
      getEditorState: vi.fn(),
      setEditorState: vi.fn(),
      markDirty: vi.fn()
    } satisfies FilesRegistry;

    getQueryViewStateStore().initialize(filesRegistry);

    const formatRegistry = getQueryOutputFormatRegistry();
    for (const formatter of TEXT_OUTPUT_FORMATTERS) {
      if (!formatRegistry.getFormatter(formatter.id)) {
        formatRegistry.register(formatter);
      }
    }

    const appShell = ((window as unknown as { appShell?: Record<string, unknown> }).appShell ??= {});
    (appShell as { finalizeExportStream?: () => Promise<{ exportPath: string }> }).finalizeExportStream ??= async () => ({ exportPath: "C:/tmp/export.csv" });
    (appShell as { openPath?: () => Promise<{ accepted: boolean }> }).openPath ??= async () => ({ accepted: true });

    rootElement = document.createElement("div");
    document.body.appendChild(rootElement);
    root = createRoot(rootElement);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    rootElement.remove();
    vi.useRealTimers();
  });

  it("defaults new query files to table results output", async () => {
    const file1 = makeFile({ fileId: "file-1", uri: "file:///q1.sql" });
    mocks.selectedPrimaryRef.value = null;

    await act(async () => {
      root.render(<QueryEditorComponent file={file1} editorRegistryHost={mockEditorRegistryHost} outlineRegistry={mockOutlineRegistry} />);
    });

    const output = rootElement.querySelector("[data-testid='mock-output']");
    expect(output?.getAttribute("data-selected-primary")).toBe("core.queryengine.output.table");
    expect(output?.getAttribute("data-rows-target-primary")).toBe("core.queryengine.output.table");

    await act(async () => {
      for (const listener of mocks.executeRequestListeners) {
        listener();
      }
      await Promise.resolve();
    });

    const context = readOutputContext("file-1");
    expect(context?.rowsTargetPrimaryId).toBe("core.queryengine.output.table");
  });

  it("executes the whole current document on scheduled ticks and skips while busy", async () => {
    vi.useFakeTimers();
    const file = makeFile({ fileId: "scheduled", uri: "file:///scheduled.sql" });
    mocks.activeTextEditorFileIdRef.value = file.fileId;
    const editor = {
      getSelectedText: vi.fn(() => "selected only"),
      getContent: vi.fn(() => "select current_value"),
      getSelection: vi.fn(() => null)
    };
    mocks.getActiveEditorMock.mockReturnValue(editor);

    await act(async () => {
      root.render(<QueryEditorComponent file={file} editorInstanceId="left" editorGroupId="left" editorRegistryHost={mockEditorRegistryHost} outlineRegistry={mockOutlineRegistry} />);
    });

    await act(async () => {
      for (const listener of mocks.scheduleRequestListeners) {
        listener({ intervalSeconds: 5, fileIdOverride: file.fileId, targetEditorGroupId: "left" });
      }
      await Promise.resolve();
    });

    expect(mocks.executeMock).toHaveBeenCalledWith(expect.objectContaining({
      fileId: file.fileId,
      text: "select current_value"
    }));

    await act(async () => {
      vi.advanceTimersByTime(10_000);
      await Promise.resolve();
    });
    expect(mocks.executeMock).toHaveBeenCalledTimes(1);

    const listener = mocks.subscribeByExecutionId.get("exec-1");
    await act(async () => {
      listener?.({ method: "queryengine.completed", params: {} });
      vi.advanceTimersByTime(5_000);
      await Promise.resolve();
    });
    expect(mocks.executeMock).toHaveBeenCalledTimes(2);
    vi.useRealTimers();
  });

  it("stops a schedule and its active execution through targeted cancel", async () => {
    vi.useFakeTimers();
    const file = makeFile({ fileId: "scheduled", uri: "file:///scheduled.sql" });
    mocks.activeTextEditorFileIdRef.value = file.fileId;

    await act(async () => {
      root.render(<QueryEditorComponent file={file} editorInstanceId="left" editorGroupId="left" editorRegistryHost={mockEditorRegistryHost} outlineRegistry={mockOutlineRegistry} />);
    });
    await act(async () => {
      for (const listener of mocks.scheduleRequestListeners) {
        listener({ intervalSeconds: 1, fileIdOverride: file.fileId, targetEditorGroupId: "left" });
      }
      await Promise.resolve();
    });
    await act(async () => {
      for (const listener of mocks.cancelRequestListeners) {
        listener({ fileIdOverride: file.fileId, targetEditorGroupId: "left" });
      }
      await Promise.resolve();
    });

    expect(mocks.cancelMock).toHaveBeenCalledWith("exec-1");
    expect(mocks.notifyScheduleChangedMock).toHaveBeenLastCalledWith(expect.objectContaining({
      fileId: file.fileId
    }));
    vi.advanceTimersByTime(5_000);
    expect(mocks.executeMock).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });

  it("cancels a pending scheduled execution when its editor group is disposed", async () => {
    let resolveExecution!: (executionId: string) => void;
    mocks.executeMock.mockReturnValue(new Promise<string>((resolve) => {
      resolveExecution = resolve;
    }));
    const file = makeFile({ fileId: "scheduled-pending", uri: "file:///scheduled-pending.sql" });
    mocks.activeTextEditorFileIdRef.value = file.fileId;

    await act(async () => {
      root.render(<QueryEditorComponent file={file} editorGroupId="left" editorRegistryHost={mockEditorRegistryHost} outlineRegistry={mockOutlineRegistry} />);
    });
    await act(async () => {
      for (const listener of mocks.scheduleRequestListeners) {
        listener({ intervalSeconds: 5, fileIdOverride: file.fileId, targetEditorGroupId: "left" });
      }
      await Promise.resolve();
    });
    await act(async () => {
      root.render(<></>);
    });
    await act(async () => {
      resolveExecution("exec-pending");
      await Promise.resolve();
    });

    expect(mocks.cancelMock).toHaveBeenCalledWith("exec-pending");
    expect(mocks.subscribeMock).not.toHaveBeenCalled();
  });

  it("does not start a scheduled file-output execution after its editor group is disposed", async () => {
    let resolveDialog!: (result: { canceled: boolean; filePath: string }) => void;
    window.appShell.showDialogSave = vi.fn(() => new Promise<{ canceled: boolean; filePath: string }>((resolve) => {
      resolveDialog = resolve;
    }));
    const file = makeFile({ fileId: "scheduled-dialog", uri: "file:///scheduled-dialog.sql" });
    mocks.activeTextEditorFileIdRef.value = file.fileId;
    getQueryViewStateStore().setSelectedOutput(file.fileId, "core.queryengine:left", "core.queryengine.output.file");

    await act(async () => {
      root.render(<QueryEditorComponent file={file} editorGroupId="left" editorRegistryHost={mockEditorRegistryHost} outlineRegistry={mockOutlineRegistry} />);
    });
    await act(async () => {
      for (const listener of mocks.scheduleRequestListeners) {
        listener({ intervalSeconds: 5, fileIdOverride: file.fileId, targetEditorGroupId: "left" });
      }
      await Promise.resolve();
    });
    await act(async () => {
      root.render(<></>);
    });
    await act(async () => {
      resolveDialog({ canceled: false, filePath: "C:\\tmp\\disposed.csv" });
      await Promise.resolve();
    });

    expect(mocks.executeMock).not.toHaveBeenCalled();
  });

  it("pauses a scheduled query on a locked security session without prompting repeatedly", async () => {
    vi.useFakeTimers();
    const file = makeFile({ fileId: "scheduled-security", uri: "file:///scheduled-security.sql" });
    mocks.activeTextEditorFileIdRef.value = file.fileId;
    await act(async () => {
      root.render(<QueryEditorComponent file={file} editorGroupId="left" editorRegistryHost={mockEditorRegistryHost} outlineRegistry={mockOutlineRegistry} />);
    });
    await act(async () => {
      for (const listener of mocks.scheduleRequestListeners) listener({ intervalSeconds: 5, fileIdOverride: file.fileId, targetEditorGroupId: "left" });
      await Promise.resolve();
    });

    const listener = mocks.subscribeByExecutionId.get("exec-1");
    await act(async () => {
      listener?.({
        method: "queryengine.failed",
        params: { error: { code: "SECURITY_SESSION_CLOSED", message: "Vault is locked" } }
      });
      await Promise.resolve();
    });

    expect(rootElement.textContent).toContain("Auto-run paused: Security vault is locked");
    expect(mocks.ensureUnlockedForSecretAccessMock).not.toHaveBeenCalled();
    await act(async () => vi.advanceTimersByTimeAsync(20_000));
    expect(mocks.executeMock).toHaveBeenCalledTimes(1);
  });

  it("pauses after three consecutive scheduled execution-start failures", async () => {
    vi.useFakeTimers();
    const file = makeFile({ fileId: "scheduled-offline", uri: "file:///scheduled-offline.sql" });
    mocks.activeTextEditorFileIdRef.value = file.fileId;
    mocks.executeMock.mockRejectedValue(new Error("Backend is not ready"));
    await act(async () => {
      root.render(<QueryEditorComponent file={file} editorGroupId="left" editorRegistryHost={mockEditorRegistryHost} outlineRegistry={mockOutlineRegistry} />);
    });
    await act(async () => {
      for (const listener of mocks.scheduleRequestListeners) listener({ intervalSeconds: 1, fileIdOverride: file.fileId, targetEditorGroupId: "left" });
      await Promise.resolve();
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_000);
    });

    expect(mocks.executeMock).toHaveBeenCalledTimes(3);
    expect(rootElement.textContent).toContain("Auto-run paused: Backend is unavailable after repeated attempts");
    await act(async () => vi.advanceTimersByTimeAsync(5_000));
    expect(mocks.executeMock).toHaveBeenCalledTimes(3);
  });

  it("reuses one file output path for all scheduled occurrences", async () => {
    vi.useFakeTimers();
    const file = makeFile({ fileId: "scheduled-file", uri: "file:///scheduled-file.sql" });
    mocks.activeTextEditorFileIdRef.value = file.fileId;
    const showDialogSave = vi.fn(async () => ({ canceled: false, filePath: "C:\\tmp\\scheduled.csv" }));
    window.appShell.showDialogSave = showDialogSave;
    window.appShell.openExportStream = vi.fn(async () => {});
    window.appShell.appendExportChunk = vi.fn(async () => {});
    let resolveFinalize!: (value: { exportPath: string }) => void;
    window.appShell.finalizeExportStream = vi.fn(() => new Promise<{ exportPath: string }>((resolve) => {
      resolveFinalize = resolve;
    }));
    window.appShell.appendExportText = vi.fn(async () => {});
    window.appShell.discardExportStream = vi.fn(async () => {});
    getQueryViewStateStore().setSelectedOutput(file.fileId, "core.queryengine:left", "core.queryengine.output.file");
    mocks.executeMock.mockResolvedValueOnce("exec-1").mockResolvedValueOnce("exec-2");
    await act(async () => {
      root.render(<QueryEditorComponent file={file} editorGroupId="left" editorRegistryHost={mockEditorRegistryHost} outlineRegistry={mockOutlineRegistry} />);
    });
    await act(async () => {
      for (const listener of mocks.scheduleRequestListeners) listener({ intervalSeconds: 5, fileIdOverride: file.fileId, targetEditorGroupId: "left" });
      await Promise.resolve();
    });
    await act(async () => {
      const listener = mocks.subscribeByExecutionId.get("exec-1");
      listener?.({
        method: "queryengine.chunkStart",
        params: { resultSetIndex: 0, schema: { columns: [{ name: "value", type: "int" }] } }
      });
      listener?.({ method: "queryengine.chunkRows", params: { resultSetIndex: 0, rows: [[1]] } });
      listener?.({ method: "queryengine.completed", params: {} });
      await vi.advanceTimersByTimeAsync(5_000);
    });

    expect(mocks.executeMock).toHaveBeenCalledTimes(1);
    await act(async () => {
      resolveFinalize({ exportPath: "file:///C:/tmp/scheduled.ndjson" });
      await Promise.resolve();
      await Promise.resolve();
      await vi.advanceTimersByTimeAsync(5_000);
    });
    expect(mocks.executeMock).toHaveBeenCalledTimes(2);
    expect(showDialogSave).toHaveBeenCalledTimes(1);
  });

  it("queues manual execution until file-output finalization completes", async () => {
    const file = makeFile({ fileId: "file-finalizing", uri: "file:///file-finalizing.sql" });
    mocks.activeTextEditorFileIdRef.value = file.fileId;
    getQueryViewStateStore().setSelectedOutput(file.fileId, "core.queryengine:left", "core.queryengine.output.file");
    window.appShell.showDialogSave = vi.fn(async () => ({ canceled: false, filePath: "C:\\tmp\\manual.txt" }));
    window.appShell.openExportStream = vi.fn(async () => {});
    window.appShell.appendExportChunk = vi.fn(async () => {});
    let resolveFinalize!: (value: { exportPath: string }) => void;
    window.appShell.finalizeExportStream = vi.fn(() => new Promise<{ exportPath: string }>((resolve) => {
      resolveFinalize = resolve;
    }));
    window.appShell.appendExportText = vi.fn(async () => {});
    window.appShell.discardExportStream = vi.fn(async () => {});
    mocks.executeMock.mockResolvedValueOnce("exec-1").mockResolvedValueOnce("exec-2");

    await act(async () => {
      root.render(<QueryEditorComponent file={file} editorGroupId="left" editorRegistryHost={mockEditorRegistryHost} outlineRegistry={mockOutlineRegistry} />);
    });
    await act(async () => {
      for (const listener of mocks.executeRequestListeners) listener();
      await Promise.resolve();
    });
    await act(async () => {
      const listener = mocks.subscribeByExecutionId.get("exec-1");
      listener?.({
        method: "queryengine.chunkStart",
        params: { resultSetIndex: 0, schema: { columns: [{ name: "value", type: "int" }] } }
      });
      listener?.({ method: "queryengine.chunkRows", params: { resultSetIndex: 0, rows: [[1]] } });
      listener?.({ method: "queryengine.completed", params: {} });
      for (const executeListener of mocks.executeRequestListeners) executeListener();
      await Promise.resolve();
    });
    expect(mocks.executeMock).toHaveBeenCalledTimes(1);

    const otherFile = makeFile({ fileId: "other-file", uri: "file:///other-file.sql" });
    await act(async () => {
      root.render(<QueryEditorComponent file={otherFile} editorGroupId="left" editorRegistryHost={mockEditorRegistryHost} outlineRegistry={mockOutlineRegistry} />);
    });
    await act(async () => {
      resolveFinalize({ exportPath: "file:///C:/tmp/manual.ndjson" });
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(mocks.executeMock).toHaveBeenCalledTimes(2);
    expect(mocks.executeMock).toHaveBeenLastCalledWith(expect.objectContaining({ fileId: file.fileId }));
  });

  it("keeps the editor divider position independent per file", async () => {
    const file1 = makeFile({ fileId: "file-1", uri: "file:///q1.sql" });
    const file2 = makeFile({ fileId: "file-2", uri: "file:///q2.sql" });

    await act(async () => {
      root.render(<QueryEditorComponent file={file1} editorRegistryHost={mockEditorRegistryHost} outlineRegistry={mockOutlineRegistry} />);
    });

    const split = rootElement.querySelector(".query-editor-split") as HTMLDivElement;
    const divider = rootElement.querySelector(".query-editor-divider") as HTMLDivElement;
    vi.spyOn(split, "getBoundingClientRect").mockReturnValue({
      top: 0,
      height: 1000,
      left: 0,
      right: 1000,
      bottom: 1000,
      width: 1000,
      x: 0,
      y: 0,
      toJSON: () => ({})
    });

    await act(async () => {
      divider.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, clientY: 600 }));
      document.dispatchEvent(new MouseEvent("mousemove", { clientY: 350 }));
      document.dispatchEvent(new MouseEvent("mouseup"));
    });
    expect((rootElement.querySelector(".query-editor-text-pane") as HTMLDivElement).style.flexBasis).toBe("35%");

    await act(async () => {
      root.render(<QueryEditorComponent file={file2} editorRegistryHost={mockEditorRegistryHost} outlineRegistry={mockOutlineRegistry} />);
    });
    expect((rootElement.querySelector(".query-editor-text-pane") as HTMLDivElement).style.flexBasis).toBe("60%");

    await act(async () => {
      root.render(<QueryEditorComponent file={file1} editorRegistryHost={mockEditorRegistryHost} outlineRegistry={mockOutlineRegistry} />);
    });
    expect((rootElement.querySelector(".query-editor-text-pane") as HTMLDivElement).style.flexBasis).toBe("35%");
  });

  it("renders the editor header above the text editor and persists its collapsed state", async () => {
    const registration = registerQueryEditorHeaderItem({
      id: "test.query-bar",
      engineId: "mongodb",
      render: () => <div>Mongo query bar</div>
    });
    const file = makeFile({
      fileId: "file-1",
      uri: "file:///query.mongodb",
      engineBinding: { engineId: "mongodb" }
    });

    try {
      await act(async () => {
        root.render(<QueryEditorComponent file={file} editorRegistryHost={mockEditorRegistryHost} outlineRegistry={mockOutlineRegistry} />);
      });

      const textPane = rootElement.querySelector(".query-editor-text-pane") as HTMLDivElement;
      expect(textPane.firstElementChild?.classList.contains("query-editor-header")).toBe(true);
      expect(textPane.lastElementChild?.getAttribute("data-testid")).toBe("mock-editor");

      await act(async () => {
        (rootElement.querySelector(".query-editor-header-toggle") as HTMLButtonElement).click();
      });

      expect(rootElement.querySelector(".query-editor-header")?.classList.contains("is-collapsed")).toBe(true);
      expect(getQueryViewStateStore().read("file-1", "file-1").editorHeaderCollapsed).toBe(true);
    } finally {
      await act(async () => registration.dispose());
    }
  });

  it("keeps divider positions independent when the same file is split into two editor groups", async () => {
    const file = makeFile({ fileId: "file-1", uri: "file:///split.sql" });
    const rightElement = document.createElement("div");
    document.body.appendChild(rightElement);
    const rightRoot = createRoot(rightElement);

    try {
      await act(async () => {
        root.render(
          <QueryEditorComponent
            file={file}
            editorRegistryHost={mockEditorRegistryHost}
            outlineRegistry={mockOutlineRegistry}
            editorGroupId="left"
            isActiveEditorGroup={true}
          />
        );
        rightRoot.render(
          <QueryEditorComponent
            file={file}
            editorRegistryHost={mockEditorRegistryHost}
            outlineRegistry={mockOutlineRegistry}
            editorGroupId="right"
            isActiveEditorGroup={false}
          />
        );
      });

      const leftSplit = rootElement.querySelector(".query-editor-split") as HTMLDivElement;
      const leftDivider = rootElement.querySelector(".query-editor-divider") as HTMLDivElement;
      vi.spyOn(leftSplit, "getBoundingClientRect").mockReturnValue({
        top: 0,
        height: 1000,
        left: 0,
        right: 1000,
        bottom: 1000,
        width: 1000,
        x: 0,
        y: 0,
        toJSON: () => ({})
      });

      await act(async () => {
        leftDivider.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, clientY: 600 }));
        document.dispatchEvent(new MouseEvent("mousemove", { clientY: 400 }));
        document.dispatchEvent(new MouseEvent("mouseup"));
      });

      expect((rootElement.querySelector(".query-editor-text-pane") as HTMLDivElement).style.flexBasis).toBe("40%");
      expect((rightElement.querySelector(".query-editor-text-pane") as HTMLDivElement).style.flexBasis).toBe("60%");
      expect(getQueryViewStateStore().read("file-1", "core.queryengine:left").editorSplitPercent).toBe(40);
      expect(getQueryViewStateStore().read("file-1", "core.queryengine:right").editorSplitPercent).toBeUndefined();
    } finally {
      await act(async () => {
        rightRoot.unmount();
      });
      rightElement.remove();
    }
  });

  it("executes the complete block selection", async () => {
    const file = makeFile({ fileId: "file-1", uri: "file:///block.sql" });
    mocks.getActiveEditorMock.mockReturnValue({
      getSelectedText: () => "first\r\nsecond\r\nthird",
      getContent: () => "first value\r\nsecond value\r\nthird value",
      getSelection: () => ({
        selectionStartLineNumber: 1,
        selectionStartColumn: 1,
        positionLineNumber: 3,
        positionColumn: 6
      })
    });

    await act(async () => {
      root.render(<QueryEditorComponent file={file} editorRegistryHost={mockEditorRegistryHost} outlineRegistry={mockOutlineRegistry} />);
    });

    await act(async () => {
      for (const listener of mocks.executeRequestListeners) {
        listener();
      }
      await Promise.resolve();
    });

    expect(mocks.executeMock).toHaveBeenCalledWith(expect.objectContaining({
      text: "first\r\nsecond\r\nthird"
    }));
  });

  it("does not execute a pane with text from another active file", async () => {
    const file = makeFile({ fileId: "file-2", uri: "file:///q2.sql" });
    mocks.activeTextEditorFileIdRef.value = "file-1";
    mocks.getActiveEditorMock.mockReturnValue({
      getSelectedText: () => "",
      getContent: () => "select 'from file 1'",
      getSelection: () => null
    });

    await act(async () => {
      root.render(<QueryEditorComponent file={file} editorRegistryHost={mockEditorRegistryHost} outlineRegistry={mockOutlineRegistry} />);
    });

    await act(async () => {
      for (const listener of mocks.executeRequestListeners) {
        listener();
      }
      await Promise.resolve();
    });

    expect(mocks.executeMock).not.toHaveBeenCalled();
  });

  it("keeps stop wired to running execution after switching tabs", async () => {
    const file1 = makeFile({ fileId: "file-1", uri: "file:///q1.sql" });
    const file2 = makeFile({ fileId: "file-2", uri: "file:///q2.sql" });

    await act(async () => {
      root.render(<QueryEditorComponent file={file1} editorRegistryHost={mockEditorRegistryHost} outlineRegistry={mockOutlineRegistry} />);
    });

    await act(async () => {
      for (const listener of mocks.executeRequestListeners) {
        listener();
      }
      await Promise.resolve();
    });

    expect(mocks.executeMock).toHaveBeenCalledWith(
      expect.objectContaining({
        fileId: "file-1"
      })
    );
    await act(async () => {
      root.render(<QueryEditorComponent file={file2} editorRegistryHost={mockEditorRegistryHost} outlineRegistry={mockOutlineRegistry} />);
    });

    await act(async () => {
      root.render(<QueryEditorComponent file={file1} editorRegistryHost={mockEditorRegistryHost} outlineRegistry={mockOutlineRegistry} />);
    });

    await act(async () => {
      for (const listener of mocks.cancelRequestListeners) {
        listener();
      }
      await Promise.resolve();
    });

    expect(mocks.cancelMock).toHaveBeenCalledWith("exec-1");
  });

  it("passes one-shot execution option overrides to the query engine", async () => {
    const file = makeFile({ fileId: "file-plan", uri: "file:///plan.sql" });
    // Mount-time consumeExecuteOptions check must return null
    mocks.consumeExecuteOptionsMock.mockReturnValueOnce(null);
    mocks.consumeExecuteOptionsMock.mockReturnValueOnce({
      optionsOverride: {
        intent: "plan.estimated",
        requestedArtifacts: [{ capability: "plan", kind: "graph" }]
      }
    });

    await act(async () => {
      root.render(<QueryEditorComponent file={file} editorRegistryHost={mockEditorRegistryHost} outlineRegistry={mockOutlineRegistry} />);
    });

    await act(async () => {
      for (const listener of mocks.executeRequestListeners) {
        listener();
      }
      await Promise.resolve();
    });

    expect(mocks.executeMock).toHaveBeenCalledWith(expect.objectContaining({
      fileId: "file-plan",
      options: {
        intent: "plan.estimated",
        requestedArtifacts: [{ capability: "plan", kind: "graph" }]
      }
    }));
  });

  it("runs a request with its own engine state as a standalone run, not the file's binding", async () => {
    const file = makeFile({ fileId: "file-1", uri: "file:///q1.sql" });
    mocks.consumeExecuteOptionsMock.mockReturnValueOnce(null);
    mocks.consumeExecuteOptionsMock.mockReturnValueOnce({
      fileIdOverride: "file-1",
      textOverride: "select 1",
      engineOverride: { engineId: "jdbc", engineState: { connectionId: "c", database: "sales" } }
    } as never);

    await act(async () => {
      root.render(<QueryEditorComponent file={file} editorRegistryHost={mockEditorRegistryHost} outlineRegistry={mockOutlineRegistry} />);
    });

    await act(async () => {
      for (const listener of mocks.executeRequestListeners) {
        listener();
      }
      await Promise.resolve();
    });

    expect(mocks.executeMock).toHaveBeenCalledWith(expect.objectContaining({
      fileId: "file-1",
      text: "select 1",
      engineId: "jdbc",
      engineState: { connectionId: "c", database: "sales" },
      standalone: true
    }));
  });

  it("runs a request aimed at a file when the editor switches to that file", async () => {
    const file1 = makeFile({ fileId: "file-1", uri: "file:///q1.sql" });
    const file2 = makeFile({ fileId: "file-2", uri: "untitled:New.sql" });

    await act(async () => {
      root.render(<QueryEditorComponent file={file1} editorRegistryHost={mockEditorRegistryHost} outlineRegistry={mockOutlineRegistry} />);
    });
    expect(mocks.executeMock).not.toHaveBeenCalled();

    // A plugin created file-2 and requested its run before the editor showed it.
    const request = { fileIdOverride: "file-2", textOverride: "select 2" };
    mocks.peekExecuteOptionsMock.mockReturnValue(request);
    mocks.consumeExecuteOptionsMock.mockReturnValueOnce(request);

    await act(async () => {
      root.render(<QueryEditorComponent file={file2} editorRegistryHost={mockEditorRegistryHost} outlineRegistry={mockOutlineRegistry} />);
      await Promise.resolve();
    });

    expect(mocks.consumeExecuteOptionsMock).toHaveBeenCalledWith(expect.objectContaining({ fileId: "file-2" }));
    expect(mocks.executeMock).toHaveBeenCalledTimes(1);
    expect(mocks.executeMock).toHaveBeenCalledWith(expect.objectContaining({ fileId: "file-2", text: "select 2" }));
  });

  it("keeps a request aimed at a file pending while another run is starting, then runs it", async () => {
    const file1 = makeFile({ fileId: "file-1", uri: "file:///q1.sql" });
    const file2 = makeFile({ fileId: "file-2", uri: "untitled:New.sql" });

    let resolveFirstStart: ((executionId: string) => void) | undefined;
    mocks.executeMock.mockImplementationOnce(
      () => new Promise<string>((resolve) => {
        resolveFirstStart = resolve;
      })
    );

    await act(async () => {
      root.render(<QueryEditorComponent file={file1} editorRegistryHost={mockEditorRegistryHost} outlineRegistry={mockOutlineRegistry} />);
    });
    // Start a run for file-1 whose backend start does not finish yet.
    await act(async () => {
      for (const listener of mocks.executeRequestListeners) {
        listener();
      }
      await Promise.resolve();
    });
    expect(mocks.executeMock).toHaveBeenCalledTimes(1);

    const request = { fileIdOverride: "file-2", textOverride: "select 2" };
    mocks.peekExecuteOptionsMock.mockReturnValue(request);
    mocks.consumeExecuteOptionsMock.mockReturnValueOnce(request);

    await act(async () => {
      root.render(<QueryEditorComponent file={file2} editorRegistryHost={mockEditorRegistryHost} outlineRegistry={mockOutlineRegistry} />);
      await Promise.resolve();
    });
    // Not taken while file-1's run is starting, so it isn't lost, and held so it doesn't expire.
    expect(mocks.consumeExecuteOptionsMock).not.toHaveBeenCalledWith(expect.objectContaining({ fileId: "file-2" }));
    expect(mocks.holdExecuteRequestMock).toHaveBeenCalledWith("file-2");

    await act(async () => {
      resolveFirstStart?.("exec-1");
      for (let i = 0; i < 5; i++) {
        await Promise.resolve();
      }
    });

    expect(mocks.executeMock).toHaveBeenCalledTimes(2);
    expect(mocks.executeMock).toHaveBeenLastCalledWith(expect.objectContaining({ fileId: "file-2", text: "select 2" }));
  });

  it("holds a request aimed at the shown file while its own run is starting", async () => {
    const file1 = makeFile({ fileId: "file-1", uri: "file:///q1.sql" });

    let resolveFirstStart: ((executionId: string) => void) | undefined;
    mocks.executeMock.mockImplementationOnce(
      () => new Promise<string>((resolve) => {
        resolveFirstStart = resolve;
      })
    );

    await act(async () => {
      root.render(<QueryEditorComponent file={file1} editorRegistryHost={mockEditorRegistryHost} outlineRegistry={mockOutlineRegistry} />);
    });
    await act(async () => {
      for (const listener of mocks.executeRequestListeners) {
        listener();
      }
      await Promise.resolve();
    });

    // E.g. a plugin re-runs the active tab while its first run waits on a vault prompt.
    const request = { fileIdOverride: "file-1", textOverride: "select again" };
    mocks.peekExecuteOptionsMock.mockReturnValue(request);
    mocks.consumeExecuteOptionsMock.mockReturnValueOnce(request);
    await act(async () => {
      for (const listener of mocks.executeRequestListeners) {
        listener();
      }
      await Promise.resolve();
    });
    expect(mocks.holdExecuteRequestMock).toHaveBeenCalledWith("file-1");
    expect(mocks.executeMock).toHaveBeenCalledTimes(1);

    await act(async () => {
      resolveFirstStart?.("exec-1");
      for (let i = 0; i < 5; i++) {
        await Promise.resolve();
      }
    });

    expect(mocks.executeMock).toHaveBeenCalledTimes(2);
    expect(mocks.executeMock).toHaveBeenLastCalledWith(expect.objectContaining({ fileId: "file-1", text: "select again" }));
  });

  it("drops an untargeted request that arrives while the editor is still starting a run", async () => {
    const file1 = makeFile({ fileId: "file-1", uri: "file:///q1.sql" });
    let resolveFirstStart: ((executionId: string) => void) | undefined;
    mocks.executeMock.mockImplementationOnce(
      () => new Promise<string>((resolve) => {
        resolveFirstStart = resolve;
      })
    );

    await act(async () => {
      root.render(<QueryEditorComponent file={file1} editorRegistryHost={mockEditorRegistryHost} outlineRegistry={mockOutlineRegistry} />);
    });
    await act(async () => {
      for (const listener of mocks.executeRequestListeners) {
        listener();
      }
      await Promise.resolve();
    });

    // E.g. a shortcut runs a snippet while the first run waits on a vault prompt.
    const request = { textOverride: "select 2" };
    mocks.peekExecuteOptionsMock.mockReturnValue(request);
    await act(async () => {
      for (const listener of mocks.executeRequestListeners) {
        listener();
      }
      await Promise.resolve();
    });
    expect(mocks.discardExecuteRequestMock).toHaveBeenCalledWith(request);
    expect(mocks.holdExecuteRequestMock).not.toHaveBeenCalled();

    mocks.peekExecuteOptionsMock.mockReturnValue(null);
    await act(async () => {
      resolveFirstStart?.("exec-1");
      for (let i = 0; i < 5; i++) {
        await Promise.resolve();
      }
    });
    expect(mocks.executeMock).toHaveBeenCalledTimes(1);
  });

  it("restarts the time limit of a held request when the editor leaves its file", async () => {
    const file1 = makeFile({ fileId: "file-1", uri: "file:///q1.sql" });
    const file2 = makeFile({ fileId: "file-2", uri: "untitled:New.sql" });

    mocks.executeMock.mockImplementationOnce(() => new Promise<string>(() => {}));

    await act(async () => {
      root.render(<QueryEditorComponent file={file1} editorRegistryHost={mockEditorRegistryHost} outlineRegistry={mockOutlineRegistry} />);
    });
    await act(async () => {
      for (const listener of mocks.executeRequestListeners) {
        listener();
      }
      await Promise.resolve();
    });

    mocks.peekExecuteOptionsMock.mockReturnValue({ fileIdOverride: "file-2", textOverride: "select 2" });
    await act(async () => {
      root.render(<QueryEditorComponent file={file2} editorRegistryHost={mockEditorRegistryHost} outlineRegistry={mockOutlineRegistry} />);
      await Promise.resolve();
    });
    expect(mocks.holdExecuteRequestMock).toHaveBeenCalledWith("file-2");
    expect(mocks.releaseExecuteRequestMock).not.toHaveBeenCalled();

    // The user switches back before file-1's start finishes.
    mocks.peekExecuteOptionsMock.mockReturnValue(null);
    await act(async () => {
      root.render(<QueryEditorComponent file={file1} editorRegistryHost={mockEditorRegistryHost} outlineRegistry={mockOutlineRegistry} />);
      await Promise.resolve();
    });
    expect(mocks.releaseExecuteRequestMock).toHaveBeenCalledWith("file-2");
  });

  it("tracks concurrent executions per file across tab switches", async () => {
    const file1 = makeFile({ fileId: "file-1", uri: "file:///q1.sql" });
    const file2 = makeFile({ fileId: "file-2", uri: "file:///q2.sql" });

    mocks.executeMock.mockResolvedValueOnce("exec-1").mockResolvedValueOnce("exec-2");

    await act(async () => {
      root.render(<QueryEditorComponent file={file1} editorRegistryHost={mockEditorRegistryHost} outlineRegistry={mockOutlineRegistry} />);
    });

    await act(async () => {
      for (const listener of mocks.executeRequestListeners) {
        listener();
      }
      await Promise.resolve();
    });
    expect(mocks.executeMock).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        fileId: "file-1"
      })
    );
    await act(async () => {
      root.render(<QueryEditorComponent file={file2} editorRegistryHost={mockEditorRegistryHost} outlineRegistry={mockOutlineRegistry} />);
    });

    await act(async () => {
      for (const listener of mocks.executeRequestListeners) {
        listener();
      }
      await Promise.resolve();
    });
    expect(mocks.executeMock).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        fileId: "file-2"
      })
    );
    await act(async () => {
      for (const listener of mocks.cancelRequestListeners) {
        listener();
      }
      await Promise.resolve();
    });
    expect(mocks.cancelMock).toHaveBeenCalledWith("exec-2");

    await act(async () => {
      root.render(<QueryEditorComponent file={file1} editorRegistryHost={mockEditorRegistryHost} outlineRegistry={mockOutlineRegistry} />);
    });

  });

  it("temporarily switches active output to text when query fails", async () => {
    const file1 = makeFile({ fileId: "file-1", uri: "file:///q1.sql" });

    await act(async () => {
      root.render(<QueryEditorComponent file={file1} editorRegistryHost={mockEditorRegistryHost} outlineRegistry={mockOutlineRegistry} />);
    });

    await act(async () => {
      for (const listener of mocks.executeRequestListeners) {
        listener();
      }
      await Promise.resolve();
    });

    expect(mocks.subscribeMock).toHaveBeenCalled();
    const listener = [...mocks.subscribeByExecutionId.values()][0];
    expect(listener).toBeTruthy();

    await act(async () => {
      listener?.({ method: "queryengine.failed", params: { error: { code: "E", message: "boom" } } });
      await Promise.resolve();
    });

    const output = rootElement.querySelector('[data-testid="mock-output"]');
    expect(output?.getAttribute("data-selected-primary")).toBe("core.queryengine.output.text");
  });

  describe("a query that completes with a warning", () => {
    async function runQuery(events: Array<{ method: string; params: unknown }>) {
      const file1 = makeFile({ fileId: "file-1", uri: "file:///q1.sql" });
      await act(async () => {
        root.render(<QueryEditorComponent file={file1} editorRegistryHost={mockEditorRegistryHost} outlineRegistry={mockOutlineRegistry} />);
      });
      await act(async () => {
        for (const listener of mocks.executeRequestListeners) {
          listener();
        }
        await Promise.resolve();
      });
      const listener = [...mocks.subscribeByExecutionId.values()][0]!;
      const send = async (event: { method: string; params: unknown }) => {
        await act(async () => {
          listener(event as never);
          await Promise.resolve();
        });
      };
      for (const event of events) {
        await send(event);
      }
      return { send, selected: () => rootElement.querySelector('[data-testid="mock-output"]')?.getAttribute("data-selected-primary") };
    }

    const warning = { method: "queryengine.chunkRows", params: { resultSetIndex: 0, rows: [], messages: [{ severity: "warning", message: "Collection 'product' doesn't exist" }] } };
    const completed = { method: "queryengine.completed", params: {} };

    it("shows the text output when it returned no rows", async () => {
      const { selected } = await runQuery([warning, completed]);
      expect(selected()).toBe("core.queryengine.output.text");
    });

    it("keeps the grid when it returned rows", async () => {
      const { selected } = await runQuery([
        { method: "queryengine.chunkStart", params: { resultSetIndex: 0, schema: { columns: [{ name: "a", type: "string" }] } } },
        { method: "queryengine.chunkRows", params: { resultSetIndex: 0, rows: [[{ kind: "inline", value: "x" }]], messages: [{ severity: "warning", message: "Results capped" }] } },
        completed
      ]);
      expect(selected()).toBe("core.queryengine.output.table");
    });

    it("keeps the grid for info messages", async () => {
      const { selected } = await runQuery([
        { method: "queryengine.chunkRows", params: { resultSetIndex: 0, rows: [], messages: [{ severity: "info", message: "0 rows affected" }] } },
        completed
      ]);
      expect(selected()).toBe("core.queryengine.output.table");
    });
  });

  it("retries at most once after SECURITY_SESSION_CLOSED", async () => {
    const file1 = makeFile({ fileId: "file-1", uri: "file:///q1.sql" });
    mocks.executeMock.mockResolvedValueOnce("exec-1").mockResolvedValueOnce("exec-2");

    await act(async () => {
      root.render(<QueryEditorComponent file={file1} editorRegistryHost={mockEditorRegistryHost} outlineRegistry={mockOutlineRegistry} />);
    });

    await act(async () => {
      for (const listener of mocks.executeRequestListeners) {
        listener();
      }
      await Promise.resolve();
    });

    const firstListener = mocks.subscribeByExecutionId.get("exec-1");
    expect(firstListener).toBeTruthy();

    await act(async () => {
      firstListener?.({ method: "queryengine.failed", params: { error: { code: "SECURITY_SESSION_CLOSED", message: "locked" } } });
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(mocks.executeMock).toHaveBeenCalledTimes(2);

    const secondListener = mocks.subscribeByExecutionId.get("exec-2");
    expect(secondListener).toBeTruthy();

    await act(async () => {
      secondListener?.({ method: "queryengine.failed", params: { error: { code: "SECURITY_SESSION_CLOSED", message: "still locked" } } });
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(mocks.executeMock).toHaveBeenCalledTimes(2);
    const output = rootElement.querySelector('[data-testid="mock-output"]');
    expect(output?.getAttribute("data-state")).toBe("failed");
  });

  it("does not stay running while SECURITY_SESSION_CLOSED unlock is pending", async () => {
    const file1 = makeFile({ fileId: "file-1", uri: "file:///q1.sql" });
    mocks.executeMock.mockResolvedValueOnce("exec-1").mockResolvedValueOnce("exec-2");

    let resolveUnlock: ((accepted: boolean) => void) | undefined;
    mocks.ensureUnlockedForSecretAccessMock.mockImplementationOnce(
      () => new Promise<boolean>((resolve) => {
        resolveUnlock = resolve;
      })
    );

    await act(async () => {
      root.render(<QueryEditorComponent file={file1} editorRegistryHost={mockEditorRegistryHost} outlineRegistry={mockOutlineRegistry} />);
    });

    await act(async () => {
      for (const listener of mocks.executeRequestListeners) {
        listener();
      }
      await Promise.resolve();
    });

    const firstListener = mocks.subscribeByExecutionId.get("exec-1");
    expect(firstListener).toBeTruthy();

    await act(async () => {
      firstListener?.({ method: "queryengine.failed", params: { error: { code: "SECURITY_SESSION_CLOSED", message: "locked" } } });
      await Promise.resolve();
    });

    let output = rootElement.querySelector('[data-testid="mock-output"]');
    expect(output?.getAttribute("data-state")).toBe("failed");
    expect(mocks.executeMock).toHaveBeenCalledTimes(1);

    await act(async () => {
      resolveUnlock?.(true);
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(mocks.ensureUnlockedForSecretAccessMock).toHaveBeenCalledTimes(1);
    expect(mocks.executeMock).toHaveBeenCalledTimes(2);
    output = rootElement.querySelector('[data-testid="mock-output"]');
    expect(output?.getAttribute("data-state")).toBe("running");
  });

  it("preserves one-shot execute options when retrying after SECURITY_SESSION_CLOSED", async () => {
    const file1 = makeFile({ fileId: "file-1", uri: "file:///q1.sql" });
    const executeOptions = {
      outputIdOverride: "core.graph.queryPlanOutput",
      optionsOverride: {
        intent: "plan.estimated" as const,
        requestedArtifacts: [{ capability: "plan" as const, kind: "graph" as const }]
      }
    };
    mocks.consumeExecuteOptionsMock.mockReturnValueOnce(null); // mount-time check
    mocks.consumeExecuteOptionsMock.mockReturnValueOnce(executeOptions);
    mocks.executeMock.mockResolvedValueOnce("exec-1").mockResolvedValueOnce("exec-2");

    await act(async () => {
      root.render(<QueryEditorComponent file={file1} editorRegistryHost={mockEditorRegistryHost} outlineRegistry={mockOutlineRegistry} />);
    });

    await act(async () => {
      for (const listener of mocks.executeRequestListeners) {
        listener();
      }
      await Promise.resolve();
    });

    const firstListener = mocks.subscribeByExecutionId.get("exec-1");
    await act(async () => {
      firstListener?.({ method: "queryengine.failed", params: { error: { code: "SECURITY_SESSION_CLOSED", message: "locked" } } });
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(mocks.executeMock).toHaveBeenCalledTimes(2);
    expect(mocks.executeMock).toHaveBeenNthCalledWith(1, expect.objectContaining({ options: executeOptions.optionsOverride }));
    expect(mocks.executeMock).toHaveBeenNthCalledWith(2, expect.objectContaining({ options: executeOptions.optionsOverride }));
    // Called once on mount (fileId check) and once from handleExecute
    expect(mocks.consumeExecuteOptionsMock).toHaveBeenCalledTimes(2);
  });

  it("marks execution failed when SECURITY_SESSION_CLOSED retry unlock is rejected", async () => {
    const file1 = makeFile({ fileId: "file-1", uri: "file:///q1.sql" });
    mocks.executeMock.mockResolvedValueOnce("exec-1");
    mocks.ensureUnlockedForSecretAccessMock.mockResolvedValueOnce(false);

    await act(async () => {
      root.render(<QueryEditorComponent file={file1} editorRegistryHost={mockEditorRegistryHost} outlineRegistry={mockOutlineRegistry} />);
    });

    await act(async () => {
      for (const listener of mocks.executeRequestListeners) {
        listener();
      }
      await Promise.resolve();
    });

    const firstListener = mocks.subscribeByExecutionId.get("exec-1");
    expect(firstListener).toBeTruthy();

    await act(async () => {
      firstListener?.({ method: "queryengine.failed", params: { error: { code: "SECURITY_SESSION_CLOSED", message: "locked" } } });
      await Promise.resolve();
      await Promise.resolve();
    });

    const output = rootElement.querySelector('[data-testid="mock-output"]');
    expect(output?.getAttribute("data-state")).toBe("failed");
    expect(mocks.cancelMock).not.toHaveBeenCalled();
  });

  it("cancels cleanly when cancel is requested while execution start is pending", async () => {
    const file1 = makeFile({ fileId: "file-1", uri: "file:///q1.sql" });

    let resolveExecute: ((executionId: string) => void) | undefined;
    mocks.executeMock.mockImplementationOnce(
      () => new Promise<string>((resolve) => {
        resolveExecute = resolve;
      })
    );

    await act(async () => {
      root.render(<QueryEditorComponent file={file1} editorRegistryHost={mockEditorRegistryHost} outlineRegistry={mockOutlineRegistry} />);
    });

    await act(async () => {
      for (const listener of mocks.executeRequestListeners) {
        listener();
      }
      await Promise.resolve();
    });

    await act(async () => {
      for (const listener of mocks.cancelRequestListeners) {
        listener();
      }
      await Promise.resolve();
    });

    let output = rootElement.querySelector('[data-testid="mock-output"]');
    expect(output?.getAttribute("data-state")).toBe("cancelled");

    await act(async () => {
      resolveExecute?.("exec-pending");
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(mocks.cancelMock).toHaveBeenCalledWith("exec-pending");
    expect(mocks.subscribeByExecutionId.has("exec-pending")).toBe(false);

    output = rootElement.querySelector('[data-testid="mock-output"]');
    expect(output?.getAttribute("data-state")).toBe("cancelled");
  });

  it("keeps default results tab when query has no rows", async () => {
    const file1 = makeFile({ fileId: "file-1", uri: "file:///q1.sql" });

    await act(async () => {
      root.render(<QueryEditorComponent file={file1} editorRegistryHost={mockEditorRegistryHost} outlineRegistry={mockOutlineRegistry} />);
    });

    await act(async () => {
      for (const listener of mocks.executeRequestListeners) {
        listener();
      }
      await Promise.resolve();
    });

    expect(mocks.subscribeMock).toHaveBeenCalled();
    const listener = [...mocks.subscribeByExecutionId.values()][0];
    expect(listener).toBeTruthy();

    await act(async () => {
      listener?.({ method: "queryengine.completed", params: { metrics: { rowCount: 0 }, features: ["rows"] } });
      await Promise.resolve();
    });

    const output = rootElement.querySelector('[data-testid="mock-output"]');
    expect(output?.getAttribute("data-selected-primary")).toBe("core.queryengine.output.table");
  });

  it("tab selection is independent from toolbar output selection", async () => {
    const file1 = makeFile({ fileId: "file-1", uri: "file:///q1.sql" });

    getQueryViewStateStore().setSelectedOutput("file-1", "file-1", "core.queryengine.output.table");

    await act(async () => {
      root.render(<QueryEditorComponent file={file1} editorRegistryHost={mockEditorRegistryHost} outlineRegistry={mockOutlineRegistry} />);
    });

    await act(async () => {
      for (const listener of mocks.executeRequestListeners) {
        listener();
      }
      await Promise.resolve();
    });

    const listener = [...mocks.subscribeByExecutionId.values()][0];
    await act(async () => {
      listener?.({ method: "queryengine.failed", params: { error: { code: "E", message: "boom" } } });
      await Promise.resolve();
    });

    const output = rootElement.querySelector('[data-testid="mock-output"]');
    expect(output?.getAttribute("data-selected-primary")).toBe("core.queryengine.output.text");

    expect(getQueryViewStateStore().read("file-1", "file-1").selectedOutputId).toBe("core.queryengine.output.table");
  });

  it("does not switch panel tab when toolbar output selection changes", async () => {
    const file1 = makeFile({ fileId: "file-1", uri: "file:///q1.sql" });

    getQueryViewStateStore().setPanelSelectedOutput("file-1", "file-1", "core.queryengine.output.table");

    await act(async () => {
      root.render(<QueryEditorComponent file={file1} editorRegistryHost={mockEditorRegistryHost} outlineRegistry={mockOutlineRegistry} />);
    });

    let output = rootElement.querySelector('[data-testid="mock-output"]');
    expect(output?.getAttribute("data-selected-primary")).toBe("core.queryengine.output.table");

    await act(async () => {
      getQueryViewStateStore().setSelectedOutput("file-1", "file-1", "core.queryengine.output.text");
      await Promise.resolve();
    });

    output = rootElement.querySelector('[data-testid="mock-output"]');
    expect(output?.getAttribute("data-selected-primary")).toBe("core.queryengine.output.table");
  });

  it("keeps toolbar-selected text format when executing", async () => {
    const file1 = makeFile({ fileId: "file-1", uri: "file:///q1.sql" });

    getQueryViewStateStore().setTextOutputFormat("file-1", "file-1", "json");

    await act(async () => {
      root.render(<QueryEditorComponent file={file1} editorRegistryHost={mockEditorRegistryHost} outlineRegistry={mockOutlineRegistry} />);
    });

    let output = rootElement.querySelector('[data-testid="mock-output"]');
    expect(output?.getAttribute("data-text-format")).toBe("json");

    await act(async () => {
      for (const listener of mocks.executeRequestListeners) {
        listener();
      }
      await Promise.resolve();
    });

    output = rootElement.querySelector('[data-testid="mock-output"]');
    expect(output?.getAttribute("data-state")).toBe("running");
    expect(output?.getAttribute("data-text-format")).toBe("json");
  });

  it("keeps the file format selected at execution start when session state changes", async () => {
    const file1 = makeFile({ fileId: "file-1", uri: "file:///q1.sql" });
    getQueryViewStateStore().setSelectedOutput("file-1", "file-1", "core.queryengine.output.file");
    getQueryViewStateStore().setTextOutputFormat("file-1", "file-1", "plain");

    const appShell = window.appShell;
    appShell.showDialogSave = vi.fn(async () => ({ canceled: false, filePath: "C:\\tmp\\result.txt" }));
    appShell.openExportStream = vi.fn(async () => {});
    appShell.appendExportChunk = vi.fn(async () => {});
    appShell.finalizeExportStream = vi.fn(async () => ({ exportPath: "file:///C:/tmp/result.txt" }));
    const appendExportText = vi.fn(async (_params: { executionId: string; resultSetIndex: number; text: string }) => {});
    appShell.appendExportText = appendExportText;
    appShell.discardExportStream = vi.fn(async () => {});

    await act(async () => {
      root.render(<QueryEditorComponent file={file1} editorRegistryHost={mockEditorRegistryHost} outlineRegistry={mockOutlineRegistry} />);
    });

    await act(async () => {
      for (const listener of mocks.executeRequestListeners) listener();
      await Promise.resolve();
    });

    const listener = [...mocks.subscribeByExecutionId.values()][0];
    await act(async () => {
      listener?.({
        method: "queryengine.chunkStart",
        params: { resultSetIndex: 0, schema: { columns: [{ name: "payload", type: "string" }] } }
      });
      listener?.({
        method: "queryengine.chunkRows",
        params: { resultSetIndex: 0, rows: [["{\n  \"id\": 1\n}"]] }
      });
      getQueryViewStateStore().setTextOutputFormat("file-1", "file-1", "csv");
      listener?.({ method: "queryengine.completed", params: { metrics: { rowCount: 1 }, features: ["rows"] } });
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(appShell.openExportStream).toHaveBeenCalledWith(expect.objectContaining({ targetPath: "C:\\tmp\\result.txt" }));
    expect(appendExportText.mock.calls.map(([params]) => params.text).join("")).toBe(
      "Result set 1\npayload\n{\n  \"id\": 1\n}"
    );
    expect(appShell.finalizeExportStream).toHaveBeenCalledTimes(1);
  });

  it("streams every row into the file as it arrives and reports a failed write instead of hanging", async () => {
    const file1 = makeFile({ fileId: "file-1", uri: "file:///q1.sql" });
    getQueryViewStateStore().setSelectedOutput("file-1", "file-1", "core.queryengine.output.file");
    getQueryViewStateStore().setTextOutputFormat("file-1", "file-1", "csv");

    const appShell = window.appShell;
    appShell.showDialogSave = vi.fn(async () => ({ canceled: false, filePath: "C:\\tmp\\big.csv" }));
    appShell.openExportStream = vi.fn(async () => {});
    appShell.appendExportChunk = vi.fn(async () => {});
    const appendExportText = vi.fn(async (_params: { executionId: string; resultSetIndex: number; text: string }) => {});
    appShell.appendExportText = appendExportText;
    appShell.finalizeExportStream = vi.fn(async () => {
      throw new Error("EBUSY: resource busy or locked");
    });
    const discardExportStream = vi.fn(async () => {});
    appShell.discardExportStream = discardExportStream;

    await act(async () => {
      root.render(<QueryEditorComponent file={file1} editorRegistryHost={mockEditorRegistryHost} outlineRegistry={mockOutlineRegistry} />);
    });
    await act(async () => {
      for (const listener of mocks.executeRequestListeners) listener();
      await Promise.resolve();
    });

    const listener = [...mocks.subscribeByExecutionId.values()][0];
    await act(async () => {
      listener?.({
        method: "queryengine.chunkStart",
        params: { resultSetIndex: 0, schema: { columns: [{ name: "id", type: "int" }] } }
      });
      for (let chunk = 0; chunk < 3; chunk++) {
        listener?.({ method: "queryengine.chunkRows", params: { resultSetIndex: 0, rows: [[chunk * 2], [chunk * 2 + 1]] } });
      }
      // Rows were written as they arrived, never buffered for the end
      expect(appendExportText).toHaveBeenCalledTimes(4);
      listener?.({ method: "queryengine.completed", params: { metrics: { rowCount: 6 }, features: ["rows"] } });
      for (let i = 0; i < 6; i++) await Promise.resolve();
    });

    expect(appendExportText.mock.calls.map(([params]) => params.text).join("")).toBe(
      "\"id\"\n\"0\"\n\"1\"\n\"2\"\n\"3\"\n\"4\"\n\"5\""
    );
    expect(appShell.appendExportChunk).not.toHaveBeenCalled();
    expect(discardExportStream).toHaveBeenCalledTimes(1);
    const output = rootElement.querySelector('[data-testid="mock-output"]');
    expect(output?.getAttribute("data-export-pending")).toBe("false");
    expect(output?.getAttribute("data-output-messages")).toContain("Could not write C:\\tmp\\big.csv: EBUSY: resource busy or locked");
  });

  it("uses toolbar-selected output when executing rows", async () => {
    const file1 = makeFile({ fileId: "file-1", uri: "file:///q1.sql" });

    await act(async () => {
      root.render(<QueryEditorComponent file={file1} editorRegistryHost={mockEditorRegistryHost} outlineRegistry={mockOutlineRegistry} />);
    });

    await act(async () => {
      getQueryViewStateStore().setPanelSelectedOutput("file-1", "file-1", "core.queryengine.output.table");
      getQueryViewStateStore().setSelectedOutput("file-1", "file-1", "core.queryengine.output.text");
      await Promise.resolve();
    });

    await act(async () => {
      for (const listener of mocks.executeRequestListeners) {
        listener();
      }
      await Promise.resolve();
    });

    const listener = [...mocks.subscribeByExecutionId.values()][0];
    await act(async () => {
      listener?.({
        method: "queryengine.chunkStart",
        params: {
          resultSetIndex: 0,
          schema: { columns: [{ name: "id", type: "int" }] }
        }
      });
      listener?.({
        method: "queryengine.chunkRows",
        params: {
          resultSetIndex: 0,
          rows: [[1], [2]]
        }
      });
      listener?.({
        method: "queryengine.completed",
        params: {
          metrics: { rowCount: 2, durationMs: 10 },
          features: ["rows"]
        }
      });
      await Promise.resolve();
    });

    const output = rootElement.querySelector('[data-testid="mock-output"]');
    expect(output?.getAttribute("data-selected-primary")).toBe("core.queryengine.output.text");
  });

  it("selects toolbar output when executing after manually switching output tab", async () => {
    const file1 = makeFile({ fileId: "file-1", uri: "file:///q1.sql" });
    mocks.selectedPrimaryRef.value = "core.queryengine.output.table";

    getQueryViewStateStore().setPanelSelectedOutput("file-1", "file-1", "core.queryengine.output.text");

    await act(async () => {
      root.render(<QueryEditorComponent file={file1} editorRegistryHost={mockEditorRegistryHost} outlineRegistry={mockOutlineRegistry} />);
    });

    let output = rootElement.querySelector('[data-testid="mock-output"]');
    expect(output?.getAttribute("data-selected-primary")).toBe("core.queryengine.output.text");

    await act(async () => {
      for (const listener of mocks.executeRequestListeners) {
        listener();
      }
      await Promise.resolve();
    });

    output = rootElement.querySelector('[data-testid="mock-output"]');
    expect(output?.getAttribute("data-selected-primary")).toBe("core.queryengine.output.table");
    expect(output?.getAttribute("data-rows-target-primary")).toBe("core.queryengine.output.table");
  });

  it("does not accumulate table rows in output context", async () => {
    const file1 = makeFile({ fileId: "file-1", uri: "file:///q1.sql" });

    await act(async () => {
      root.render(<QueryEditorComponent file={file1} editorRegistryHost={mockEditorRegistryHost} outlineRegistry={mockOutlineRegistry} />);
    });

    await act(async () => {
      for (const listener of mocks.executeRequestListeners) {
        listener();
      }
      await Promise.resolve();
    });

    const listener = [...mocks.subscribeByExecutionId.values()][0];
    await act(async () => {
      listener?.({
        method: "queryengine.chunkStart",
        params: {
          resultSetIndex: 0,
          schema: { columns: [{ name: "id", type: "int" }] }
        }
      });
      listener?.({
        method: "queryengine.chunkRows",
        params: {
          resultSetIndex: 0,
          rows: [[1], [2]]
        }
      });
      await Promise.resolve();
    });

    const context = readOutputContext("file-1");
    expect(context?.resultSets[0]?.rows).toEqual([]);
    expect(context?.resultSets[0]?.rowCount).toBe(2);
    expect(context?.fetchedRowCount).toBe(2);
    expect(mocks.notifyExecutionStartMock).toHaveBeenCalledWith(
      { fileId: "file-1", outputSessionId: "file-1" },
      "core.queryengine.output.table"
    );
  });

  it("selects plan tab without routing row chunks to the plan output", async () => {
    const file1 = makeFile({ fileId: "file-1", uri: "file:///q1.sql" });
    mocks.consumeExecuteOptionsMock.mockReturnValueOnce(null); // mount-time check
    mocks.consumeExecuteOptionsMock.mockReturnValueOnce({
      outputIdOverride: "core.graph.queryPlanOutput",
      optionsOverride: {
        intent: "plan.estimated",
        requestedArtifacts: [{ capability: "plan", kind: "graph" }]
      }
    });

    await act(async () => {
      root.render(<QueryEditorComponent file={file1} editorRegistryHost={mockEditorRegistryHost} outlineRegistry={mockOutlineRegistry} />);
    });

    await act(async () => {
      for (const listener of mocks.executeRequestListeners) {
        listener();
      }
      await Promise.resolve();
    });

    const output = rootElement.querySelector('[data-testid="mock-output"]');
    expect(output?.getAttribute("data-selected-primary")).toBe("core.graph.queryPlanOutput");
    expect(output?.getAttribute("data-rows-target-primary")).toBe("core.queryengine.output.table");
  });

  it("selects plan tab over toolbar-selected output when plan is returned", async () => {
    const file1 = makeFile({ fileId: "file-1", uri: "file:///q1.sql" });

    getQueryViewStateStore().setSelectedOutput("file-1", "file-1", "core.queryengine.output.text");

    await act(async () => {
      root.render(<QueryEditorComponent file={file1} editorRegistryHost={mockEditorRegistryHost} outlineRegistry={mockOutlineRegistry} />);
    });

    await act(async () => {
      for (const listener of mocks.executeRequestListeners) {
        listener();
      }
      await Promise.resolve();
    });

    const listener = [...mocks.subscribeByExecutionId.values()][0];
    await act(async () => {
      listener?.({
        method: "queryengine.completed",
        params: {
          features: ["rows"],
          artifacts: [{ capability: "plan", kind: "graph", title: "Actual plan" }]
        }
      });
      await Promise.resolve();
    });

    const output = rootElement.querySelector('[data-testid="mock-output"]');
    expect(output?.getAttribute("data-selected-primary")).toBe("core.graph.queryPlanOutput");
    expect(output?.getAttribute("data-rows-target-primary")).toBe("core.queryengine.output.text");
  });

  it("preserves output tab selection separately from toolbar selection across active file switches", async () => {
    const file1 = makeFile({ fileId: "file-1", uri: "file:///q1.sql" });
    const file2 = makeFile({ fileId: "file-2", uri: "file:///q2.sql" });

    getQueryViewStateStore().setSelectedOutput("file-1", "file-1", "core.queryengine.output.table");
    getQueryViewStateStore().setPanelSelectedOutput("file-1", "file-1", "core.queryengine.output.text");

    await act(async () => {
      root.render(<QueryEditorComponent file={file1} editorRegistryHost={mockEditorRegistryHost} outlineRegistry={mockOutlineRegistry} />);
    });

    let output = rootElement.querySelector('[data-testid="mock-output"]');
    expect(output?.getAttribute("data-selected-primary")).toBe("core.queryengine.output.text");

    await act(async () => {
      root.render(<QueryEditorComponent file={file2} editorRegistryHost={mockEditorRegistryHost} outlineRegistry={mockOutlineRegistry} />);
    });

    output = rootElement.querySelector('[data-testid="mock-output"]');
    expect(output?.getAttribute("data-selected-primary")).toBe("core.queryengine.output.table");

    await act(async () => {
      root.render(<QueryEditorComponent file={file1} editorRegistryHost={mockEditorRegistryHost} outlineRegistry={mockOutlineRegistry} />);
    });

    output = rootElement.querySelector('[data-testid="mock-output"]');
    expect(output?.getAttribute("data-selected-primary")).toBe("core.queryengine.output.text");
    expect(getQueryViewStateStore().read("file-1", "file-1").selectedOutputId).toBe("core.queryengine.output.table");
  });

  it("does not persist output selection when switching output tabs", async () => {
    const file1 = makeFile({ fileId: "file-1", uri: "file:///q1.sql" });

    getQueryViewStateStore().setSelectedOutput("file-1", "file-1", "core.queryengine.output.text");

    await act(async () => {
      root.render(<QueryEditorComponent file={file1} editorRegistryHost={mockEditorRegistryHost} outlineRegistry={mockOutlineRegistry} />);
    });

    await act(async () => {
      root.render(<QueryEditorComponent file={file1} editorRegistryHost={mockEditorRegistryHost} outlineRegistry={mockOutlineRegistry} />);
    });

    const output = rootElement.querySelector('[data-testid="mock-output"]');
    expect(output?.getAttribute("data-has-select-callback")).toBe("true");
    expect(getQueryViewStateStore().read("file-1", "file-1").selectedOutputId).toBe("core.queryengine.output.text");
  });

  it("stores graph artifacts from completed query events", async () => {
    const file1 = makeFile({ fileId: "file-1", uri: "file:///q1.sql" });

    await act(async () => {
      root.render(<QueryEditorComponent file={file1} editorRegistryHost={mockEditorRegistryHost} outlineRegistry={mockOutlineRegistry} />);
    });

    await act(async () => {
      for (const listener of mocks.executeRequestListeners) {
        listener();
      }
      await Promise.resolve();
    });

    const listener = [...mocks.subscribeByExecutionId.values()][0];
    await act(async () => {
      listener?.({
        method: "queryengine.completed",
        params: {
          metrics: { rowCount: 0, durationMs: 10 },
          features: ["plan"],
          artifacts: [
            {
              id: "plan-1",
              capability: "plan",
              kind: "graph",
              title: "Plan",
              graph: {
                id: "graph-1",
                vertices: [{ id: "select", label: "SELECT" }],
                edges: []
              }
            }
          ]
        }
      });
      await Promise.resolve();
    });

    const context = readOutputContext("file-1");
    expect(context?.features).toEqual(["plan"]);
    expect(context?.artifacts).toHaveLength(1);
    expect(context?.artifacts[0]?.graph.vertices[0]?.label).toBe("SELECT");
  });

  it("selects the plan tab when actual plan execution returns a graph artifact", async () => {
    const file1 = makeFile({ fileId: "file-1", uri: "file:///q1.sql" });

    await act(async () => {
      root.render(<QueryEditorComponent file={file1} editorRegistryHost={mockEditorRegistryHost} outlineRegistry={mockOutlineRegistry} />);
    });

    await act(async () => {
      for (const listener of mocks.executeRequestListeners) {
        listener();
      }
      await Promise.resolve();
    });

    const listener = [...mocks.subscribeByExecutionId.values()][0];
    await act(async () => {
      listener?.({
        method: "queryengine.completed",
        params: {
          metrics: { rowCount: 1, durationMs: 10 },
          features: ["rows", "plan"],
          artifacts: [
            {
              id: "plan-1",
              capability: "plan",
              kind: "graph",
              title: "Plan",
              graph: {
                id: "graph-1",
                vertices: [{ id: "select", label: "SELECT" }],
                edges: []
              }
            }
          ]
        }
      });
      await Promise.resolve();
    });

    const output = rootElement.querySelector('[data-testid="mock-output"]');
    expect(output?.getAttribute("data-selected-primary")).toBe("core.graph.queryPlanOutput");
  });

  it("maps failed error line to absolute editor line using execution selection anchor", async () => {
    const file1 = makeFile({ fileId: "file-1", uri: "file:///q1.sql" });
    mocks.getActiveEditorMock.mockReturnValue({
      getSelectedText: () => "select x",
      getContent: () => "select 1",
      getSelection: () => ({
        selectionStartLineNumber: 10,
        selectionStartColumn: 3,
        positionLineNumber: 12,
        positionColumn: 8
      })
    });

    await act(async () => {
      root.render(<QueryEditorComponent file={file1} editorRegistryHost={mockEditorRegistryHost} outlineRegistry={mockOutlineRegistry} />);
    });

    await act(async () => {
      for (const listener of mocks.executeRequestListeners) {
        listener();
      }
      await Promise.resolve();
    });

    const listener = [...mocks.subscribeByExecutionId.values()][0];
    await act(async () => {
      listener?.({
        method: "queryengine.failed",
        params: { error: { code: "INTERNAL", message: "boom", details: { line: 2, column: 4 } } }
      });
      await Promise.resolve();
    });

    const context = readOutputContext("file-1");
    expect(context).toBeDefined();
    expect(context!.error?.details?.line).toBe(11);
    expect(context!.error?.details?.column).toBe(4);
  });

  it("routes active-group execute requests to the active query editor pane only", async () => {
    const file1 = makeFile({ fileId: "file-1", uri: "file:///q1.sql" });
    const paneOne = document.createElement("div");
    const paneTwo = document.createElement("div");
    document.body.appendChild(paneOne);
    document.body.appendChild(paneTwo);
    const rootOne = createRoot(paneOne);
    const rootTwo = createRoot(paneTwo);

    try {
      await act(async () => {
        rootOne.render(
          <QueryEditorComponent
            file={file1}
            editorRegistryHost={mockEditorRegistryHost}
            outlineRegistry={mockOutlineRegistry}
            editorGroupId="left"
            isActiveEditorGroup={true}
          />
        );
        rootTwo.render(
          <QueryEditorComponent
            file={file1}
            editorRegistryHost={mockEditorRegistryHost}
            outlineRegistry={mockOutlineRegistry}
            editorGroupId="right"
            isActiveEditorGroup={false}
          />
        );
      });

      await act(async () => {
        for (const listener of mocks.executeRequestListeners) {
          listener();
        }
        await Promise.resolve();
      });

      expect(mocks.executeMock).toHaveBeenCalledTimes(1);
      expect(mocks.executeMock).toHaveBeenCalledWith(expect.objectContaining({ fileId: "file-1" }));
    } finally {
      await act(async () => {
        rootOne.unmount();
        rootTwo.unmount();
      });
      paneOne.remove();
      paneTwo.remove();
    }
  });

  it("keeps output context isolated per editor group session", async () => {
    const file1 = makeFile({ fileId: "file-1", uri: "file:///q1.sql" });
    const paneOne = document.createElement("div");
    const paneTwo = document.createElement("div");
    document.body.appendChild(paneOne);
    document.body.appendChild(paneTwo);
    const rootOne = createRoot(paneOne);
    const rootTwo = createRoot(paneTwo);

    try {
      await act(async () => {
        rootOne.render(
          <QueryEditorComponent
            file={file1}
            editorRegistryHost={mockEditorRegistryHost}
            outlineRegistry={mockOutlineRegistry}
            editorGroupId="left"
            isActiveEditorGroup={true}
          />
        );
        rootTwo.render(
          <QueryEditorComponent
            file={file1}
            editorRegistryHost={mockEditorRegistryHost}
            outlineRegistry={mockOutlineRegistry}
            editorGroupId="right"
            isActiveEditorGroup={false}
          />
        );
      });

      await act(async () => {
        mocks.executeRequestListeners.forEach((listener) => listener());
        await Promise.resolve();
      });

      await act(async () => {
        rootOne.render(
          <QueryEditorComponent
            file={file1}
            editorRegistryHost={mockEditorRegistryHost}
            outlineRegistry={mockOutlineRegistry}
            editorGroupId="left"
            isActiveEditorGroup={false}
          />
        );
        rootTwo.render(
          <QueryEditorComponent
            file={file1}
            editorRegistryHost={mockEditorRegistryHost}
            outlineRegistry={mockOutlineRegistry}
            editorGroupId="right"
            isActiveEditorGroup={true}
          />
        );
      });

      await act(async () => {
        mocks.executeRequestListeners.forEach((listener) => listener());
        await Promise.resolve();
      });

      expect(mocks.executeMock).toHaveBeenCalledTimes(2);

      const leftContext = readOutputContext("file-1", "core.queryengine:left");
      const rightContext = readOutputContext("file-1", "core.queryengine:right");
      expect(leftContext?.outputSessionId).toBe("core.queryengine:left");
      expect(rightContext?.outputSessionId).toBe("core.queryengine:right");
      expect(leftContext?.state).toBe("running");
      expect(rightContext?.state).toBe("running");
      expect(leftContext).not.toBe(rightContext);
    } finally {
      await act(async () => {
        rootOne.unmount();
        rootTwo.unmount();
      });
      paneOne.remove();
      paneTwo.remove();
    }
  });

});
