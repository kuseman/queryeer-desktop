import type { FileMediator } from "@queryeer/api/files/FileMediator";
import type { FileEntity } from "@queryeer/api/files/FileEntity";
import type { FilesRegistry } from "@queryeer/api/files/FilesRegistry";
import { pathToFileUri } from "@queryeer/api/files/Resolvers";
import { getQueryEngineMimeOwner } from "./QueryEngineMimeRegistry";
import { pushDisposable } from "./disposables";

export type FileBackendSync = {
  openFile?: (file: FileEntity, initialText?: string) => void | Promise<void>;
  closeFile?: (file: FileEntity) => void | Promise<void>;
  changeFile?: (file: FileEntity, text: string) => void | Promise<void>;
};

export type FileMediatorOptions = {
  filesRegistry: FilesRegistry;
  backendSync?: FileBackendSync;
  writeFile?: (uri: string, text: string) => Promise<{ success: boolean }>;
  readFile?: (uri: string) => Promise<{ success: boolean; content: string }>;
  resolveFileContent?: (fileId: string, uri: string) => string | undefined;
  /** Seeds editor content for a newly created file (applied when its model is created). */
  seedFileContent?: (fileId: string, content: string) => void;
  onFileChanged?: (file: FileEntity, text: string) => void;
  changeDebounceMs?: number;
  now?: () => number;
  showSaveDialog?: (options: {
    title?: string;
    defaultPath?: string;
    filters?: { name: string; extensions: string[] }[];
  }) => Promise<{ canceled: boolean; filePath?: string }>;
  muteFileWatcherPath?: (uri: string, durationMs: number) => Promise<void>;
};

