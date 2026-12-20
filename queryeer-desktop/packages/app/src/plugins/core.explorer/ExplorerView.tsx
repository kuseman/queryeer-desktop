import { disposeOnCleanup } from "../../core/plugin-runtime/disposables";
import { useState, useEffect, useCallback, useRef, useMemo } from "react";
import type { FileEntity } from "@queryeer/api/files/FileEntity";
import { filesAreIdenticalForList } from "../../renderer/shell/file-entity-utils";
import type { FilesRegistry } from "@queryeer/api/files/FilesRegistry";
import type { PluginContext } from "@queryeer/api/plugin/Plugin";
import type { ExplorerFolder, ExplorerTreeNode, ExplorerFolderNode, ExplorerFileNode } from "./types";
import { ExplorerStore } from "./store";
import { getCoreSettingsService } from "../core.settings/service";
import { buildTabTooltip, TabTooltip } from "../core.layout/TabTooltip";
import { composeTabHeaderStyle, orderTabHeaderStyles, TAB_ACCENT_COLOR_VARIABLE } from "../core.layout/tab-header-style";
import type { TabHeaderStyleContribution } from "@queryeer/api/extensions/LayoutExtension";
import type { MimeCapability } from "@queryeer/api/files/FilesRegistry";
import { TRACKED_FOLDERS_SETTING_ID, WORKSPACE_OPEN_FILES_ORDER_SETTING_ID } from "./plugin";
import { orderWorkspaceFiles, type WorkspaceOpenFilesOrder } from "./workspace-ordering";

const WORKSPACE_ROOT_ID = "workspace-root";
const WORKSPACE_SELECTED_PREFIX = "workspace-file:";

export type ExplorerFileItem = {
  name: string;
  isDirectory: boolean;
  isFile: boolean;
  size: number;
  modified: string;
};

export type ExplorerReadDirFn = (uri: string) => Promise<{ success: boolean; items: ExplorerFileItem[] }>;

type ExplorerViewProps = {
  context: PluginContext;
  filesRegistry: FilesRegistry;
  store: ExplorerStore;
  readDir?: ExplorerReadDirFn;
};

type HoveredWorkspaceRow = {
  fileId: string;
  rect: DOMRect;
};

function getFileName(uri: string): string {
  // Strip URI scheme prefix from non-file URIs (e.g. "untitled:Query1.sql" → "Query1.sql")
  if (uri.startsWith("untitled:")) {
    return decodeURIComponent(uri.slice(9));
  }
  const normalized = uri.replace(/\\/g, "/");
  return normalized.split("/").pop() ?? uri;
}

function resolveWorkspaceOrderSetting(): WorkspaceOpenFilesOrder {
  const value = getCoreSettingsService()?.getValue(WORKSPACE_OPEN_FILES_ORDER_SETTING_ID);
  if (value === "alphabetical" || value === "lastUsed") {
    return value;
  }
  return "tabOrder";
}

type FileContextMenu = {
  fileId: string;
  uri: string;
  mimeType: string;
  dirtyVsDisk: boolean;
  dirtyVsBackend: boolean;
  editable: boolean;
  x: number;
  y: number;
};

/**
 * A workspace row's accent: the colour the file's tab gets from the tab header styles (`tabStyles`, in order), e.g. its
 * connection's colour from the query engine, or its MIME type's from Settings → Files.
 */
function fileAccentStyle(
  file: FileEntity,
  isActive: boolean,
  tabStyles: readonly TabHeaderStyleContribution[],
  hasCapability: (mimeType: string, capability: MimeCapability) => boolean
): React.CSSProperties | undefined {
  const color = composeTabHeaderStyle(tabStyles, {
    file,
    isActive,
    hasCapability: (capability) => hasCapability(file.mimeType, capability)
  }).accentColor;
  if (!color) {
    return undefined;
  }
  return {
    [TAB_ACCENT_COLOR_VARIABLE]: color
  } as React.CSSProperties;
}

