import React, { useState, useEffect, useRef, useCallback } from "react";
import { TextEditorComponent } from "../core.editor/texteditor/TextEditorComponent";
import { OutputPanel } from "./output/OutputPanel";
import { QueryEditorStatusBar } from "./output/QueryEditorStatusBar";
import { QueryEditorHeader } from "./QueryEditorHeader";
import type { OutputContext, OutputMessage, ResultSet, ColumnType, Column } from "@queryeer/api/queryengine/OutputExtension";
import { IDLE_OUTPUT_CONTEXT } from "@queryeer/api/queryengine/OutputExtension";
import type { CancelRequestOptions, ExecuteRequestOptions, QueryScheduleState, ScheduleRequestOptions } from "@queryeer/api/queryengine/QueryEngineTypes.js";
import type { OutputSeverity, QueryResultCell } from "@queryeer/api/backend/Types.js";
import { getQueryEngineService } from "./QueryEngineService";
import { resolveOutputMaxRows } from "./output-limits";
import { getOutputRegistry } from "./output/OutputRegistry";
import { getQueryOutputFormatRegistry } from "./QueryOutputFormatRegistry";
import type { ResultFileWriter } from "./QueryOutputFormatRegistry";
import { queryTextRegistry } from "./QueryTextEditorRegistry";
import type { FileEntity } from "@queryeer/api/files/FileEntity";
import { getFileStateRegistry } from "../../core/plugin-runtime/FileStateRegistryImpl";
import { defineStateKey } from "@queryeer/api/files/FileStateRegistry";
import { getQueryViewStateStore, TEXT_OUTPUT_PRIMARY_ID } from "./QueryViewStateStore";
import { toQueryOutputSessionId } from "./query-session";
import { getCoreSecurityService } from "../core.security/service";
import type { EditorRegistryHost } from "@queryeer/api/editor/EditorCapability";
import type { OutlineRegistry } from "@queryeer/api/extensions/OutlineExtension";
import { QUERY_PLAN_OUTPUT_ID as PLAN_OUTPUT_ID } from "./query-plan/constants";
import { RecurringExecutionController } from "./RecurringExecutionController";
import { showsMessagesAfterCompletion } from "./completion-output";

type Props = {
  file?: FileEntity;
  editorRegistryHost?: EditorRegistryHost;
  outlineRegistry?: OutlineRegistry;
  editorInstanceId?: string;
  editorGroupId?: string;
  isActiveEditorGroup?: boolean;
};

type ActiveExecution = {
  executionId: string;
  unsubscribe: () => void;
};

type QueryEditorFileRuntimeState = {
  activeExecution?: ActiveExecution;
  schedule?: RecurringExecutionController;
  scheduleFileOutputPath?: string;
  pendingExecutionStart?: boolean;
  cancelPendingExecution?: boolean;
  executionAnchor?: ExecutionAnchor;
  securityRetryCount?: number;
  executionPrimaryOverride?: string;
  panelSelectedPrimaryId?: string;
  fileOutputPath?: string;
  fileOutputSchema?: Map<number, { columns: Column[] }>;
  fileOutputFormat?: string;
  fileOutputFinalizationExecutionId?: string;
  executeAfterFileOutputFinalization?: ExecuteRequestOptions;
};

type ExecutionAnchor = {
  line: number;
  column: number;
};

function toAbsoluteLocation(anchor: ExecutionAnchor, line?: number, column?: number): { line?: number; column?: number } {
  if (line === undefined) {
    return { line: undefined, column: undefined };
  }
  const absoluteLine = anchor.line + Math.max(0, line - 1);
  if (column === undefined) {
    return { line: absoluteLine, column: undefined };
  }
  const absoluteColumn = line <= 1 ? anchor.column + Math.max(0, column - 1) : column;
  return { line: absoluteLine, column: absoluteColumn };
}

type OutputContextBySession = Record<string, OutputContext>;

const OUTPUT_CONTEXT_KEY = defineStateKey<OutputContextBySession>("core.queryengine.outputContextBySession");
const FILE_OUTPUT_PRIMARY_ID = "core.queryengine.output.file";
/** File output writes every result set, already formatted, into this one export stream. */
const FILE_OUTPUT_STREAM_INDEX = -1;

/** Drops a cancelled execution's file output so no partial file or open handle is left behind. */
function discardFileOutputStream(state: QueryEditorFileRuntimeState, executionId: string): void {
  if (state.fileOutputPath == null) return;
  void window.appShell
    .discardExportStream({ executionId, resultSetIndex: FILE_OUTPUT_STREAM_INDEX })
    .catch(() => {});
}
const TABLE_OUTPUT_PRIMARY_ID = "core.queryengine.output.table";
const DEFAULT_OUTPUT_SESSION_KEY = "__default__";

function toOutputSessionStorageKey(outputSessionId: string | undefined): string {
  return outputSessionId ?? DEFAULT_OUTPUT_SESSION_KEY;
}