export function createFileMediator(options: FileMediatorOptions): FileMediator {
  const {
    filesRegistry,
    backendSync,
    writeFile,
    readFile,
    resolveFileContent,
    seedFileContent,
    onFileChanged,
    showSaveDialog
  } = options;

  let activeFileId: string | null = null;
  let contextFileId: string | null = null;
  let untitledCounter = 0;
  const activeFileListeners: Array<(fileId: string | null) => void> = [];

  function nextUntitledCounter(): number {
    untitledCounter += 1;
    return untitledCounter;
  }

  function normalizeExtension(extension: string | undefined): string {
    if (!extension) {
      return "txt";
    }
    const trimmed = extension.trim().toLowerCase();
    if (!trimmed) {
      return "txt";
    }
    return trimmed.startsWith(".") ? trimmed.slice(1) : trimmed;
  }

  function extensionFromMimeType(mimeType: string | undefined): string {
    if (!mimeType) {
      return "txt";
    }
    const preferredExtension = filesRegistry.capabilities.getPreferredExtension?.(mimeType);
    if (preferredExtension) {
      return preferredExtension;
    }
    const mapping: Record<string, string> = {
      "application/plbsql": "plbsql",
      "application/sql": "sql",
      "application/json": "json",
      "application/xml": "xml",
      "application/yaml": "yaml",
      "text/markdown": "md",
      "text/plain": "txt",
      "text/html": "html",
      "text/css": "css",
      "text/javascript": "js",
      "text/typescript": "ts"
    };
    return mapping[mimeType] ?? "txt";
  }

  function notifyActiveFileChanged(fileId: string | null): void {
    for (const listener of activeFileListeners) {
      listener(fileId);
    }
  }

  function normalizeUntitledUri(uri: string): string {
    if (!uri.startsWith("untitled:")) {
      return uri;
    }
    const name = uri.slice(9);
    const encoded = name.replace(/[^\w\-._~!$&'()*+,;=:@%]/g, encodeURIComponent);
    return `untitled:${encoded}`;
  }

  function normalizeUri(uri: string): string {
    if (uri.startsWith("file:")) {
      return new URL(uri).href;
    }
    return normalizeUntitledUri(uri);
  }

  return {
    async openFile(rawUri, hint) {
      const uri = normalizeUri(rawUri);
      const existing = filesRegistry
        .listFiles()
        .find((file) => file.uri === uri);
      if (existing) {
        if (activeFileId !== existing.fileId) {
          activeFileId = existing.fileId;
          notifyActiveFileChanged(existing.fileId);
        }
        // Hydrate may have restored backup content into the editor model.
        // When the user explicitly opens a file, reload from disk so they
        // see the current file content, not a stale backup.
        if (existing.backupUri && readFile && onFileChanged) {
          try {
            const result = await readFile(existing.uri);
            if (result.success) {
              onFileChanged(existing, result.content);
            }
          } catch {
            // best effort - disk read may fail if file was deleted
          }
        }
        return existing;
      }

      const mimeType =
        hint?.mimeType ??
        filesRegistry.classifyUri(uri, {
          declared: hint?.mimeType,
          extension: hint?.extension
        });

      let editorId = hint?.editorId;
      const probe: FileEntity = {
        fileId: "probe",
        version: 0,
        uri,
        mimeType,
        dirtyVsBackend: false,
        dirtyVsDisk: false,
        diskState: "inSync",
        openedAt: ""
      };
      const resolvedEditorId = filesRegistry.resolveEditor(probe, {
        uri,
        mimeType,
        openIntent: hint?.openIntent
      });
      if (resolvedEditorId) {
        editorId = resolvedEditorId;
      }

      const file = filesRegistry.openFile({
        uri,
        mimeType,
        editorId,
        engineBinding: hint?.engineBinding,
        persistentViewState: hint?.persistentViewState
      });

      if (file.engineBinding) {
        Promise.resolve(backendSync?.openFile?.(file)).catch(() => {});
      }

      activeFileId = file.fileId;
      notifyActiveFileChanged(file.fileId);

      return file;
    },

    async closeFile(fileId, opts) {
      const file = filesRegistry.getFile(fileId);
      if (!file) {
        return;
      }
      if ((file.dirtyVsDisk || file.dirtyVsBackend) && !opts?.discardDirty) {
        throw new Error(
          `Cannot close file '${fileId}' with unsaved changes; pass discardDirty to override.`
        );
      }
      try {
        await backendSync?.closeFile?.(file);
      } catch {
        // best effort - backend may not be running
      }
      filesRegistry.closeFile(fileId);
      if (activeFileId === fileId) {
        activeFileId = null;
      }
    },

    async createUntitledFile(createOptions) {
      const cloneFromFile = createOptions?.cloneFromFileId
        ? filesRegistry.getFile(createOptions.cloneFromFileId)
        : undefined;
      const extension = normalizeExtension(
        createOptions?.extension ?? extensionFromMimeType(createOptions?.mimeType ?? cloneFromFile?.mimeType)
      );
      const fileName = createOptions?.title
        ? `${createOptions.title}.${extension}`
        : `Untitled${nextUntitledCounter()}.${extension}`;
      const uri = `untitled:${encodeURIComponent(fileName)}`;
      const mimeType =
        createOptions?.mimeType ??
        cloneFromFile?.mimeType ??
        filesRegistry.classifyUri(uri, { extension });

      const file = await this.openFile(uri, {
        mimeType,
        extension,
        engineBinding: cloneFromFile?.engineBinding
          ? { ...cloneFromFile.engineBinding }
          : undefined,
        persistentViewState: cloneFromFile?.persistentViewState
          ? { ...cloneFromFile.persistentViewState }
          : undefined
      });

      // Clone durable metadata (e.g. defaultCatalogAlias), but not transient execution state.
      if (cloneFromFile?.metadata) {
        const metadata = { ...cloneFromFile.metadata };
        delete metadata["core.queryengine.tabStateByGroup"];
        delete metadata["core.queryengine.hasRunningQuery"];
        delete metadata["core.queryengine.scheduleByGroup"];
        filesRegistry.updateFile(file.fileId, { metadata });
      }

      if (createOptions?.initialContent !== undefined) {
        if (!seedFileContent) {
          throw new Error("createUntitledFile: initialContent is not supported by this host");
        }
        seedFileContent(file.fileId, createOptions.initialContent);
        // Dirty now, also for an editor that takes the content without marking it (e.g. the graph editor)
        filesRegistry.markDirty(file.fileId);
      }

      return file;
    },

    getUntitledCounter() {
      return untitledCounter;
    },

    setUntitledCounter(counter) {
      if (!Number.isFinite(counter)) {
        untitledCounter = 0;
        return;
      }
      untitledCounter = Math.max(0, Math.floor(counter));
    },

    async saveFile(fileId, opts) {
      const file = filesRegistry.getFile(fileId);
      if (!file) {
        return;
      }

      const isFileUri = file.uri.startsWith("file:");
      const isUntitled = file.uri.startsWith("untitled:");

      if (!isFileUri && !isUntitled) {
        return;
      }

      let targetUri = file.uri;

      if (isUntitled || opts?.saveAs === true) {
        if (!showSaveDialog) {
          return;
        }
        const ext = extensionFromMimeType(file.mimeType);
        const dialogResult = await showSaveDialog({
          title: "Save File",
          defaultPath: defaultSavePathFromUri(file.uri),
          filters: [{ name: "File", extensions: [ext] }]
        });
        if (dialogResult.canceled || !dialogResult.filePath) {
          return;
        }
        targetUri = pathToFileUri(dialogResult.filePath);
      }

      const latestText = resolveFileContent?.(fileId, file.uri);
      if (latestText === undefined) {
        return;
      }
      const savedVersion = filesRegistry.getFile(fileId)?.version;

      if (writeFile) {
        const result = await writeFile(targetUri, latestText);
        if (!result.success) {
          throw new Error(`Failed to save file '${targetUri}'`);
        }
      }

      const currentFile = filesRegistry.getFile(fileId);
      filesRegistry.updateFile(fileId, {
        uri: targetUri,
        dirtyVsDisk: currentFile?.version !== savedVersion,
        diskState: "inSync"
      });
    },

    setActiveFileId(fileId) {
      if (activeFileId !== fileId) {
        activeFileId = fileId;
        notifyActiveFileChanged(fileId);
      }
    },

    getActiveFileId() {
      return activeFileId;
    },

    onActiveFileChanged(listener) {
      return pushDisposable(activeFileListeners, listener);
    },

    setContextFileId(fileId) {
      contextFileId = fileId;
    },

    getContextFileId() {
      return contextFileId;
    },

    async bindEngine(fileId, engineId, connectionId) {
      const existing = filesRegistry.getFile(fileId);
      if (!existing) {
        return undefined;
      }
      const mimeOwner = getQueryEngineMimeOwner(existing.mimeType);
      if (mimeOwner && mimeOwner !== engineId) {
        console.warn(
          `[FileMediator] Engine '${engineId}' cannot bind file '${fileId}' because MIME type '${existing.mimeType}' is owned by engine '${mimeOwner}'.`
        );
        return undefined;
      }
      if (existing.engineBinding?.engineId === engineId
        && existing.engineBinding.connectionId === connectionId) {
        return existing;
      }
      const next = filesRegistry.updateFile(fileId, {
        engineBinding: { engineId, connectionId }
      });
      if (!next) {
        return undefined;
      }
      const wasBound = Boolean(existing.engineBinding);
      const currentText = resolveFileContent?.(fileId, next.uri);
      try {
        if (!wasBound) {
          await backendSync?.openFile?.(next, currentText);
        } else if (currentText !== undefined) {
          await backendSync?.changeFile?.(next, currentText);
        }
      } catch {
        // best effort - backend may not be running
      }
      return next;
    },

    async reloadFile(fileId) {
      const file = filesRegistry.getFile(fileId);
      if (!file) {
        return undefined;
      }
      const versionBeforeRead = file.version;

      if (readFile) {
        try {
          const result = await readFile(file.uri);
          if (result.success) {
            const currentFile = filesRegistry.getFile(fileId);
            if (!currentFile) {
              return undefined;
            }
            if (currentFile.version !== versionBeforeRead) {
              return filesRegistry.updateFile(fileId, {
                diskState: "modifiedOnDisk"
              });
            }
            onFileChanged?.(file, result.content);
          }
        } catch {
          // Failed to read file, continue with reset
        }
      }

      return filesRegistry.updateFile(fileId, {
        diskState: "inSync",
        dirtyVsDisk: false
      });
    },

    async acceptExternalChange(fileId) {
      const file = filesRegistry.getFile(fileId);
      if (!file) {
        return undefined;
      }
      return filesRegistry.updateFile(fileId, {
        diskState: "inSync",
        dirtyVsDisk: false
      });
    },

    async discardExternalChange(fileId) {
      const file = filesRegistry.getFile(fileId);
      if (!file) {
        return undefined;
      }
      return filesRegistry.updateFile(fileId, {
        diskState: "inSync",
        dirtyVsDisk: true
      });
    }
  };
}

function defaultSavePathFromUri(uri: string): string | undefined {
  if (uri.startsWith("untitled:")) {
    return decodeURIComponent(uri.replace(/^untitled:/, "")) || undefined;
  }
  if (uri.startsWith("file://")) {
    let path = decodeURIComponent(uri.replace(/^file:\/\//, ""));
    if (/^\/[a-zA-Z]:/.test(path)) {
      path = path.slice(1);
    }
    return path || undefined;
  }
  return undefined;
}