export function ExplorerView({ context, filesRegistry, store, readDir }: ExplorerViewProps) {
  const [folders, setFolders] = useState<ExplorerFolder[]>(store.getFolders());
  const [openFiles, setOpenFiles] = useState<FileEntity[]>([]);
  const [activeFileId, setActiveFileId] = useState<string | null>(context.fileMediator.getActiveFileId());
  const [workspaceOrder, setWorkspaceOrder] = useState<WorkspaceOpenFilesOrder>(() =>
    resolveWorkspaceOrderSetting()
  );
  const [workspaceMenuOpen, setWorkspaceMenuOpen] = useState(false);
  const [hoveredWorkspaceRow, setHoveredWorkspaceRow] = useState<HoveredWorkspaceRow | null>(null);
  const [fileContextMenu, setFileContextMenu] = useState<FileContextMenu | null>(null);
  const [, setForceUpdate] = useState(0);
  const loadedRef = useRef<Set<string>>(new Set());
  const workspaceMenuRef = useRef<HTMLDivElement | null>(null);
  const mruCounterRef = useRef(0);
  const mruRankByFileIdRef = useRef(new Map<string, number>());
  // The registry's latest files: `openFiles` changes only for what the list shows, the tooltip needs the rest (metadata)
  const latestFilesRef = useRef<readonly FileEntity[]>([]);
  const hoveredFileIdRef = useRef<string | null>(null);
  hoveredFileIdRef.current = hoveredWorkspaceRow?.fileId ?? null;
  const [, setHoveredFileRevision] = useState(0);

  const tooltipContributions = useMemo(() => {
    const all = context.tooltip.listTooltipSections?.() ?? [];
    return [...all].sort((a, b) => a.order - b.order);
  }, [context.tooltip]);

  // Read on each render, like the tooltip sections: the rows re-render with the files they show
  const tabStyles = orderTabHeaderStyles(context.layout?.listTabHeaderStyles?.() ?? []);
  const hasMimeCapability = (mimeType: string, capability: MimeCapability) =>
    filesRegistry.capabilities.hasCapability(mimeType, capability);
  // The rows' list skips metadata changes (filesAreIdenticalForList); a style may read them, as the tooltip does
  const latestFile = (file: FileEntity) => latestFilesRef.current.find((f) => f.fileId === file.fileId) ?? file;

  const orderedWorkspaceFiles = useMemo(
    () => orderWorkspaceFiles(openFiles, workspaceOrder, mruRankByFileIdRef.current),
    [openFiles, workspaceOrder]
  );

  // From the latest files: tooltip sections read metadata (a JDBC session, a schedule), which openFiles may not have
  const hoveredTooltipProps = hoveredWorkspaceRow
    ? buildTabTooltip(
        latestFilesRef.current.find((file) => file.fileId === hoveredWorkspaceRow.fileId),
        tooltipContributions
      )
    : { sections: [] };

  useEffect(() => {
    const unsubscribe = store.subscribe(() => {
      setFolders(store.getFolders());
      setForceUpdate((n) => n + 1);
    });
    return unsubscribe;
  }, [store]);

  useEffect(() => {
    const unsubscribe = filesRegistry.subscribe((files) => {
      const previousFiles = latestFilesRef.current;
      latestFilesRef.current = files;
      setOpenFiles((prev) => {
        if (filesAreIdenticalForList(prev, files)) return prev;
        return files;
      });
      // A hovered row's tooltip follows its file, e.g. a session that starts or dies
      const hoveredId = hoveredFileIdRef.current;
      if (hoveredId !== null) {
        const before = previousFiles.find((file) => file.fileId === hoveredId);
        const after = files.find((file) => file.fileId === hoveredId);
        if (before !== after) {
          setHoveredFileRevision((revision) => revision + 1);
        }
      }
      for (const file of files) {
        store.markFileOpen(file.fileId, true);
      }
      const existing = new Set(files.map((f) => f.fileId));
      for (const key of [...mruRankByFileIdRef.current.keys()]) {
        if (!existing.has(key)) {
          mruRankByFileIdRef.current.delete(key);
        }
      }
    });
    return disposeOnCleanup(unsubscribe);
  }, [filesRegistry, store]);

  useEffect(() => {
    setWorkspaceOrder(resolveWorkspaceOrderSetting());
  }, []);

  useEffect(() => {
    const onMouseDown = (event: MouseEvent) => {
      if (!workspaceMenuOpen) {
        return;
      }
      const target = event.target as Node;
      if (!workspaceMenuRef.current?.contains(target)) {
        setWorkspaceMenuOpen(false);
      }
    };
    document.addEventListener("mousedown", onMouseDown);
    return () => document.removeEventListener("mousedown", onMouseDown);
  }, [workspaceMenuOpen]);

  useEffect(() => {
    const unsubscribe = context.fileMediator.onActiveFileChanged((fileId) => {
      setActiveFileId(fileId);
      if (!fileId) {
        return;
      }
      mruCounterRef.current += 1;
      mruRankByFileIdRef.current.set(fileId, mruCounterRef.current);
      if (workspaceOrder === "lastUsed") {
        setForceUpdate((n) => n + 1);
      }
    });
    return disposeOnCleanup(unsubscribe);
  }, [context.fileMediator, workspaceOrder]);

  const loadChildren = useCallback(
    async (folderId: string, folderUri: string) => {
      if (loadedRef.current.has(folderId)) {
        return;
      }
      if (!readDir) {
        return;
      }
      const result = await readDir(folderUri);
      if (!result.success) {
        return;
      }
      const children: ExplorerTreeNode[] = [];
      const treeNodes = store.getTreeNodes();
      const foldersNow = store.getFolders();
      let rootFolderId = folderId;
      let cursor = treeNodes.get(folderId);
      while (cursor && cursor.type === "folder" && cursor.parentId) {
        rootFolderId = cursor.parentId;
        cursor = treeNodes.get(cursor.parentId);
      }
      const rootFolder = foldersNow.find((folder) => folder.id === rootFolderId);
      let filterRegex: RegExp | null = null;
      if (rootFolder?.filterRegex) {
        try {
          filterRegex = new RegExp(rootFolder.filterRegex, "i");
        } catch {
          filterRegex = null;
        }
      }
      let idx = 0;
      for (const item of result.items) {
        if (!item.isDirectory && !item.isFile) {
          continue;
        }
        const parentUri = folderUri.replace(/\/$/, "");
        const itemUri = `${parentUri}/${item.name}`;
        const nodeId = `${folderId}-${idx}`;
        if (item.isDirectory) {
          children.push({
            type: "folder",
            id: nodeId,
            name: item.name,
            uri: itemUri,
            parentId: folderId,
            isExpanded: false,
            children: [],
            loaded: false
          } as ExplorerFolderNode);
        } else {
          if (filterRegex && !filterRegex.test(item.name)) {
            continue;
          }
          children.push({
            type: "file",
            id: nodeId,
            name: item.name,
            uri: itemUri,
            parentId: folderId,
            isOpen: false
          });
        }
        idx += 1;
      }
      children.sort((a, b) => {
        if (a.type !== b.type) {
          return a.type === "folder" ? -1 : 1;
        }
        return a.name.localeCompare(b.name);
      });
      store.setChildren(folderId, children);
      loadedRef.current.add(folderId);
      store.markFolderLoaded(folderId);
    },
    [store, readDir]
  );

  const handleToggleFolder = useCallback(
    async (folderId: string) => {
      store.toggleFolder(folderId);
      store.setSelectedItemId(folderId);
      const state = store.getState();
      const node = state.treeNodes.get(folderId);
      if (node?.type === "folder" && node.isExpanded && !node.loaded) {
        await loadChildren(folderId, node.uri);
      }
    },
    [store, loadChildren]
  );

  const handleFileClick = useCallback(
    async (uri: string, isDoubleClick: boolean) => {
      const treeNodes = store.getTreeNodes();
      const fileNode = Array.from(treeNodes.values()).find(
        (n) => n.type === "file" && n.uri === uri
      ) as ExplorerFileNode | undefined;

      if (fileNode) {
        store.setSelectedItemId(fileNode.id);
      }

      const existingFile = openFiles.find((f) => f.uri === uri);
      if (existingFile) {
        store.setSelectedItemId(`${WORKSPACE_SELECTED_PREFIX}${existingFile.fileId}`);
        context.fileMediator.setActiveFileId(existingFile.fileId);
        setActiveFileId(existingFile.fileId);
        return;
      }
      if (isDoubleClick) {
        await context.fileMediator.openFile(uri, { openIntent: "edit" });
      } else {
        await context.fileMediator.openFile(uri, { openIntent: "view" });
        store.setPreviewFileId(uri);
      }
    },
    [context.fileMediator, openFiles, store]
  );

  const closeFileContextMenu = useCallback(() => {
    setFileContextMenu(null);
  }, []);

  useEffect(() => {
    if (!fileContextMenu) return;
    const handleClickOutside = () => closeFileContextMenu();
    document.addEventListener("click", handleClickOutside);
    return () => document.removeEventListener("click", handleClickOutside);
  }, [fileContextMenu, closeFileContextMenu]);

  const handleFileContextMenu = useCallback(
    (e: React.MouseEvent, info: { fileId: string; uri: string; mimeType: string; dirtyVsDisk: boolean; dirtyVsBackend: boolean; editable: boolean }) => {
      e.preventDefault();
      e.stopPropagation();
      context.fileMediator.setContextFileId(info.fileId);
      setFileContextMenu({ ...info, x: e.clientX, y: e.clientY });
    },
    [context.fileMediator]
  );

  const setWorkspaceOrderValue = useCallback(async (nextOrder: WorkspaceOpenFilesOrder) => {
    setWorkspaceOrder(nextOrder);
    setWorkspaceMenuOpen(false);
    const service = getCoreSettingsService();
    if (service) {
      await service.setValue(WORKSPACE_OPEN_FILES_ORDER_SETTING_ID, nextOrder);
    }
  }, []);

  return (
    <div className="explorer-view">
      <div className="explorer-tree">
        <div className="explorer-folder explorer-workspace-folder">
          <div
            className={`explorer-folder-header explorer-workspace-header ${store.getSelectedItemId() === WORKSPACE_ROOT_ID ? "is-selected" : ""}`}
            onClick={() => store.setSelectedItemId(WORKSPACE_ROOT_ID)}
          >
            <span className="explorer-chevron expanded">▶</span>
            <span className="explorer-folder-icon">🧩</span>
            <span className="explorer-folder-name">Workspace</span>
            <div className="explorer-workspace-menu" ref={workspaceMenuRef}>
              <button
                className="explorer-workspace-menu-button"
                type="button"
                aria-label="Workspace file order options"
                onClick={(event) => {
                  event.stopPropagation();
                  setWorkspaceMenuOpen((open) => !open);
                }}
              >
                ...
              </button>
              {workspaceMenuOpen && (
                <div className="explorer-workspace-menu-list" role="menu">
                  <button
                    type="button"
                    className={`explorer-workspace-menu-item ${workspaceOrder === "tabOrder" ? "is-selected" : ""}`}
                    onClick={() => {
                      void setWorkspaceOrderValue("tabOrder");
                    }}
                  >
                    Current tab order
                  </button>
                  <button
                    type="button"
                    className={`explorer-workspace-menu-item ${workspaceOrder === "alphabetical" ? "is-selected" : ""}`}
                    onClick={() => {
                      void setWorkspaceOrderValue("alphabetical");
                    }}
                  >
                    Alphabetical
                  </button>
                  <button
                    type="button"
                    className={`explorer-workspace-menu-item ${workspaceOrder === "lastUsed" ? "is-selected" : ""}`}
                    onClick={() => {
                      void setWorkspaceOrderValue("lastUsed");
                    }}
                  >
                    Most recently used
                  </button>
                </div>
              )}
            </div>
          </div>
          <div className="explorer-folder-content">
            {orderedWorkspaceFiles.map((file) => {
              const isActive = file.fileId === activeFileId;
              const selectedItemId = store.getSelectedItemId();
              const isSelected = selectedItemId === `${WORKSPACE_SELECTED_PREFIX}${file.fileId}`;
              const isDirty = file.dirtyVsDisk || file.dirtyVsBackend;
              const editable = filesRegistry.capabilities.hasCapability(file.mimeType, "editable");
              return (
                <div
                  key={file.fileId}
                  className={`explorer-file explorer-workspace-file ${isActive ? "active" : ""} ${isSelected ? "is-selected" : ""} ${isDirty ? "dirty" : ""}`}
                  style={fileAccentStyle(latestFile(file), isActive, tabStyles, hasMimeCapability)}
                  onClick={() => {
                    store.setSelectedItemId(`${WORKSPACE_SELECTED_PREFIX}${file.fileId}`);
                    context.fileMediator.setActiveFileId(file.fileId);
                    setActiveFileId(file.fileId);
                  }}
                  onMouseEnter={(event) => {
                    setHoveredWorkspaceRow({
                      fileId: file.fileId,
                      rect: event.currentTarget.getBoundingClientRect()
                    });
                  }}
                  onMouseLeave={() => setHoveredWorkspaceRow(null)}
                  onContextMenu={(e) => handleFileContextMenu(e, {
                    fileId: file.fileId,
                    uri: file.uri,
                    mimeType: file.mimeType,
                    dirtyVsDisk: file.dirtyVsDisk,
                    dirtyVsBackend: file.dirtyVsBackend,
                    editable
                  })}
                >
                  <span className="explorer-file-icon">📄</span>
                  <span className="explorer-file-name">{getFileName(file.uri)}</span>
                </div>
              );
            })}
          </div>
        </div>
        {folders.map((folder) => (
          <FolderTreeItem
            key={folder.id}
            folder={folder}
            store={store}
            openFiles={openFiles}
            activeFileId={activeFileId}
            selectedItemId={store.getSelectedItemId()}
            onToggle={handleToggleFolder}
            onFileClick={handleFileClick}
            onLoadChildren={loadChildren}
            filesRegistry={filesRegistry}
            onFileContextMenu={handleFileContextMenu}
            onRemoveFolder={(folderId) => {
              void (async () => {
                const folder = store.getFolders().find((item) => item.id === folderId);
                const displayName = folder?.label || folder?.name || "this folder";
                const result = await context.dialog.showMessage({
                  title: "Remove Folder",
                  message: `Are you sure you want to remove "${displayName}" from Explorer?`,
                  severity: "warning",
                  options: [
                    { label: "Remove", value: "remove" },
                    { label: "Cancel", value: "cancel" }
                  ]
                });
                if (result.action !== "remove") {
                  return;
                }
                store.removeFolder(folderId);
                if (store.getSelectedItemId() === folderId) {
                  store.setSelectedItemId(null);
                }
                const settings = getCoreSettingsService();
                if (settings) {
                  await settings.setValue(
                    TRACKED_FOLDERS_SETTING_ID,
                    store.getFolders().map((item) => ({
                      uri: item.uri,
                      name: item.name,
                      filterRegex: item.filterRegex
                    }))
                  );
                }
              })();
            }}
            canRemove
          />
        ))}
      </div>
      {hoveredWorkspaceRow && hoveredTooltipProps.sections.length > 0 && (
        <div
          className="shell-tab-tooltip explorer-workspace-tooltip"
          style={{
            left: hoveredWorkspaceRow.rect.left - 8,
            top: hoveredWorkspaceRow.rect.bottom + 4
          }}
        >
          <TabTooltip {...hoveredTooltipProps} />
        </div>
      )}
      {fileContextMenu && (
        <div
          className="shell-context-menu explorer-file-context-menu"
          style={{ left: fileContextMenu.x, top: fileContextMenu.y }}
          onClick={(e) => e.stopPropagation()}
        >
          {fileContextMenu.fileId && fileContextMenu.editable && (fileContextMenu.dirtyVsDisk || fileContextMenu.dirtyVsBackend) && (
            <div
              className="shell-context-menu__item"
              onClick={() => {
                void context.fileMediator.saveFile(fileContextMenu.fileId);
                closeFileContextMenu();
              }}
            >
              <span className="shell-context-menu-label">Save</span>
            </div>
          )}
          {fileContextMenu.fileId && (
            <div
              className="shell-context-menu__item"
              onClick={() => {
                void context.fileMediator.closeFile(fileContextMenu.fileId, { discardDirty: true });
                closeFileContextMenu();
              }}
            >
              <span className="shell-context-menu-label">Close</span>
            </div>
          )}
          {fileContextMenu.uri.startsWith("file://") && (
            <>
              <div
                className="shell-context-menu__item"
                onClick={() => {
                  const path = fileContextMenu.uri.startsWith("file:///")
                    ? fileContextMenu.uri.slice(8)
                    : fileContextMenu.uri.slice(7);
                  void navigator.clipboard.writeText(decodeURIComponent(path));
                  closeFileContextMenu();
                }}
              >
                <span className="shell-context-menu-label">Copy Path</span>
              </div>
              <div
                className="shell-context-menu__item"
                onClick={() => {
                  void window.appShell.showItemInFolder(fileContextMenu.uri);
                  closeFileContextMenu();
                }}
              >
                <span className="shell-context-menu-label">Open in System Explorer</span>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}

type FolderTreeItemProps = {
  folder: ExplorerFolder;
  store: ExplorerStore;
  openFiles: FileEntity[];
  activeFileId: string | null;
  selectedItemId: string | null;
  onToggle: (folderId: string) => void;
  onFileClick: (uri: string, isDoubleClick: boolean) => void;
  onLoadChildren: (folderId: string, folderUri: string) => Promise<void>;
  onRemoveFolder: (folderId: string) => void;
  canRemove?: boolean;
  filesRegistry: FilesRegistry;
  onFileContextMenu?: (e: React.MouseEvent, file: { fileId: string; uri: string; mimeType: string; dirtyVsDisk: boolean; dirtyVsBackend: boolean; editable: boolean }) => void;
};

function FolderTreeItem({
  folder,
  store,
  openFiles,
  activeFileId,
  selectedItemId,
  onToggle,
  onFileClick,
  onLoadChildren,
  onRemoveFolder,
  canRemove = false,
  filesRegistry,
  onFileContextMenu
}: FolderTreeItemProps) {
  const treeNodes = store.getTreeNodes();
  const folderNode = treeNodes.get(folder.id);
  const isExpanded = folderNode?.type === "folder" && folderNode.isExpanded;
  const isLoaded = folderNode?.type === "folder" && folderNode.loaded;

  useEffect(() => {
    if (isExpanded && !isLoaded) {
      void onLoadChildren(folder.id, folder.uri);
    }
  }, [isExpanded, isLoaded, folder.id, folder.uri, onLoadChildren]);

  const childNodes =
    folderNode?.type === "folder"
      ? folderNode.children.map((id) => treeNodes.get(id)).filter(Boolean)
      : [];

  return (
    <div className="explorer-folder">
      <div
        className={`explorer-folder-header ${selectedItemId === folder.id ? "is-selected" : ""}`}
        onClick={() => {
          void onToggle(folder.id);
        }}
      >
        <span className={`explorer-chevron ${isExpanded ? "expanded" : ""}`}>▶</span>
        <span className="explorer-folder-icon">📁</span>
        <span className="explorer-folder-name">{folder.label || folder.name}</span>
        {canRemove && (
          <button
            type="button"
            className="explorer-remove"
            aria-label={`Remove ${folder.name}`}
            onClick={(event) => {
              event.stopPropagation();
              onRemoveFolder(folder.id);
            }}
          >
            ×
          </button>
        )}
      </div>
      {isExpanded && (
        <div className="explorer-folder-content">
          {childNodes.map((node) => {
            if (!node) return null;
            if (node.type === "folder") {
              return (
                <FolderTreeItem
                  key={node.id}
                  folder={{ id: node.id, uri: node.uri, name: node.name, label: undefined, filterRegex: folder.filterRegex }}
                  store={store}
                  openFiles={openFiles}
                  activeFileId={activeFileId}
                  selectedItemId={null}
                  onToggle={onToggle}
                  onFileClick={onFileClick}
                  onLoadChildren={onLoadChildren}
                  onRemoveFolder={onRemoveFolder}
                  filesRegistry={filesRegistry}
                  onFileContextMenu={onFileContextMenu}
                  canRemove={false}
                />
              );
            }
            const fileNode = node;
            const fileNodeId = fileNode.id;
            const openFile = openFiles.find((f) => f.uri === fileNode.uri);
            const isActive = openFile?.fileId === activeFileId;
            const isSelected = fileNodeId === selectedItemId;
            const isDirty = openFile?.dirtyVsDisk || openFile?.dirtyVsBackend;
            return (
              <div
                key={fileNode.id}
                className={`explorer-file ${isActive ? "active" : ""} ${isSelected ? "is-selected" : ""} ${isDirty ? "dirty" : ""}`}
                onClick={() => {
                  void onFileClick(fileNode.uri, false);
                }}
                onDoubleClick={() => {
                  void onFileClick(fileNode.uri, true);
                }}
                onContextMenu={onFileContextMenu ? (e) => {
                  const fileId = openFile?.fileId ?? "";
                  const mimeType = openFile?.mimeType ?? "";
                  const editable = mimeType ? filesRegistry.capabilities.hasCapability(mimeType, "editable") : false;
                  onFileContextMenu(e, {
                    fileId,
                    uri: fileNode.uri,
                    mimeType,
                    dirtyVsDisk: openFile?.dirtyVsDisk ?? false,
                    dirtyVsBackend: openFile?.dirtyVsBackend ?? false,
                    editable
                  });
                } : undefined}
              >
                <span className="explorer-file-icon">📄</span>
                <span className="explorer-file-name">{fileNode.name}</span>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