export function QueryEditorComponent({ file, editorRegistryHost, outlineRegistry, editorInstanceId, editorGroupId, isActiveEditorGroup }: Props): JSX.Element {
  const outputSessionId = toQueryOutputSessionId(editorGroupId, editorInstanceId ?? file?.fileId);
  const outputSessionStorageKey = toOutputSessionStorageKey(outputSessionId);
  const [outputContext, setOutputContext] = useState<OutputContext>(IDLE_OUTPUT_CONTEXT);
  const [splitPercent, setSplitPercent] = useState(60);
  const [outputCollapsed, setOutputCollapsed] = useState(false);
  const [editorHeaderCollapsed, setEditorHeaderCollapsed] = useState(false);
  const [selectedPrimaryId, setSelectedPrimaryId] = useState<string | null>(null);
  const [scheduleStatus, setScheduleStatus] = useState<QueryScheduleState | null>(null);

  const runtimeStateByFileIdRef = useRef(new Map<string, QueryEditorFileRuntimeState>());
  const handleExecuteRef = useRef<(retryExecuteOptions?: ExecuteRequestOptions | null) => void>(() => {});
  const handleCancelRef = useRef<(options?: CancelRequestOptions) => void>(() => {});
  const splitContainerRef = useRef<HTMLDivElement>(null);
  const splitPercentRef = useRef(splitPercent);
  const isDraggingRef = useRef(false);
  const executingRef = useRef(false);
  const fileIdRef = useRef(file?.fileId);
  const outputSessionIdRef = useRef(outputSessionId);
  const outputSessionStorageKeyRef = useRef(outputSessionStorageKey);
  const editorGroupIdRef = useRef(editorGroupId);
  const isActiveEditorGroupRef = useRef<boolean>(isActiveEditorGroup !== false);
  const disposedRef = useRef(false);
  // File whose pending run request this editor holds while it finishes starting another run.
  const heldRequestFileIdRef = useRef<string | null>(null);
  fileIdRef.current = file?.fileId;
  outputSessionIdRef.current = outputSessionId;
  outputSessionStorageKeyRef.current = outputSessionStorageKey;
  editorGroupIdRef.current = editorGroupId;
  isActiveEditorGroupRef.current = isActiveEditorGroup !== false;

  const getRuntimeState = (targetFileId: string): QueryEditorFileRuntimeState => {
    let state = runtimeStateByFileIdRef.current.get(targetFileId);
    if (!state) {
      state = {};
      runtimeStateByFileIdRef.current.set(targetFileId, state);
    }
    return state;
  };

  const peekRuntimeState = (targetFileId: string): QueryEditorFileRuntimeState | undefined => {
    return runtimeStateByFileIdRef.current.get(targetFileId);
  };

  const pruneRuntimeState = (targetFileId: string): void => {
    const state = runtimeStateByFileIdRef.current.get(targetFileId);
    if (!state) {
      return;
    }
    const hasAnyState = state.activeExecution !== undefined
      || state.schedule !== undefined
      || state.scheduleFileOutputPath !== undefined
      || state.pendingExecutionStart === true
      || state.cancelPendingExecution === true
      || state.executionAnchor !== undefined
      || state.securityRetryCount !== undefined
      || state.executionPrimaryOverride !== undefined
      || state.panelSelectedPrimaryId !== undefined
      || state.fileOutputPath !== undefined
      || state.fileOutputSchema !== undefined
      || state.fileOutputFormat !== undefined
      || state.fileOutputFinalizationExecutionId !== undefined
      || state.executeAfterFileOutputFinalization !== undefined;

    if (!hasAnyState) {
      runtimeStateByFileIdRef.current.delete(targetFileId);
    }
  };

  const clearRuntimeExecutionState = (targetFileId: string): void => {
    const state = runtimeStateByFileIdRef.current.get(targetFileId);
    if (!state) {
      return;
    }
    state.activeExecution = undefined;
    state.pendingExecutionStart = undefined;
    state.cancelPendingExecution = undefined;
    state.executionAnchor = undefined;
    state.securityRetryCount = undefined;
    state.fileOutputPath = undefined;
    state.fileOutputSchema = undefined;
    state.fileOutputFormat = undefined;
    state.fileOutputFinalizationExecutionId = undefined;
    state.executeAfterFileOutputFinalization = undefined;
    pruneRuntimeState(targetFileId);
  };

  const resolveStoredOutputContextForFile = useCallback((targetFileId: string): { context: OutputContext; hasStored: boolean } => {
    const bySession = getFileStateRegistry().get(targetFileId, OUTPUT_CONTEXT_KEY) ?? {};
    const sessionKey = outputSessionStorageKeyRef.current;
    const sessionContext = bySession[sessionKey];
    const fallbackContext = sessionKey !== DEFAULT_OUTPUT_SESSION_KEY
      ? bySession[DEFAULT_OUTPUT_SESSION_KEY]
      : undefined;
    const source = sessionContext ?? fallbackContext;
    if (!source) {
      return {
        hasStored: false,
        context: {
          ...IDLE_OUTPUT_CONTEXT,
          fileId: targetFileId,
          outputSessionId: outputSessionIdRef.current
        }
      };
    }
    return {
      hasStored: true,
      context: {
      ...IDLE_OUTPUT_CONTEXT,
      ...source,
      artifacts: source.artifacts ?? [],
      fileId: targetFileId,
      outputSessionId: outputSessionIdRef.current
      }
    };
  }, []);

  const readOutputContextForFile = useCallback((targetFileId: string): OutputContext => {
    return resolveStoredOutputContextForFile(targetFileId).context;
  }, [resolveStoredOutputContextForFile]);

  const writeOutputContextForFile = useCallback((targetFileId: string, next: OutputContext): void => {
    const reg = getFileStateRegistry();
    const bySession = reg.get(targetFileId, OUTPUT_CONTEXT_KEY) ?? {};
    const normalized: OutputContext = {
      ...IDLE_OUTPUT_CONTEXT,
      ...next,
      artifacts: next.artifacts ?? [],
      fileId: targetFileId,
      outputSessionId: outputSessionIdRef.current
    };
    reg.set(targetFileId, OUTPUT_CONTEXT_KEY, {
      ...bySession,
      [outputSessionStorageKeyRef.current]: normalized
    });
  }, []);

  const setPanelSelectedPrimary = useCallback((targetFileId: string, outputId: string | null) => {
    const runtimeState = getRuntimeState(targetFileId);
    if (outputId === null) {
      runtimeState.panelSelectedPrimaryId = undefined;
    } else {
      runtimeState.panelSelectedPrimaryId = outputId;
    }
    pruneRuntimeState(targetFileId);

    const selected = runtimeState.executionPrimaryOverride ?? outputId ?? null;
    if (fileIdRef.current === targetFileId) {
      setSelectedPrimaryId(selected);
    }
  }, []);

  // Restore per-file context and primary selection on tab switch
  useEffect(() => {
    const fileId = file?.fileId;
    if (!fileId) {
      setOutputContext(IDLE_OUTPUT_CONTEXT);
      setSelectedPrimaryId(null);
      setScheduleStatus(null);
      return;
    }
    const queryViewState = getQueryViewStateStore().read(fileId, outputSessionIdRef.current);
    const restored = resolveStoredOutputContextForFile(fileId);
    const restoredContext = restored.context;
    const defaultRowsTargetPrimaryId = restored.hasStored
      ? restoredContext.rowsTargetPrimaryId
      : (queryViewState.executionTargetOutputId
        ?? getOutputRegistry().getSelectablePrimaryContributors()[0]?.id
        ?? restoredContext.rowsTargetPrimaryId
        ?? null);
    const nextContext: OutputContext = {
      ...restoredContext,
      fileId,
      outputSessionId,
      textOutputFormat: restored.hasStored
        ? restoredContext.textOutputFormat
        : (queryViewState.textOutputFormat ?? restoredContext.textOutputFormat ?? "plain"),
      rowsTargetPrimaryId: defaultRowsTargetPrimaryId
    };
    setOutputContext(nextContext);

    const runtimeState = peekRuntimeState(fileId);
    setScheduleStatus(runtimeState?.schedule?.getStatus() ?? null);
    const nextSelected = runtimeState?.executionPrimaryOverride
      ?? runtimeState?.panelSelectedPrimaryId
      ?? queryViewState.panelActiveOutputId
      ?? defaultRowsTargetPrimaryId
      ?? null;
    setSelectedPrimaryId(nextSelected);
    setOutputCollapsed(queryViewState.outputPanelCollapsed ?? false);
    setEditorHeaderCollapsed(queryViewState.editorHeaderCollapsed ?? false);
    const restoredSplitPercent = queryViewState.editorSplitPercent ?? 60;
    splitPercentRef.current = restoredSplitPercent;
    setSplitPercent(restoredSplitPercent);
  }, [file?.fileId, outputSessionId, resolveStoredOutputContextForFile]);

  useEffect(() => {
    if (!file?.fileId || isActiveEditorGroup === false) {
      return;
    }

    const raf = requestAnimationFrame(() => {
      editorRegistryHost?.getActiveEditor()?.focus?.focus();
    });

    return () => {
      cancelAnimationFrame(raf);
    };
  }, [file?.fileId, isActiveEditorGroup, editorRegistryHost]);

  useEffect(() => {
    const fileId = file?.fileId;
    if (!fileId) {
      return;
    }
    return getQueryViewStateStore().subscribe(fileId, outputSessionIdRef.current, (state) => {
      if (state.outputPanelCollapsed !== undefined) {
        setOutputCollapsed(state.outputPanelCollapsed);
      }
      if (state.editorHeaderCollapsed !== undefined) {
        setEditorHeaderCollapsed(state.editorHeaderCollapsed);
      }
      if (state.editorSplitPercent !== undefined) {
        splitPercentRef.current = state.editorSplitPercent;
        setSplitPercent(state.editorSplitPercent);
      }
    });
  }, [file?.fileId, outputSessionIdRef.current]);

  const updateOutputContextForFile = useCallback(
    (targetFileId: string, updater: (prev: OutputContext) => OutputContext) => {
      const prev = readOutputContextForFile(targetFileId);
      const next = updater(prev);
      writeOutputContextForFile(targetFileId, next);
      if (fileIdRef.current === targetFileId) {
        setOutputContext({
          ...IDLE_OUTPUT_CONTEXT,
          ...next,
          artifacts: next.artifacts ?? [],
          fileId: targetFileId,
          outputSessionId: outputSessionIdRef.current
        });
      }
    },
    [readOutputContextForFile, writeOutputContextForFile]
  );

  const setExecutionPrimaryOverride = useCallback((targetFileId: string, outputId: string | null) => {
    const runtimeState = getRuntimeState(targetFileId);
    if (outputId === null) {
      runtimeState.executionPrimaryOverride = undefined;
    } else {
      runtimeState.executionPrimaryOverride = outputId;
    }
    pruneRuntimeState(targetFileId);
    const fallback = runtimeState.panelSelectedPrimaryId
      ?? readOutputContextForFile(targetFileId).rowsTargetPrimaryId
      ?? null;
    const selected = outputId ?? fallback;
    if (fileIdRef.current === targetFileId) {
      setSelectedPrimaryId(selected);
    }
  }, [readOutputContextForFile]);

  // Runs a pending request aimed at the file this editor currently shows. The editor component is
  // reused across a group's files, so a request for a tab that was not shown yet (e.g. a just-created
  // tab) is taken when the editor switches to it. While a run is still starting the request is left
  // in the queue (handleExecute would drop it) and taken when that start finishes. The editor holds
  // it meanwhile, so a slow start (e.g. a vault unlock prompt) doesn't let it expire. A held request
  // the editor doesn't take (it left the file) gets its time limit back; see releaseHeldRequest.
  const takePendingRequestForCurrentFile = (): void => {
    const targetFileId = fileIdRef.current;
    if (!targetFileId || disposedRef.current) {
      return;
    }
    const service = getQueryEngineService();
    if (service.peekExecuteOptions()?.fileIdOverride !== targetFileId) {
      return;
    }
    if (executingRef.current) {
      service.holdExecuteRequest(targetFileId);
      heldRequestFileIdRef.current = targetFileId;
      return;
    }
    const pendingOptions = service.consumeExecuteOptions({
      fileId: targetFileId,
      targetOutputSessionId: outputSessionIdRef.current,
      targetEditorGroupId: editorGroupIdRef.current,
      isActiveEditorGroup: isActiveEditorGroupRef.current
    });
    if (pendingOptions) {
      handleExecuteRef.current(pendingOptions);
    }
  };

  const releaseHeldRequest = (): void => {
    const heldFileId = heldRequestFileIdRef.current;
    heldRequestFileIdRef.current = null;
    if (heldFileId) {
      getQueryEngineService().releaseExecuteRequest(heldFileId);
    }
  };

  const handleExecute = useCallback((retryExecuteOptions?: ExecuteRequestOptions | null) => {
    if (executingRef.current) {
      return;
    }
    executingRef.current = true;

    const run = async () => {
      const targetFileId = retryExecuteOptions?.fileIdOverride ?? file?.fileId;
      if (!targetFileId) return;
      const runtimeState = getRuntimeState(targetFileId);
      if (runtimeState.fileOutputFinalizationExecutionId) {
        if (retryExecuteOptions?.scheduled !== true) {
          const deferredOptions = retryExecuteOptions ?? getQueryEngineService().consumeExecuteOptions({
            fileId: targetFileId,
            targetOutputSessionId: outputSessionIdRef.current,
            targetEditorGroupId: editorGroupIdRef.current,
            isActiveEditorGroup: isActiveEditorGroupRef.current
          }) ?? {};
          runtimeState.executeAfterFileOutputFinalization = {
            ...deferredOptions,
            fileIdOverride: targetFileId,
            targetOutputSessionId: deferredOptions.targetOutputSessionId ?? outputSessionIdRef.current,
            targetEditorGroupId: deferredOptions.targetEditorGroupId ?? editorGroupIdRef.current
          };
        }
        return;
      }
      if (runtimeState.securityRetryCount === undefined) {
        runtimeState.securityRetryCount = 0;
      }

      // Cancel any existing execution for this file before starting a new one
      const existingExecution = runtimeState.activeExecution;
      if (existingExecution) {
        existingExecution.unsubscribe();
        discardFileOutputStream(runtimeState, existingExecution.executionId);
        await getQueryEngineService().cancel(existingExecution.executionId).catch(() => {});
        runtimeState.activeExecution = undefined;
      }

      const executeOptions = retryExecuteOptions ?? getQueryEngineService().consumeExecuteOptions({
        fileId: targetFileId,
        targetOutputSessionId: outputSessionIdRef.current,
        targetEditorGroupId: editorGroupIdRef.current,
        isActiveEditorGroup: isActiveEditorGroupRef.current
      });
      if (!executeOptions && isActiveEditorGroupRef.current === false) {
        return;
      }

      const activeEditorFileId = queryTextRegistry.getActiveFile(editorInstanceId)?.fileId;
      if (!executeOptions?.textOverride && !executeOptions?.fileIdOverride && activeEditorFileId && activeEditorFileId !== targetFileId) {
        return;
      }
      const activeEditor = !activeEditorFileId || activeEditorFileId === targetFileId
        ? queryTextRegistry.getActiveEditor(editorInstanceId)
        : null;
      const useSelection = executeOptions?.useSelection !== false;
      const selectedText = useSelection ? (activeEditor?.getSelectedText() ?? "") : "";
      const fullText = activeEditor?.getContent()
        ?? queryTextRegistry.getModelForFile(targetFileId)?.getContent()
        ?? "";
      const text = executeOptions?.textOverride ?? (selectedText.trim() ? selectedText : fullText);
      if (!text.trim()) return;

      const selection = !executeOptions?.textOverride ? (activeEditor?.getSelection() ?? null) : null;
      const anchor: ExecutionAnchor = !executeOptions?.textOverride && selectedText.trim() && selection
        ? {
            line: Math.min(selection.selectionStartLineNumber, selection.positionLineNumber),
            column:
              selection.selectionStartLineNumber < selection.positionLineNumber
                ? selection.selectionStartColumn
                : (selection.selectionStartLineNumber > selection.positionLineNumber
                  ? selection.positionColumn
                  : Math.min(selection.selectionStartColumn, selection.positionColumn))
          }
        : { line: 1, column: 1 };
      runtimeState.executionAnchor = anchor;

      const panelState = getQueryViewStateStore().read(targetFileId, outputSessionIdRef.current);
      const selectedFromToolbar = executeOptions?.outputIdOverride ?? panelState.executionTargetOutputId;
      const outputRegistry = getOutputRegistry();
      const selectablePrimaryIds = outputRegistry.getSelectablePrimaryContributors().map((output) => output.id);
      const isSelectedPrimary = selectedFromToolbar
        ? selectablePrimaryIds.includes(selectedFromToolbar)
        : false;
      const registrySelectedPrimaryId = outputRegistry.getSelectedPrimaryIdForSession(outputSessionIdRef.current);
      const fallbackPrimaryId = registrySelectedPrimaryId && selectablePrimaryIds.includes(registrySelectedPrimaryId)
        ? registrySelectedPrimaryId
        : (selectablePrimaryIds[0] ?? TEXT_OUTPUT_PRIMARY_ID);
      const targetPrimaryCandidate = isSelectedPrimary ? selectedFromToolbar : panelState.executionTargetOutputId;
      const targetPrimaryId = targetPrimaryCandidate && selectablePrimaryIds.includes(targetPrimaryCandidate)
        ? targetPrimaryCandidate
        : fallbackPrimaryId;
      const panelOutputId = executeOptions?.outputIdOverride ?? targetPrimaryId;

      const isFileOutput = targetPrimaryId === FILE_OUTPUT_PRIMARY_ID;
      runtimeState.fileOutputPath = undefined;
      runtimeState.fileOutputSchema = undefined;
      runtimeState.fileOutputFormat = undefined;

      if (isFileOutput) {
        const format = executeOptions?.formatOverride ?? panelState.textOutputFormat ?? "plain";
        const ext = format === "json" ? "json" : format === "csv" ? "csv" : "txt";
        let outputPath = executeOptions?.scheduled ? runtimeState.scheduleFileOutputPath : undefined;
        if (!outputPath) {
          const dialogResult = await window.appShell.showDialogSave({
            title: executeOptions?.scheduled ? "Save Scheduled Query Results" : "Save Query Result",
            defaultPath: `query-result.${ext}`,
            filters: [
              { name: ext.toUpperCase(), extensions: [ext] },
              { name: "All Files", extensions: ["*"] }
            ]
          });
          if (disposedRef.current) return;
          if (dialogResult.canceled || !dialogResult.filePath) {
            if (executeOptions?.scheduled) {
              runtimeState.schedule?.pause("File output path was not selected");
            }
            return;
          }
          outputPath = dialogResult.filePath;
          if (executeOptions?.scheduled) runtimeState.scheduleFileOutputPath = outputPath;
        }
        runtimeState.fileOutputPath = outputPath;
        runtimeState.fileOutputSchema = new Map();
        runtimeState.fileOutputFormat = format;
      }

      outputRegistry.notifyExecutionStart({ fileId: targetFileId, outputSessionId: outputSessionIdRef.current }, targetPrimaryId);
      setPanelSelectedPrimary(targetFileId, panelOutputId ?? null);
      setExecutionPrimaryOverride(targetFileId, panelOutputId ?? null);

      const persistedFormat = executeOptions?.formatOverride ?? getQueryViewStateStore().read(targetFileId, outputSessionIdRef.current).textOutputFormat;
      updateOutputContextForFile(targetFileId, (prev) => ({
        ...IDLE_OUTPUT_CONTEXT,
        fileId: targetFileId,
        state: "running",
        textOutputFormat: persistedFormat ?? prev.textOutputFormat,
        rowsTargetPrimaryId: targetPrimaryId,
        fetchedRowCount: 0,
        executionStartedAtMs: Date.now()
      }));

      try {
        const service = getQueryEngineService();
        runtimeState.pendingExecutionStart = true;
        runtimeState.cancelPendingExecution = undefined;
        const executionId = await service.execute({
          fileId: targetFileId,
          text,
          targetOutputSessionId: executeOptions?.targetOutputSessionId ?? outputSessionIdRef.current,
          interactiveSecurity: executeOptions?.scheduled !== true,
          ...(executeOptions?.scheduled === true ? { scheduled: true } : {}),
          ...(executeOptions?.optionsOverride ? { options: executeOptions.optionsOverride } : {}),
          ...(executeOptions?.engineOverride ? { ...executeOptions.engineOverride, standalone: true } : {})
        });
        if (executeOptions?.scheduled) runtimeState.schedule?.recordSuccess();
        runtimeState.pendingExecutionStart = undefined;

        if (runtimeState.cancelPendingExecution === true) {
          runtimeState.cancelPendingExecution = undefined;
          void service.cancel(executionId).catch(() => {});
          clearRuntimeExecutionState(targetFileId);
          updateOutputContextForFile(targetFileId, (prev) => ({
            ...prev,
            state: "cancelled",
            progress: null,
            executionStartedAtMs: null
          }));
          setExecutionPrimaryOverride(targetFileId, null);
          return;
        }

        // File output formats rows as they arrive and streams them next to the chosen file,
        // so result size is never bounded by memory.
        let fileOutputWriter: ResultFileWriter | undefined;
        let fileOutputSetIndex: number | undefined;
        if (runtimeState.fileOutputPath != null) {
          const formatRegistry = getQueryOutputFormatRegistry();
          fileOutputWriter = (formatRegistry.getFormatter(runtimeState.fileOutputFormat ?? "plain")
            ?? formatRegistry.getFormatter("plain"))?.createFileWriter();
          void window.appShell
            .openExportStream({ executionId, resultSetIndex: FILE_OUTPUT_STREAM_INDEX, targetPath: runtimeState.fileOutputPath })
            .catch(() => {});
        }
        const writeFileOutput = (resultSetIndex: number, rows?: QueryResultCell[][]): void => {
          if (!fileOutputWriter) return;
          let text = "";
          if (fileOutputSetIndex !== resultSetIndex) {
            fileOutputSetIndex = resultSetIndex;
            const columns = runtimeState.fileOutputSchema?.get(resultSetIndex)?.columns ?? [];
            text += fileOutputWriter.beginResultSet({ resultSetIndex, columns });
          }
          if (rows) text += fileOutputWriter.writeRows(rows);
          if (text.length === 0) return;
          // A failed write rejects the stream; finalization reports it.
          void window.appShell
            .appendExportText({ executionId, resultSetIndex: FILE_OUTPUT_STREAM_INDEX, text })
            .catch(() => {});
        };

        const unsubscribe = service.subscribe(executionId, (event) => {
          if (event.method === "queryengine.progress") {
            const p = event.params as { percent?: number; message?: string };
            updateOutputContextForFile(targetFileId, (prev) => ({
              ...prev,
              progress: { percent: p.percent, message: p.message }
            }));
          } else if (event.method === "queryengine.chunkStart") {
            const p = event.params as { resultSetIndex: number; schema: { columns: Array<{ name: string; type: ColumnType }>; metadata?: Record<string, string> } };
            // Preserve schema for file output export-stream reconstruction
            const schemas = runtimeState.fileOutputSchema;
            schemas?.set(p.resultSetIndex, { columns: p.schema.columns });

            writeFileOutput(p.resultSetIndex);

            updateOutputContextForFile(targetFileId, (prev) => {
              if (prev.resultSets.some((rs) => rs.resultSetIndex === p.resultSetIndex)) return prev;
              return {
                ...prev,
                resultSets: [
                  ...prev.resultSets,
                  { resultSetIndex: p.resultSetIndex, schema: p.schema, metadata: p.schema.metadata, rows: [], rowLimitExceeded: false }
                ]
              };
            });
          } else if (event.method === "queryengine.chunkRows") {
            const p = event.params as {
              resultSetIndex: number;
              rows: QueryResultCell[][];
              messages?: Array<{ severity: OutputSeverity; message: string; line?: number; column?: number; details?: Record<string, unknown> }>;
            };
            const registry = getOutputRegistry();

            const currentCtx = readOutputContextForFile(targetFileId);
            const rowsTargetPrimaryId = currentCtx.rowsTargetPrimaryId;
            const isTableOutput = rowsTargetPrimaryId === TABLE_OUTPUT_PRIMARY_ID;
            const currentSet = currentCtx.resultSets.find((rs) => rs.resultSetIndex === p.resultSetIndex);

            // Handle output messages (info/warnings/errors from the engine)
            if (p.messages && p.messages.length > 0) {
              const executionAnchor = runtimeState.executionAnchor ?? { line: 1, column: 1 };
              const outputMessages: OutputMessage[] = p.messages.map((m) => ({
                ...toAbsoluteLocation(
                  executionAnchor,
                  m.line ?? (typeof m.details?.line === "number" ? m.details.line : undefined),
                  m.column ?? (typeof m.details?.column === "number" ? m.details.column : undefined)
                ),
                severity: m.severity,
                message: m.message
              }));
              updateOutputContextForFile(targetFileId, (prev) => ({
                ...prev,
                output: [...prev.output, ...outputMessages]
              }));
            }

            // Message-only chunks (no rows) skip row processing
            if (p.rows.length === 0) {
              return;
            }

            updateOutputContextForFile(targetFileId, (prev) => ({
              ...prev,
              fetchedRowCount: prev.fetchedRowCount + p.rows.length
            }));

            // ---- File output: pipe ALL rows to the export stream, no in-memory accumulation ----
            if (rowsTargetPrimaryId === FILE_OUTPUT_PRIMARY_ID) {
              writeFileOutput(p.resultSetIndex, p.rows);
              if (currentSet?.rowLimitExceeded) return;
              updateOutputContextForFile(targetFileId, (prev) => ({
                ...prev,
                resultSets: prev.resultSets.map((rs) =>
                  rs.resultSetIndex === p.resultSetIndex
                    ? { ...rs, rowLimitExceeded: true, rows: [] }
                    : rs
                )
              }));
              return;
            }

            if (isTableOutput) {
              if (currentSet?.rowLimitExceeded) {
                void window.appShell.appendExportChunk({
                  executionId,
                  resultSetIndex: p.resultSetIndex,
                  rows: p.rows
                });
                return;
              }

              const maxRows = resolveOutputMaxRows();
              const previousRowCount = currentSet?.rowCount ?? currentSet?.rows.length ?? 0;
              const remainingRows = maxRows === -1 ? p.rows.length : Math.max(0, maxRows - previousRowCount);
              const retainedRows = remainingRows >= p.rows.length ? p.rows : p.rows.slice(0, remainingRows);
              if (retainedRows.length > 0) {
                registry.notifyChunkRows({
                  fileId: targetFileId,
                  outputSessionId: outputSessionIdRef.current,
                  resultSetIndex: p.resultSetIndex,
                  rows: retainedRows
                }, rowsTargetPrimaryId);
              }

              updateOutputContextForFile(targetFileId, (prev) => {
                if (currentSet === undefined) {
                  // chunkStart was missed (e.g. rapid re-execution race).
                  // Create the resultSet entry on-the-fly so the grid has schema + rowCount
                  return {
                    ...prev,
                    resultSets: [
                      ...prev.resultSets,
                      {
                        resultSetIndex: p.resultSetIndex,
                        schema: { columns: [] },
                        rows: [],
                        rowCount: retainedRows.length,
                        rowLimitExceeded: maxRows !== -1 && retainedRows.length < p.rows.length
                      }
                    ]
                  };
                }
                const sets = prev.resultSets.map((rs): ResultSet => {
                  if (rs.resultSetIndex !== p.resultSetIndex) return rs;
                  const rowCount = (rs.rowCount ?? rs.rows.length) + retainedRows.length;
                  if (maxRows !== -1 && retainedRows.length < p.rows.length) {
                    void (async () => {
                      await window.appShell.openExportStream({ executionId, resultSetIndex: p.resultSetIndex });
                      await window.appShell.appendExportChunk({
                        executionId,
                        resultSetIndex: p.resultSetIndex,
                        rows: p.rows.slice(retainedRows.length)
                      });
                    })();
                    return { ...rs, rowCount, rowLimitExceeded: true };
                  }
                  return { ...rs, rowCount };
                });
                return {
                  ...prev,
                  resultSets: sets
                };
              });
              return;
            }

            // Notify the primary contributor before updating state so table-like outputs can
            // apply chunk updates incrementally rather than diffing a full rows array.
            registry.notifyChunkRows({
              fileId: targetFileId,
              outputSessionId: outputSessionIdRef.current,
              resultSetIndex: p.resultSetIndex,
              rows: p.rows
            }, rowsTargetPrimaryId);

            if (currentSet?.rowLimitExceeded) {
              // Pipe overflow rows to the export file — do not accumulate in memory
              void window.appShell.appendExportChunk({
                executionId,
                resultSetIndex: p.resultSetIndex,
                rows: p.rows
              });
              return;
            }

            updateOutputContextForFile(targetFileId, (prev) => {
              const maxRows = resolveOutputMaxRows();
              const sets = prev.resultSets.map((rs): ResultSet => {
                if (rs.resultSetIndex !== p.resultSetIndex) return rs;
                const combined = [...rs.rows, ...p.rows];
                if (maxRows !== -1 && combined.length >= maxRows) {
                  // Open the export stream for this result set (fire-and-forget; path resolved on completed)
                  void window.appShell.openExportStream({ executionId, resultSetIndex: p.resultSetIndex });
                  return { ...rs, rows: combined.slice(0, maxRows), rowLimitExceeded: true };
                }
                return { ...rs, rows: combined };
              });
              return {
                ...prev,
                resultSets: sets
              };
            });
          } else if (event.method === "queryengine.completed") {
            const p = event.params as { metrics?: { durationMs?: number; rowCount?: number }; features?: string[]; artifacts?: OutputContext["artifacts"] };
            const artifacts = p.artifacts ?? [];
            const hasPlanGraphArtifact = artifacts.some((artifact) => artifact.kind === "graph" && artifact.capability === "plan");
            runtimeState.activeExecution = undefined;
            runtimeState.securityRetryCount = undefined;
            runtimeState.schedule?.recordSuccess();
            updateOutputContextForFile(targetFileId, (prev) => ({
              ...prev,
              state: "completed",
              metrics: p.metrics ?? null,
              features: p.features ?? ["rows"],
              artifacts,
              progress: null,
              executionStartedAtMs: null
            }));

            if (hasPlanGraphArtifact && runtimeState.fileOutputPath == null) {
              setPanelSelectedPrimary(targetFileId, PLAN_OUTPUT_ID);
              if (isActiveEditorGroupRef.current) {
                requestAnimationFrame(() => {
                  editorRegistryHost?.getActiveEditor()?.focus?.focus();
                });
              }
            } else {
              const completedCtx = readOutputContextForFile(targetFileId);
              if (showsMessagesAfterCompletion({
                fetchedRowCount: completedCtx.fetchedRowCount,
                messages: completedCtx.output,
                targetPrimaryId,
                excludedPrimaryIds: [TEXT_OUTPUT_PRIMARY_ID, FILE_OUTPUT_PRIMARY_ID],
                // Clicking an output tab during the run clears the override set when it started
                userPickedOutput: runtimeState.executionPrimaryOverride !== (panelOutputId ?? undefined)
              })) {
                setPanelSelectedPrimary(targetFileId, TEXT_OUTPUT_PRIMARY_ID);
              }
            }
            setExecutionPrimaryOverride(targetFileId, null);

            // Finalize any open export streams and patch exportPath back into the result set
            const ctx = readOutputContextForFile(targetFileId);
            const fileOutputPath = runtimeState.fileOutputPath;

            const isFileOutput = fileOutputPath != null;

            if (isFileOutput) {
              runtimeState.fileOutputFinalizationExecutionId = executionId;
              // File output: close the formatted stream, then move it over the chosen file
              const fileStream = { executionId, resultSetIndex: FILE_OUTPUT_STREAM_INDEX };
              void (async () => {
                try {
                  if (!fileOutputWriter) {
                    throw new Error(`No formatter found for '${runtimeState.fileOutputFormat ?? "plain"}'`);
                  }
                  const tail = fileOutputWriter.end();
                  if (tail.length > 0) {
                    await window.appShell.appendExportText({ ...fileStream, text: tail });
                  }
                  const { exportPath } = await window.appShell.finalizeExportStream(fileStream);
                  if (runtimeState.fileOutputFinalizationExecutionId === executionId) {
                    updateOutputContextForFile(targetFileId, (prev) => ({
                      ...prev,
                      resultSets: prev.resultSets.map((s) => ({
                        ...s,
                        rowLimitExceeded: true,
                        exportPath
                      }))
                    }));
                  }
                } catch (err) {
                  console.error("[QueryEditor] File output failed:", err);
                  void window.appShell.discardExportStream(fileStream).catch(() => {});
                  if (runtimeState.fileOutputFinalizationExecutionId === executionId) {
                    const reason = err instanceof Error ? err.message : String(err);
                    updateOutputContextForFile(targetFileId, (prev) => ({
                      ...prev,
                      output: [...prev.output, { severity: "error", message: `Could not write ${fileOutputPath}: ${reason}` }],
                      resultSets: prev.resultSets.map((s) => ({ ...s, rowLimitExceeded: false, exportPath: undefined }))
                    }));
                  }
                } finally {
                  if (runtimeState.fileOutputFinalizationExecutionId === executionId) {
                    const deferredExecution = runtimeState.executeAfterFileOutputFinalization;
                    runtimeState.executeAfterFileOutputFinalization = undefined;
                    clearRuntimeExecutionState(targetFileId);
                    if (deferredExecution !== undefined && !disposedRef.current) {
                      handleExecuteRef.current(deferredExecution);
                    }
                  }
                }
              })();
            } else {
              for (const rs of ctx.resultSets) {
                if (!rs.rowLimitExceeded) continue;
                void window.appShell
                  .finalizeExportStream({ executionId, resultSetIndex: rs.resultSetIndex })
                  .then(({ exportPath }) => {
                    updateOutputContextForFile(targetFileId, (prev) => ({
                      ...prev,
                      resultSets: prev.resultSets.map((s) =>
                        s.resultSetIndex === rs.resultSetIndex ? { ...s, exportPath } : s
                      )
                    }));
                  });
              }
              clearRuntimeExecutionState(targetFileId);
            }
          } else if (event.method === "queryengine.failed") {
            if (fileOutputWriter) {
              fileOutputWriter = undefined;
              void window.appShell
                .discardExportStream({ executionId, resultSetIndex: FILE_OUTPUT_STREAM_INDEX })
                .catch(() => {});
            }
            const p = event.params as {
              error?: { code: string; message: string; details?: Record<string, unknown> };
            };
            const executionAnchor = runtimeState.executionAnchor ?? { line: 1, column: 1 };
            const relativeLine =
              typeof p.error?.details?.line === "number"
                ? p.error.details.line
                : undefined;
            const relativeColumn =
              typeof p.error?.details?.column === "number"
                ? p.error.details.column
                : undefined;
            const absoluteLocation = toAbsoluteLocation(executionAnchor, relativeLine, relativeColumn);
            const errorWithLocation = p.error
              ? {
                  ...p.error,
                  details: {
                    ...(p.error.details ?? {}),
                    ...(absoluteLocation.line !== undefined ? { line: absoluteLocation.line } : {}),
                    ...(absoluteLocation.column !== undefined ? { column: absoluteLocation.column } : {})
                  }
                }
              : null;
            if (p.error?.code === "SECURITY_SESSION_CLOSED") {
              if (executeOptions?.scheduled) {
                clearRuntimeExecutionState(targetFileId);
                runtimeState.schedule?.pause("Security vault is locked");
                updateOutputContextForFile(targetFileId, (prev) => ({
                  ...prev,
                  state: "failed",
                  error: errorWithLocation,
                  progress: null,
                  executionStartedAtMs: null
                }));
                setPanelSelectedPrimary(targetFileId, TEXT_OUTPUT_PRIMARY_ID);
                setExecutionPrimaryOverride(targetFileId, null);
                return;
              }
              const retryCount = runtimeState.securityRetryCount ?? 0;
              clearRuntimeExecutionState(targetFileId);
              updateOutputContextForFile(targetFileId, (prev) => ({
                ...prev,
                state: "failed",
                error: errorWithLocation,
                progress: null,
                executionStartedAtMs: null
              }));
              setExecutionPrimaryOverride(targetFileId, null);

              void (async () => {
                let accepted = false;
                const security = getCoreSecurityService();
                try {
                  accepted = security
                    ? await security.ensureUnlockedForSecretAccess({ interactive: true })
                    : false;
                } catch {
                  accepted = false;
                }

                if (accepted && retryCount < 1) {
                  const latestState = peekRuntimeState(targetFileId);
                  if (latestState?.activeExecution || latestState?.pendingExecutionStart === true) {
                    return;
                  }
                  const retryState = getRuntimeState(targetFileId);
                  retryState.securityRetryCount = retryCount + 1;
                  handleExecuteRef.current(executeOptions);
                  return;
                }

                setPanelSelectedPrimary(targetFileId, TEXT_OUTPUT_PRIMARY_ID);
                setExecutionPrimaryOverride(targetFileId, null);
              })();
              return;
            }
            clearRuntimeExecutionState(targetFileId);
            updateOutputContextForFile(targetFileId, (prev) => ({
              ...prev,
              state: "failed",
              error: errorWithLocation ?? { code: "UNKNOWN", message: "Query failed" },
              progress: null,
              executionStartedAtMs: null
            }));
            setPanelSelectedPrimary(targetFileId, TEXT_OUTPUT_PRIMARY_ID);
            setExecutionPrimaryOverride(targetFileId, null);
          }
        });

        runtimeState.activeExecution = { executionId, unsubscribe };
      } catch (error) {
        runtimeState.pendingExecutionStart = undefined;
        if (runtimeState.cancelPendingExecution === true) {
          runtimeState.cancelPendingExecution = undefined;
          clearRuntimeExecutionState(targetFileId);
          updateOutputContextForFile(targetFileId, (prev) => ({
            ...prev,
            state: "cancelled",
            progress: null,
            executionStartedAtMs: null
          }));
          setExecutionPrimaryOverride(targetFileId, null);
          return;
        }
        clearRuntimeExecutionState(targetFileId);
        if (executeOptions?.scheduled) {
          const message = error instanceof Error ? error.message : String(error);
          if (message.includes("SECURITY_SESSION_CLOSED") || message.toLowerCase().includes("vault")) {
            runtimeState.schedule?.pause("Security vault is locked");
          } else {
            runtimeState.schedule?.recordInfrastructureFailure("Backend is unavailable after repeated attempts");
          }
        }
        updateOutputContextForFile(targetFileId, () => ({
          ...IDLE_OUTPUT_CONTEXT,
          state: "failed",
          error: {
            code: "EXECUTE_ERROR",
            message: error instanceof Error ? error.message : String(error)
          },
          executionStartedAtMs: null
        }));
        setPanelSelectedPrimary(targetFileId, TEXT_OUTPUT_PRIMARY_ID);
        setExecutionPrimaryOverride(targetFileId, null);
      }
    };

    run().finally(() => {
      executingRef.current = false;
      const heldFileId = heldRequestFileIdRef.current;
      heldRequestFileIdRef.current = null;
      takePendingRequestForCurrentFile();
      // Still pending if the editor left the file meanwhile: restart its time limit.
      if (heldFileId) {
        getQueryEngineService().releaseExecuteRequest(heldFileId);
      }
    });
  }, [
    file?.fileId,
    setExecutionPrimaryOverride,
    setPanelSelectedPrimary,
    updateOutputContextForFile,
    editorRegistryHost,
    readOutputContextForFile
  ]);

  const stopSchedule = useCallback((targetFileId: string): void => {
    const runtimeState = peekRuntimeState(targetFileId);
    if (!runtimeState?.schedule) {
      return;
    }
    runtimeState.schedule.stop();
    runtimeState.schedule = undefined;
    runtimeState.scheduleFileOutputPath = undefined;
    getQueryEngineService().notifyScheduleChanged({
      fileId: targetFileId,
      outputSessionId: outputSessionIdRef.current,
      state: undefined
    });
    if (fileIdRef.current === targetFileId) setScheduleStatus(null);
    pruneRuntimeState(targetFileId);
  }, []);

  const handleSchedule = useCallback((options: ScheduleRequestOptions) => {
    const targetFileId = options.fileIdOverride ?? fileIdRef.current;
    if (!targetFileId) {
      return;
    }
    const runtimeState = getRuntimeState(targetFileId);
    stopSchedule(targetFileId);
    const targetOutputSessionId = options.targetOutputSessionId ?? outputSessionIdRef.current;
    const schedule = new RecurringExecutionController(
      options.intervalSeconds,
      () => {
        const latestState = peekRuntimeState(targetFileId);
        if (!latestState?.schedule
          || latestState.activeExecution
          || latestState.pendingExecutionStart
          || latestState.fileOutputFinalizationExecutionId
          || executingRef.current) {
          return;
        }
        handleExecuteRef.current({
          fileIdOverride: targetFileId,
          targetOutputSessionId,
          targetEditorGroupId: options.targetEditorGroupId ?? editorGroupIdRef.current,
          useSelection: false,
          scheduled: true
        });
      },
      (state) => {
        getQueryEngineService().notifyScheduleChanged({ fileId: targetFileId, outputSessionId: targetOutputSessionId, state });
        if (fileIdRef.current === targetFileId) setScheduleStatus(state);
      }
    );
    runtimeState.schedule = schedule;
    schedule.start();
  }, [stopSchedule]);

  const handleCancel = useCallback((options?: CancelRequestOptions) => {
    const targetFileId = options?.fileIdOverride ?? file?.fileId;
    if (!targetFileId) return;

    const runtimeState = getRuntimeState(targetFileId);
    stopSchedule(targetFileId);

    const execution = runtimeState.activeExecution;
    if (!execution) {
      if (runtimeState.pendingExecutionStart === true) {
        runtimeState.cancelPendingExecution = true;
        updateOutputContextForFile(targetFileId, (prev) => ({
          ...prev,
          state: "cancelled",
          progress: null,
          executionStartedAtMs: null
        }));
        setExecutionPrimaryOverride(targetFileId, null);
      }
      return;
    }

    execution.unsubscribe();
    void getQueryEngineService()
      .cancel(execution.executionId)
      .catch(() => {});
    discardFileOutputStream(runtimeState, execution.executionId);
    clearRuntimeExecutionState(targetFileId);
    updateOutputContextForFile(targetFileId, (prev) => ({
      ...prev,
      state: "cancelled",
      progress: null,
      executionStartedAtMs: null
    }));
    setExecutionPrimaryOverride(targetFileId, null);
  }, [file?.fileId, updateOutputContextForFile, setExecutionPrimaryOverride, stopSchedule]);

  useEffect(() => {
    handleExecuteRef.current = handleExecute;
  }, [handleExecute]);

  useEffect(() => {
    handleCancelRef.current = handleCancel;
  }, [handleCancel]);

  // Take a request aimed at a file when this editor switches to it. Untargeted requests are
  // handled by the mount effect and the execute-request listener below.
  const currentFileId = file?.fileId;
  useEffect(() => {
    takePendingRequestForCurrentFile();
    return () => {
      // Leaving the file (or unmounting) while holding its request: restart its time limit.
      if (heldRequestFileIdRef.current === currentFileId) {
        releaseHeldRequest();
      }
    };
  }, [currentFileId]);

  useEffect(() => {
    const service = getQueryEngineService();

    // On mount, consume any pending execution options targeting this file
    const targetFileId = fileIdRef.current;
    if (targetFileId) {
      const pendingOptions = service.consumeExecuteOptions({
        fileId: targetFileId,
        targetOutputSessionId: outputSessionIdRef.current,
        targetEditorGroupId: editorGroupIdRef.current,
        isActiveEditorGroup: isActiveEditorGroupRef.current
      });
      if (pendingOptions) {
        handleExecuteRef.current(pendingOptions);
      }
    }

    const unsubExec = service.onExecuteRequest(() => {
      const pending = service.peekExecuteOptions();
      if (pending?.targetOutputSessionId && pending.targetOutputSessionId !== outputSessionIdRef.current) {
        return;
      }
      if (pending?.targetEditorGroupId && pending.targetEditorGroupId !== editorGroupIdRef.current) {
        return;
      }
      if (pending?.fileIdOverride && pending.fileIdOverride !== fileIdRef.current) {
        return;
      }
      if (!pending?.targetOutputSessionId && !pending?.targetEditorGroupId && isActiveEditorGroupRef.current === false) {
        return;
      }
      if (pending?.fileIdOverride) {
        // Aimed at the file this editor shows: take it, or hold it while a run is starting.
        takePendingRequestForCurrentFile();
        return;
      }
      if (pending && executingRef.current) {
        // Meant for this (active) editor now, which is still starting a run: drop it instead of
        // leaving it queued for a later run or a newly created editor.
        service.discardExecuteRequest(pending);
        return;
      }
      handleExecuteRef.current();
    });
    const unsubCancel = service.onCancelRequest((options) => {
      if (options?.targetOutputSessionId && options.targetOutputSessionId !== outputSessionIdRef.current) return;
      if (options?.targetEditorGroupId && options.targetEditorGroupId !== editorGroupIdRef.current) return;
      if (options?.fileIdOverride
        && options.fileIdOverride !== fileIdRef.current
        && !runtimeStateByFileIdRef.current.has(options.fileIdOverride)) return;
      if (!options?.targetOutputSessionId && !options?.targetEditorGroupId && isActiveEditorGroupRef.current === false) return;
      handleCancelRef.current(options);
    });
    const unsubSchedule = service.onScheduleRequest((options) => {
      if (options.targetOutputSessionId && options.targetOutputSessionId !== outputSessionIdRef.current) return;
      if (options.targetEditorGroupId && options.targetEditorGroupId !== editorGroupIdRef.current) return;
      if (options.fileIdOverride && options.fileIdOverride !== fileIdRef.current) return;
      if (!options.targetOutputSessionId && !options.targetEditorGroupId && isActiveEditorGroupRef.current === false) return;
      handleSchedule(options);
    });
    const unsubToggle = service.onToggleOutputPanelRequest(() => {
      if (isActiveEditorGroupRef.current === false) return;
      const targetFileIdInner = fileIdRef.current;
      if (!targetFileIdInner) return;
      const current = getQueryViewStateStore().read(targetFileIdInner, outputSessionIdRef.current).outputPanelCollapsed ?? false;
      getQueryViewStateStore().setOutputPanelCollapsed(targetFileIdInner, outputSessionIdRef.current, !current);
    });
    return () => {
      unsubExec();
      unsubCancel();
      unsubSchedule();
      unsubToggle();
    };
  }, []);

  useEffect(() => {
    disposedRef.current = false;
    return () => {
      disposedRef.current = true;
      for (const [fileId, state] of runtimeStateByFileIdRef.current.entries()) {
        if (state.schedule) {
          state.schedule.stop();
          getQueryEngineService().notifyScheduleChanged({
            fileId,
            outputSessionId: outputSessionIdRef.current,
            state: undefined
          });
        }
        const execution = state.activeExecution;
        if (execution) {
          execution.unsubscribe();
          discardFileOutputStream(state, execution.executionId);
          void getQueryEngineService().cancel(execution.executionId).catch(() => {});
        } else if (state.pendingExecutionStart === true) {
          state.cancelPendingExecution = true;
        }
      }
      runtimeStateByFileIdRef.current.clear();
    };
  }, []);

  const handleDividerMouseDown = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    isDraggingRef.current = true;
    const targetFileId = fileIdRef.current;
    const targetOutputSessionId = outputSessionIdRef.current;

    const onMove = (ev: MouseEvent) => {
      if (!isDraggingRef.current || !splitContainerRef.current) return;
      const rect = splitContainerRef.current.getBoundingClientRect();
      const pct = Math.max(20, Math.min(80, ((ev.clientY - rect.top) / rect.height) * 100));
      splitPercentRef.current = pct;
      setSplitPercent(pct);
    };

    const onUp = () => {
      isDraggingRef.current = false;
      if (targetFileId) {
        getQueryViewStateStore().setEditorSplitPercent(targetFileId, targetOutputSessionId, splitPercentRef.current);
      }
      document.removeEventListener("mousemove", onMove);
      document.removeEventListener("mouseup", onUp);
    };

    document.addEventListener("mousemove", onMove);
    document.addEventListener("mouseup", onUp);
  }, []);

  return (
    <div className={`query-editor${outputCollapsed ? " output-collapsed" : ""}`}>
      <div className="query-editor-split" ref={splitContainerRef}>
        <div className="query-editor-text-pane" style={{ flexBasis: outputCollapsed ? "100%" : `${splitPercent}%` }}>
          <QueryEditorHeader
            outputContext={outputContext}
            file={file}
            collapsed={editorHeaderCollapsed}
            onToggleCollapsed={() => {
              const fileId = file?.fileId;
              if (fileId) {
                getQueryViewStateStore().setEditorHeaderCollapsed(fileId, outputSessionIdRef.current, !editorHeaderCollapsed);
              }
            }}
          />
          <TextEditorComponent
            file={file}
            registry={queryTextRegistry}
            editorRegistryHost={editorRegistryHost}
            outlineRegistry={outlineRegistry}
            editorId="core.queryengine"
            editorInstanceId={editorInstanceId}
            isActiveEditorGroup={isActiveEditorGroup}
            openContextMenuOnModifierClick
          />
        </div>

        <div className="query-editor-divider" onMouseDown={handleDividerMouseDown} />

        <div className="query-editor-output-pane">
          <OutputPanel
            context={outputContext}
            selectedPrimaryId={selectedPrimaryId}
            onSelectPrimary={(id) => {
              const fileId = file?.fileId;
              if (fileId) {
                const runtimeState = peekRuntimeState(fileId);
                if (runtimeState) {
                  runtimeState.executionPrimaryOverride = undefined;
                  pruneRuntimeState(fileId);
                }
                setPanelSelectedPrimary(fileId, id);
              }
            }}
            onExportOpen={(path) => void window.appShell.openPath(path)}
            onExportShowInFolder={(path) => void window.appShell.showItemInFolder(path)}
          />
        </div>
      </div>
      <QueryEditorStatusBar
        outputContext={outputContext}
        file={file}
        schedule={scheduleStatus}
        onStopSchedule={() => {
          const targetFileId = fileIdRef.current;
          if (targetFileId) {
            handleCancelRef.current({
              fileIdOverride: targetFileId,
              targetOutputSessionId: outputSessionIdRef.current,
              targetEditorGroupId: editorGroupIdRef.current
            });
          }
        }}
      />
    </div>
  );
}
