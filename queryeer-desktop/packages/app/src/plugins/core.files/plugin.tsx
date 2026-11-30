import type { Plugin } from "@queryeer/api/plugin/Plugin";
import type { MimeCapability } from "@queryeer/api/files/FilesRegistry";
import type { FileEntity } from "@queryeer/api/files/FileEntity";
import { fileUriToPath } from "@queryeer/api/files/Resolvers";
import { getCoreSettingsService, onCoreSettingsServiceInitialized } from "../core.settings/service";
import { DocumentIcon } from "./DocumentIcon";
import { NewFileLinks, RecentFileLinks } from "./WelcomeEntries";
import { MimeTypesSettingsEditor } from "./MimeTypesSettingsEditor";
import { getCommandContext } from "../core.commands/command-context-accessor";

const MIME_TYPES_SETTING_ID = "core.files.mimeTypes";
const NEW_FILE_OPEN_LAST_SETTING_ID = "core.files.openNewFilesLast";

type MimeTypeConfigItem = {
  mimeType: string;
  enableForNew: boolean;
  color?: string;
};

const ALL_MIME_CAPABILITIES: MimeCapability[] = [
  "backupable",
  "creatable",
  "editable",
  "viewable",
  "queryexecutable"
];

const MIME_EXTENSION_OVERRIDES: Record<string, string> = {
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

type NewFileMimeTypeOption = {
  mimeType: string;
  extension: string;
  label: string;
  icon: (props: { className?: string }) => JSX.Element;
  /** Offered by New unless the user turned it off; see {@link isOfferedForNewByDefault} */
  defaultForNew: boolean;
};

function toFileUri(filePath: string): string {
  const normalized = filePath.replace(/\\/g, "/");
  if (/^[A-Za-z]:\//.test(normalized)) {
    return `file:///${encodeURI(normalized)}`;
  }
  if (normalized.startsWith("//")) {
    return `file:${encodeURI(normalized)}`;
  }
  if (normalized.startsWith("/")) {
    return `file://${encodeURI(normalized)}`;
  }
  return `file:///${encodeURI(normalized)}`;
}

function renderUnsupportedEditorView(
  file: FileEntity,
  category: string,
  capabilities: MimeCapability[]
): JSX.Element {
  const capabilitySummary = capabilities.join(" ") || "none";
  return (
    <section className="unsupported-editor">
      <header className="unsupported-editor-header">
        <h2>Unsupported File Type</h2>
        <p>
          No editor contribution currently handles this resource. The file is open in a tab so
          you can inspect metadata while we wire dedicated editors.
        </p>
      </header>

      <dl className="unsupported-editor-grid">
        <div>
          <dt>URI</dt>
          <dd title={file.uri}>{file.uri}</dd>
        </div>
        <div>
          <dt>MIME</dt>
          <dd>{file.mimeType}</dd>
        </div>
        <div>
          <dt>Category</dt>
          <dd>
            <span className="unsupported-editor-chip">{category}</span>
          </dd>
        </div>
        <div>
          <dt>Capabilities</dt>
          <dd>
            <span className="unsupported-editor-chip">{capabilitySummary}</span>
          </dd>
        </div>
      </dl>

      <p className="unsupported-editor-help">
        Next step: register an editor contribution with matching `supportedMimeTypes`,
        `supportedContentCategories`, or `requiredCapabilities`.
      </p>
    </section>
  );
}

function fileExtensionForMimeType(
  context: Parameters<Plugin["activate"]>[0],
  mimeType: string
): string {
  const preferred = context.files.capabilities.getPreferredExtension?.(mimeType);
  if (preferred) {
    return preferred;
  }
  return MIME_EXTENSION_OVERRIDES[mimeType] ?? "txt";
}

function toMimeLabel(mimeType: string): string {
  const [major, minor] = mimeType.split("/");
  if (!major || !minor) {
    return mimeType;
  }
  if (major === "application") {
    return minor.toUpperCase();
  }
  return `${major} ${minor}`;
}

/**
 * New offers the files a query engine runs and the types a plugin asks New to offer
 * (`registerPreferredNewFileMimeType`, flows for example). Other creatable types, such as JSON or Markdown, are
 * offered only once the user turns them on in Settings → Files → Mimetype.
 */
function isOfferedForNewByDefault(context: Parameters<Plugin["activate"]>[0], mimeType: string): boolean {
  return (
    context.files.capabilities.hasCapability(mimeType, "queryexecutable") ||
    (context.files.capabilities.listPreferredNewFileMimeTypes?.() ?? []).includes(mimeType)
  );
}

/** The preferred types first, in their order, then the rest as registered */
function preferredFirst(context: Parameters<Plugin["activate"]>[0], mimeTypes: string[]): string[] {
  const preferred = (context.files.capabilities.listPreferredNewFileMimeTypes?.() ?? []).filter((mimeType) =>
    mimeTypes.includes(mimeType)
  );
  const preferredSet = new Set(preferred);
  return [...preferred, ...mimeTypes.filter((mimeType) => !preferredSet.has(mimeType))];
}

function listNewFileMimeTypeOptions(context: Parameters<Plugin["activate"]>[0]): NewFileMimeTypeOption[] {
  const mimeTypes = preferredFirst(context, context.files.capabilities.listMimeTypesByCapability("creatable"));
  return mimeTypes.map((mimeType) => ({
    mimeType,
    extension: fileExtensionForMimeType(context, mimeType),
    label: context.files.capabilities.getLabel?.(mimeType) ?? toMimeLabel(mimeType),
    icon: context.files.mimeIcons.getMimeIcon(mimeType) ?? DocumentIcon,
    defaultForNew: isOfferedForNewByDefault(context, mimeType)
  }));
}

function listConfiguredNewFileMimeTypeOptions(
  context: Parameters<Plugin["activate"]>[0]
): NewFileMimeTypeOption[] {
  const options = listNewFileMimeTypeOptions(context);
  const optionByMimeType = new Map(options.map((option) => [option.mimeType, option]));
  const settings = getCoreSettingsService();
  const configured = settings?.getValue(MIME_TYPES_SETTING_ID);
  if (!Array.isArray(configured) || configured.length === 0) {
    return options.filter((option) => option.defaultForNew);
  }
  const sorted: NewFileMimeTypeOption[] = [];
  for (const entry of configured) {
    if (!entry || typeof entry !== "object") {
      continue;
    }
    const item = entry as Record<string, unknown>;
    const mimeType = String(item.mimeType ?? "");
    const option = optionByMimeType.get(mimeType);
    if (!option) {
      continue;
    }
    optionByMimeType.delete(mimeType);
    if (item.enableForNew) {
      sorted.push(option);
    }
  }
  // A type the user never configured (one a plugin added later, for example) follows the default
  return [...sorted, ...[...optionByMimeType.values()].filter((option) => option.defaultForNew)];
}

/** Every type for the settings editor: the ones New offers by default first, then other creatable ones, then the rest */
function listAllMimeTypeOptions(
  context: Parameters<Plugin["activate"]>[0]
): Array<{
  mimeType: string;
  extension: string;
  label: string;
  icon: (props: { className?: string }) => JSX.Element;
  canCreate: boolean;
  defaultForNew: boolean;
}> {
  const options = preferredFirst(context, context.files.capabilities.listAllMimeTypes()).map((mimeType) => {
    const canCreate = context.files.capabilities.hasCapability(mimeType, "creatable");
    return {
      mimeType,
      extension: fileExtensionForMimeType(context, mimeType),
      label: context.files.capabilities.getLabel?.(mimeType) ?? toMimeLabel(mimeType),
      icon: context.files.mimeIcons.getMimeIcon(mimeType) ?? DocumentIcon,
      canCreate,
      defaultForNew: canCreate && isOfferedForNewByDefault(context, mimeType)
    };
  });
  const rank = (option: { canCreate: boolean; defaultForNew: boolean }) =>
    option.defaultForNew ? 0 : option.canCreate ? 1 : 2;
  // Array.prototype.sort is stable, so each group keeps the preferred-first order
  return options.sort((a, b) => rank(a) - rank(b));
}

async function createNewFileFromMimeType(
  context: Parameters<Plugin["activate"]>[0],
  mimeType: string
): Promise<void> {
  const extension = fileExtensionForMimeType(context, mimeType);
  await context.fileMediator.createUntitledFile({
    mimeType,
    extension,
    cloneFromFileId: null
  });
}

async function maybeFormatBeforeSave(
  fileId: string,
  editors: { getActiveEditor(): { fileId: string | null; format?: { format(): Promise<void> } } | null }
): Promise<void> {
  const settingsService = getCoreSettingsService();
  const formatOnSave = settingsService?.getValue("core.editor.texteditor.formatOnSave") === true;
  if (!formatOnSave) {
    return;
  }

  const activeEditor = editors.getActiveEditor();
  if (!activeEditor || activeEditor.fileId !== fileId) {
    return;
  }

  if (!activeEditor.format) {
    return;
  }
  await activeEditor.format.format();
}

function resolveCommandActiveFileId(context: Parameters<Plugin["activate"]>[0], includeContextFile: boolean): string | null {
  const contextFileId = includeContextFile ? context.fileMediator.getContextFileId() : null;
  if (contextFileId) {
    return contextFileId;
  }

  const commandContext = getCommandContext();
  const commandFileId = commandContext.activeFileId;
  if (typeof commandFileId === "string" && commandFileId.length > 0) {
    return commandFileId;
  }

  return context.fileMediator.getActiveFileId();
}

export const coreFilesPlugin: Plugin = {
  manifest: {
    id: "core.files",
    name: "Core Files",
    version: "0.1.0",
    kind: "core",
    providesCapabilities: ["files.registry"],
    description: "Owns the frontend file registry and file entity lifecycle"
  },
  activate: (context) => {
    // Nothing configured: New follows isOfferedForNewByDefault, which also covers the types query engines and
    // plugins register after this plugin activates. A list taken now would miss them.
    const defaultMimeTypes: MimeTypeConfigItem[] = [];

    context.files.mimeIcons.registerMimeIcon({
      moduleId: "core.files",
      mimeType: "application/octet-stream",
      icon: DocumentIcon
    });

    context.settings.registerAdvancedRenderer({
      id: "core.files.mimeTypes.renderer",
      render: ({ value, setValue, readonly }) => {
        const allMimeTypeOptions = listAllMimeTypeOptions(context);
        return (
          <MimeTypesSettingsEditor
            value={value}
            setValue={setValue}
            readonly={readonly}
            options={allMimeTypeOptions.map((option) => ({
              mimeType: option.mimeType,
              label: option.label,
              icon: option.icon,
              canCreate: option.canCreate,
              defaultForNew: option.defaultForNew
            }))}
          />
        );
      }
    });

    context.layout.registerTabHeaderStyle({
      id: "core.files.tabHeaderStyle.mimeColor",
      order: 50,
      render: ({ file }) => {
        const settings = getCoreSettingsService();
        const configured = settings?.getValue(MIME_TYPES_SETTING_ID);
        if (!Array.isArray(configured)) {
          return null;
        }
        const item = configured.find(
          (entry: unknown) =>
            entry &&
            typeof entry === "object" &&
            (entry as Record<string, unknown>).mimeType === file.mimeType
        ) as MimeTypeConfigItem | undefined;
        if (!item?.color) {
          return null;
        }
        return {
          className: "tab-accent",
          style: { "--tab-accent-color": item.color } as React.CSSProperties
        };
      }
    });

    context.settings.registerSettings({
      moduleId: "core.files",
      title: "Files",
      order: 20,
      settings: [
        {
          id: NEW_FILE_OPEN_LAST_SETTING_ID,
          moduleId: "core.files",
          title: "Open new files last",
          description: "If true, new tabs open at the end. Otherwise they open after the active tab.",
          sectionPath: ["Files", "General"],
          tags: ["files", "new", "tabs", "order"],
          type: "boolean",
          defaultValue: true
        },
        {
          id: "core.files.recentFilesMaxCount",
          moduleId: "core.files",
          title: "Recent Files",
          description: "Maximum number of recently opened files to remember.",
          sectionPath: ["Files", "General"],
          tags: ["recent", "files", "history"],
          type: "number",
          defaultValue: 100,
          constraints: { min: 10, max: 500 }
        },
        {
          id: MIME_TYPES_SETTING_ID,
          moduleId: "core.files",
          title: "MIME Types",
          description:
            "Controls visibility in New dropdowns, order, and tab background colors for MIME types.",
          sectionPath: ["Files", "Mimetype"],
          tags: ["files", "mime", "order", "color"],
          type: "json",
          defaultValue: defaultMimeTypes,
          advanced: {
            rendererId: "core.files.mimeTypes.renderer"
          }
        }
      ]
    });

    const settingsService = getCoreSettingsService();
    if (settingsService) {
      settingsService.refreshSchemaFromRegistry();
      void settingsService.syncRegistryModules();
    }

    // Until 0.25 New offered every creatable type, and the settings editor saved that whole list on any change, a tab
    // color too. Such a list would keep JSON, Markdown and the like in New, so once they are turned off for New; the
    // user turns one on again in Settings. Types not registered now (a disabled plugin's) are left as they are.
    context.settings.runOnce("newOffersQueryFiles-0.25", async () => {
      const saved = (await context.settings.readModuleValues("core.files"))[MIME_TYPES_SETTING_ID];
      if (!Array.isArray(saved)) {
        return;
      }
      const registered = new Set(context.files.capabilities.listAllMimeTypes());
      let changed = false;
      const next = saved.map((entry: unknown) => {
        if (!entry || typeof entry !== "object") {
          return entry;
        }
        const item = entry as MimeTypeConfigItem;
        if (item.enableForNew !== true || !registered.has(item.mimeType) || isOfferedForNewByDefault(context, item.mimeType)) {
          return entry;
        }
        changed = true;
        return { ...item, enableForNew: false };
      });
      if (!changed) {
        return;
      }
      const result = await context.settings.setValue(MIME_TYPES_SETTING_ID, next);
      if (!result.ok) {
        // Runs again on the next start
        throw new Error(result.message);
      }
    });

    let lastMenuOptionsKey = listConfiguredNewFileMimeTypeOptions(context)
      .map((option) => option.mimeType)
      .join("|");

    const maybeRebuildMenu = () => {
      const nextKey = listConfiguredNewFileMimeTypeOptions(context)
        .map((option) => option.mimeType)
        .join("|");
      if (nextKey === lastMenuOptionsKey) {
        return;
      }
      lastMenuOptionsKey = nextKey;
      void context.menu.rebuildMenu();
    };

    onCoreSettingsServiceInitialized((service) => {
      service.subscribe(() => {
        maybeRebuildMenu();
      });
    });

    context.layout.registerEditor({
      id: "core.files.unsupported",
      title: "Unsupported File",
      order: 9_999,
      supportedMimeTypes: ["*/*"],
      openIntents: ["view", "edit"],
      priority: -1_000,
      render: ({ activeFile } = {}) => {
        if (!activeFile) {
          return (
            <section className="unsupported-editor">
              <header className="unsupported-editor-header">
                <h2>Unsupported File Type</h2>
                <p>No active file selected.</p>
              </header>
            </section>
          );
        }
        const capabilities = ALL_MIME_CAPABILITIES.filter((capability) =>
          context.files.capabilities.hasCapability(activeFile.mimeType, capability)
        );
        const category =
          context.files.capabilities.getContentCategory(activeFile.mimeType) ?? "unknown";
        return renderUnsupportedEditorView(activeFile, category, capabilities);
      }
    });

    context.commands.registerCommand({
      id: "core.files.new",
      title: "New File",
      handler: async () => {
        const activeId = resolveCommandActiveFileId(context, false);
        const active = activeId ? context.files.getFile(activeId) : undefined;
        // A new file like the active one whenever its type can be created; the New list decides only the menu and the fallback
        const cloneActive =
          active?.mimeType !== undefined && context.files.capabilities.hasCapability(active.mimeType, "creatable");
        const selectedMimeType = cloneActive
          ? active!.mimeType
          : (listConfiguredNewFileMimeTypeOptions(context)[0]?.mimeType ?? "text/plain");
        const extension = fileExtensionForMimeType(context, selectedMimeType);
        await context.fileMediator.createUntitledFile({
          extension,
          mimeType: selectedMimeType,
          cloneFromFileId: cloneActive ? active!.fileId : null
        });
      }
    });

    const registeredNewFileCommandMimeTypes = new Set<string>();
    const ensureNewFileCommand = (option: NewFileMimeTypeOption) => {
      if (registeredNewFileCommandMimeTypes.has(option.mimeType)) {
        return;
      }
      registeredNewFileCommandMimeTypes.add(option.mimeType);
      const commandId = `core.files.new.fromMime.${option.mimeType}`;
      context.commands.registerCommand({
        id: commandId,
        title: `New ${option.label}`,
        handler: async () => {
          await createNewFileFromMimeType(context, option.mimeType);
        }
      });
    };
    for (const option of listNewFileMimeTypeOptions(context)) {
      ensureNewFileCommand(option);
    }

    context.commands.registerCommand({
      id: "core.files.new.fromToolbar",
      title: "New File (From Toolbar)",
      handler: async () => {
        const option = listConfiguredNewFileMimeTypeOptions(context)[0];
        if (!option) {
          return;
        }
        await createNewFileFromMimeType(context, option.mimeType);
      }
    });

    context.commands.registerCommand({
      id: "core.files.open",
      title: "Open File",
      handler: async () => {
        const result = await context.dialog.showOpenDialog({
          title: "Open File",
          multiSelections: true
        });
        if (result.canceled || result.filePaths.length === 0) {
          return;
        }
        for (const filePath of result.filePaths) {
          const uri = toFileUri(filePath);
          await context.fileMediator.openFile(uri);
          try {
            const settings = getCoreSettingsService();
            const maxCount = settings?.getValue("core.files.recentFilesMaxCount") as
              | number
              | undefined;
            await window.appShell.addRecentFile(uri, maxCount);
          } catch {
            // best effort - recent files may fail
          }
        }
      }
    });

    // The welcome page: New and Open, and the recent files (opened by File → Open Recent's commands)
    context.layout.registerWelcome({
      id: "core.files.welcome.new",
      section: "start",
      order: 10,
      render: () => (
        <NewFileLinks
          options={listConfiguredNewFileMimeTypeOptions(context)}
          onNew={(mimeType) => void createNewFileFromMimeType(context, mimeType)}
          onOpen={() => void context.commands.executeCommand("core.files.open")}
        />
      )
    });
    const loadRecentFiles = () => window.appShell.getRecentFiles();
    // Set below, with File → Open Recent's commands
    let openRecentFileFromWelcome: (uri: string) => Promise<void> = async () => undefined;
    context.layout.registerWelcome({
      id: "core.files.welcome.recent",
      section: "recent",
      order: 10,
      render: () => (
        <RecentFileLinks load={loadRecentFiles} open={(uri) => openRecentFileFromWelcome(uri)} />
      )
    });

    context.layout.registerToolbarAction({
      id: "core.files.toolbar.open",
      order: 20,
      commandId: "core.files.open",
      icon: "file-open"
    });

    context.layout.registerToolbarAction({
      id: "core.files.toolbar.new.menu",
      order: 30,
      type: "menu",
      title: "New",
      icon: "file-new",
      getItems: () => {
        return listConfiguredNewFileMimeTypeOptions(context).map((option) => ({
          value: option.mimeType,
          label: option.label,
          icon: option.icon
        }));
      },
      onSelect: (mimeType) => {
        void createNewFileFromMimeType(context, mimeType);
      },
      disabled: () => listConfiguredNewFileMimeTypeOptions(context).length === 0,
      isVisible: () => listConfiguredNewFileMimeTypeOptions(context).length > 0
    });

    context.layout.registerTabContextMenu({
      id: "core.files.save.tabContextMenu",
      order: 5,
      actions: [
        {
          id: "core.files.save",
          label: "Save",
          order: 10,
          enabledWhen: "editable && (dirtyVsDisk || dirtyVsBackend)"
        }
      ]
    });

    context.commands.registerCommand({
      id: "core.files.save",
      title: "Save File",
      handler: async () => {
        const fileId = resolveCommandActiveFileId(context, true);
        if (fileId) {
          await maybeFormatBeforeSave(fileId, context.editors);
          await context.fileMediator.saveFile(fileId);
        }
      }
    });

    context.commands.registerCommand({
      id: "core.files.saveAs",
      title: "Save As",
      handler: async () => {
        const fileId = resolveCommandActiveFileId(context, true);
        if (fileId) {
          await maybeFormatBeforeSave(fileId, context.editors);
          await context.fileMediator.saveFile(fileId, { saveAs: true });
        }
      }
    });

    context.layout.registerToolbarAction({
      id: "core.files.toolbar.save",
      order: 40,
      commandId: "core.files.save",
      icon: "file-save",
      when: "hasActiveFile"
    });

    context.keybindings.registerKeybinding({
      id: "core.files.keybinding.new",
      commandId: "core.files.new",
      key: "CmdOrCtrl+N",
      when: "global",
      scope: "global",
      order: 110
    });
    context.keybindings.registerKeybinding({
      id: "core.files.keybinding.open",
      commandId: "core.files.open",
      key: "CmdOrCtrl+O",
      when: "global",
      scope: "global",
      order: 120
    });
    context.keybindings.registerKeybinding({
      id: "core.files.keybinding.save",
      commandId: "core.files.save",
      key: "CmdOrCtrl+S",
      when: "editorFocus",
      scope: "editor",
      order: 130
    });
    context.keybindings.registerKeybinding({
      id: "core.files.keybinding.saveAs",
      commandId: "core.files.saveAs",
      key: "CmdOrCtrl+Shift+S",
      when: "editorFocus",
      scope: "editor",
      order: 140
    });

    context.menu.registerMenuItem({
      id: "core.files.menu.new",
      label: "New",
      type: "submenu",
      order: 11,
      parentId: "core.menu.file",
      commandId: "core.files.new",
      icon: "file-new",
      dynamicItems: async () => {
        const options = listConfiguredNewFileMimeTypeOptions(context);
        for (const option of options) {
          ensureNewFileCommand(option);
        }
        if (options.length === 0) {
          return [
            {
              id: "core.files.menu.new.mime.empty",
              label: "No MIME types configured",
              order: 0,
              parentId: "core.files.menu.new",
              type: "normal" as const
            }
          ];
        }
        return options.map((option, index) => ({
          id: `core.files.menu.new.mime.${option.mimeType}`,
          label: option.label,
          order: index,
          parentId: "core.files.menu.new",
          commandId: `core.files.new.fromMime.${option.mimeType}`,
          mimeType: option.mimeType
        }));
      }
    });

    context.menu.registerMenuItem({
      id: "core.files.menu.open",
      label: "Open",
      order: 12,
      parentId: "core.menu.file",
      commandId: "core.files.open",
      icon: "file-open"
    });

    context.menu.registerMenuItem({
      id: "core.files.menu.openRecent",
      label: "Open Recent",
      order: 13,
      parentId: "core.menu.file",
      dynamicItems: async () => {
        const entries = await window.appShell.getRecentFiles();
        const recentFiles = entries.slice(0, 10);

        const items = recentFiles.map((entry, index) => {
          const fileName = entry.uri.split("/").pop() ?? entry.uri;

          return {
            id: `core.files.menu.openRecent.${index}`,
            label: fileName,
            order: index,
            parentId: "core.files.menu.openRecent" as string,
            commandId: `core.files.openRecent.${index}` as string,
            type: "normal" as const
          };
        });

        return items;
      }
    });

    /** Opens a recent file, or offers to remove it from the list when it is gone. */
    const openRecentFile = async (uri: string): Promise<void> => {
      const stat = await window.appShell.getStat({ uri });
      if (!stat.success || !stat.stat?.isFile) {
        const result = await context.dialog.showMessage({
          title: "File Not Found",
          message: `The file "${uri.split("/").pop()}" could not be found.`,
          severity: "warning",
          detail: "It may have been moved or deleted. Remove it from recent files?",
          options: [
            { label: "Remove", value: "remove" },
            { label: "Cancel", value: "cancel" }
          ]
        });
        if (result.action === "remove") {
          await window.appShell.removeRecentFile(uri);
        }
        return;
      }

      await context.fileMediator.openFile(uri);
      try {
        const settings = getCoreSettingsService();
        const maxCount = settings?.getValue("core.files.recentFilesMaxCount") as
          | number
          | undefined;
        await window.appShell.addRecentFile(uri, maxCount);
      } catch {
        // best effort
      }
    };
    openRecentFileFromWelcome = openRecentFile;

    for (let i = 0; i < 10; i++) {
      const index = i;
      context.commands.registerCommand({
        id: `core.files.openRecent.${index}`,
        title: `Open Recent ${index}`,
        handler: async () => {
          const entries = await window.appShell.getRecentFiles();
          const entry = entries[index];
          if (entry) {
            await openRecentFile(entry.uri);
          }
        }
      });
    }

    context.menu.registerMenuItem({
      id: "core.files.menu.save",
      label: "Save",
      order: 14,
      parentId: "core.menu.file",
      commandId: "core.files.save",
      icon: "file-save"
    });

    context.menu.registerMenuItem({
      id: "core.files.menu.saveAs",
      label: "Save As",
      order: 15,
      parentId: "core.menu.file",
      commandId: "core.files.saveAs"
    });

    context.tooltip.registerTooltipSection({
      id: "core.files.tooltip.fileStatus",
      order: 5,
      render: ({ file }) => {
        if (file.diskState === "deletedOnDisk") {
          return {
            label: "Status",
            value: "Deleted on disk",
            severity: "error"
          };
        }
        if (file.diskState === "modifiedOnDisk") {
          return {
            label: "Status",
            value: file.dirtyVsDisk ? "Modified on disk (unsaved changes)" : "Modified on disk",
            severity: "warning"
          };
        }
        return null;
      }
    });

    context.tooltip.registerTooltipSection({
      id: "core.files.tooltip.path",
      order: 10,
      render: ({ file }) => ({
        label: "Path",
        value: fileUriToPath(file.uri)
      })
    });
  }
};
