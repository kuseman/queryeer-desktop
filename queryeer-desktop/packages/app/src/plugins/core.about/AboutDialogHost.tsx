import { useEffect, useState, useMemo, useRef } from "react";
import DOMPurify from "dompurify";
import { marked } from "marked";
import type { ManagedPluginInventory, PluginCategory } from "@queryeer/api/plugin/PluginInventory";
import type { PluginChangelogEntry } from "@queryeer/api/extensions/AboutExtension.js";
import { categoryLabel, groupByCategory, groupLabel, primaryGroup } from "../core.plugins/plugin-categories";
import {
  getAboutDialogState,
  closeAboutDialog,
  subscribeAboutDialog,
  getChangelogEntries,
  hasRequestedAboutTab,
  takeRequestedAboutTab
} from "./about-service.js";
import { Button } from "../../renderer/components/Controls";
import "./about-dialog.css";

type TabId = "about" | "changelogs";

const QUERYEER_CHANGELOG = "queryeer";

/** A plugin as the About dialog lists it: an installed one or a developer folder. */
type AboutPlugin = {
  id: string;
  name: string;
  version: string;
  categories: PluginCategory[];
  /** Where it came from and anything unusual, e.g. "Bundled" or "Installed, disabled". */
  state: string;
  active: boolean;
};

/** The developer folders and installed plugins, with what a bug report needs to know about each. */
export function aboutPlugins(inventory: ManagedPluginInventory | null): AboutPlugin[] {
  const development = (inventory?.developmentPlugins ?? []).map((plugin) => ({
    id: plugin.id,
    name: plugin.name,
    version: plugin.version,
    categories: plugin.categories ?? [],
    state: plugin.error ? "Development, not loaded" : "Development",
    active: !plugin.error
  }));
  const replaced = new Set(development.filter((plugin) => plugin.active).map((plugin) => plugin.id));
  const installed = (inventory?.plugins ?? []).map((plugin) => {
    const notes = [
      replaced.has(plugin.id) ? "replaced by a developer folder" : undefined,
      plugin.enabled ? undefined : "disabled",
      plugin.status === "missing" ? "files missing" : plugin.status === "invalid" ? "invalid" : undefined,
      plugin.uninstallPending ? "uninstalled on restart" : undefined
    ].filter((note): note is string => note !== undefined);
    return {
      id: plugin.id,
      name: plugin.name,
      version: plugin.version,
      categories: plugin.categories ?? [],
      state: [plugin.origin === "bundled" ? "Bundled" : "Installed", ...notes].join(", "),
      active: notes.length === 0
    };
  });
  return [...development, ...installed].sort((a, b) => a.name.localeCompare(b.name));
}

export function AboutDialogHost(): JSX.Element | null {
  const [, setVersion] = useState(0);
  const [activeTab, setActiveTab] = useState<TabId>("about");
  const [inventory, setInventory] = useState<{ plugins: AboutPlugin[]; error?: string } | null>(null);

  useEffect(() => {
    return subscribeAboutDialog(() => {
      setVersion((v) => v + 1);
    });
  }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== "Escape") {
        return;
      }
      event.preventDefault();
      closeAboutDialog();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
    };
  }, []);

  const state = getAboutDialogState();
  const changelogEntries = getChangelogEntries();
  const hasChangelogs = state.desktopChangelog !== null || changelogEntries.length > 0;

  // The installed plugins, read again each time the dialog opens
  useEffect(() => {
    if (!state.isOpen) {
      return;
    }
    let current = true;
    // Not the previous opening's list while this one is read
    setInventory(null);
    const read = window.appShell?.getPluginInventory?.();
    if (!read) {
      setInventory({ plugins: [] });
      return;
    }
    read
      .then((result) => {
        if (current) {
          setInventory({ plugins: aboutPlugins(result) });
        }
      })
      .catch((error: unknown) => {
        if (current) {
          setInventory({ plugins: [], error: error instanceof Error ? error.message : String(error) });
        }
      });
    return () => {
      current = false;
    };
  }, [state.isOpen]);

  const plugins = inventory?.plugins ?? [];

  // A tab asked for, e.g. Changelogs from What's New, when About opens or while it is open
  const tabRequested = state.isOpen && hasRequestedAboutTab();
  useEffect(() => {
    if (!tabRequested) {
      return;
    }
    const tab = takeRequestedAboutTab();
    if (tab) {
      setActiveTab(tab);
    }
  });

  useEffect(() => {
    if (activeTab === "changelogs" && !hasChangelogs) {
      setActiveTab("about");
    }
  }, [activeTab, hasChangelogs]);

  if (!state.isOpen) {
    return null;
  }

  return (
    <div className="about-dialog-overlay" role="dialog" aria-modal="true" aria-label="About Queryeer">
      <div className="about-dialog obs-tones">
        <header className="about-dialog-header">
          <h2>About Queryeer</h2>
          <Button variant="ghost" icon="✕" className="about-dialog-close" onClick={() => closeAboutDialog()} aria-label="Close" />
        </header>

        <div className="about-dialog-tabs" role="tablist">
          <TabButton id="about" label="About" active={activeTab} onSelect={setActiveTab} />
          {hasChangelogs && <TabButton id="changelogs" label="Changelogs" active={activeTab} onSelect={setActiveTab} />}
        </div>

        <div className={`about-dialog-body${activeTab === "changelogs" ? " about-dialog-body-split" : ""}`}>
          {activeTab === "about" && <AboutTab state={state} plugins={inventory} />}
          {activeTab === "changelogs" && <ChangelogsTab desktopChangelog={state.desktopChangelog} entries={changelogEntries} plugins={plugins} />}
        </div>
      </div>
    </div>
  );
}

function TabButton(props: { id: TabId; label: string; active: TabId; onSelect: (id: TabId) => void }): JSX.Element {
  const selected = props.active === props.id;
  return (
    <button
      type="button"
      role="tab"
      aria-selected={selected}
      className={`about-dialog-tab${selected ? " active" : ""}`}
      onClick={() => props.onSelect(props.id)}
    >
      {props.label}
    </button>
  );
}

function AboutTab(props: { state: ReturnType<typeof getAboutDialogState>; plugins: { plugins: AboutPlugin[]; error?: string } | null }): JSX.Element {
  const { state } = props;
  const plugins = props.plugins?.plugins ?? [];
  const [copyResult, setCopyResult] = useState<"copied" | "failed" | null>(null);

  useEffect(() => {
    if (copyResult === null) {
      return;
    }
    const timer = window.setTimeout(() => setCopyResult(null), 2000);
    return () => window.clearTimeout(timer);
  }, [copyResult]);

  const copyDetails = (): void => {
    const lines = [
      `Queryeer ${state.appVersion}`,
      `Electron ${state.electronVersion}, Chromium ${state.chromiumVersion}, Node.js ${state.nodeVersion}`,
      `Platform ${state.platform} (${state.arch})`,
      "",
      "Plugins:",
      ...(plugins.length === 0 ? ["  none"] : plugins.map((plugin) => `  ${plugin.id} ${plugin.version} (${plugin.state.toLowerCase()})`))
    ];
    const write = navigator.clipboard?.writeText(lines.join("\n"));
    if (!write) {
      setCopyResult("failed");
      return;
    }
    void write.then(() => setCopyResult("copied")).catch(() => setCopyResult("failed"));
  };

  return (
    <div className="about-tab-content">
      <div className="about-brand">
        <h3>Queryeer</h3>
        <p className="about-version">v{state.appVersion}</p>
        <p className="about-copyright">Copyright (c) 2026 Marcus Henriksson</p>
      </div>

      <div className="about-info-grid">
        <InfoRow label="Electron" value={state.electronVersion} />
        <InfoRow label="Chromium" value={state.chromiumVersion} />
        <InfoRow label="Node.js" value={state.nodeVersion} />
        <InfoRow label="Platform" value={`${state.platform} (${state.arch})`} />
      </div>

      <section className="about-plugins">
        <div className="about-plugins-head">
          <h4>Plugins</h4>
          <Button size="small" onClick={copyDetails} disabled={props.plugins === null}>
            {copyResult === "copied" ? "Copied" : copyResult === "failed" ? "Couldn't copy" : "Copy details"}
          </Button>
        </div>
        {props.plugins === null ? (
          <p className="about-muted">Reading the plugins...</p>
        ) : props.plugins.error ? (
          <p className="about-muted">The plugins can't be read: {props.plugins.error}</p>
        ) : plugins.length === 0 ? (
          <p className="about-muted">No plugins are installed.</p>
        ) : (
          <table className="about-plugins-table">
            <tbody>
              {plugins.map((plugin) => (
                <tr key={`${plugin.state}:${plugin.id}`} className={plugin.active ? undefined : "about-plugin-disabled"}>
                  <td>{plugin.name}</td>
                  <td className="about-plugin-version">{plugin.version}</td>
                  <td className="about-muted">{categoryLabel(primaryGroup(plugin.categories))}</td>
                  <td className="about-muted">{plugin.state}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </div>
  );
}

function InfoRow(props: { label: string; value: string }): JSX.Element {
  return (
    <div className="about-info-row">
      <span className="about-info-label">{props.label}</span>
      <span className="about-info-value">{props.value}</span>
    </div>
  );
}

/** Queryeer's changelog first, then each plugin's, grouped by category, with the selected one beside the list. */
function ChangelogsTab(props: { desktopChangelog: string | null; entries: PluginChangelogEntry[]; plugins: AboutPlugin[] }): JSX.Element {
  const { desktopChangelog, entries, plugins } = props;
  const groups = useMemo(() => {
    // A developer folder comes first in the list, so its categories win over an installed plugin it replaces
    const categoriesOf = new Map<string, PluginCategory[]>();
    for (const plugin of plugins) {
      if (!categoriesOf.has(plugin.id) || plugin.state.startsWith("Development")) {
        categoriesOf.set(plugin.id, plugin.categories);
      }
    }
    return groupByCategory(entries.map((entry) => ({ entry, name: entry.pluginName, categories: categoriesOf.get(entry.pluginId) ?? [] })));
  }, [entries, plugins]);
  const [selectedId, setSelectedId] = useState<string | undefined>(undefined);
  // One selection, whatever changed since it was made: the one picked if it is still there, else Queryeer's, else the first
  const selectedEntry = entries.find((entry) => entry.pluginId === selectedId);
  const showQueryeer = desktopChangelog !== null && (selectedId === QUERYEER_CHANGELOG || !selectedEntry);
  const shownEntry = showQueryeer ? undefined : selectedEntry ?? groups[0]?.[1][0]?.entry;

  return (
    <>
      <nav className="about-changelog-list" aria-label="Changelogs">
        {desktopChangelog !== null && (
          <ChangelogLink label="Queryeer" selected={showQueryeer} onSelect={() => setSelectedId(QUERYEER_CHANGELOG)} />
        )}
        {groups.map(([group, members]) => (
          <section key={group}>
            <h4>{groupLabel(group)}</h4>
            {members.map(({ entry }) => (
              <ChangelogLink
                key={entry.pluginId}
                label={entry.pluginName}
                version={entry.version}
                selected={entry === shownEntry}
                onSelect={() => setSelectedId(entry.pluginId)}
              />
            ))}
          </section>
        ))}
      </nav>
      <div className="about-changelog-content">
        {showQueryeer ? (
          <>
            <h3>Queryeer</h3>
            <MarkdownRenderer content={desktopChangelog} />
          </>
        ) : (
          shownEntry && <PluginChangelog entry={shownEntry} />
        )}
      </div>
    </>
  );
}

function ChangelogLink(props: { label: string; version?: string; selected: boolean; onSelect: () => void }): JSX.Element {
  return (
    <button type="button" className={`about-changelog-link${props.selected ? " selected" : ""}`} aria-current={props.selected} onClick={props.onSelect}>
      <span>{props.label}</span>
      {props.version && <span className="about-muted">{props.version}</span>}
    </button>
  );
}

function PluginChangelog(props: { entry: PluginChangelogEntry }): JSX.Element {
  return (
    <>
      <h3>
        {props.entry.pluginName} <span className="about-changelog-version">v{props.entry.version}</span>
      </h3>
      <MarkdownRenderer content={props.entry.changelog} />
    </>
  );
}

/** Markdown from a changelog, sanitized; links open in the browser. */
export function MarkdownRenderer(props: { content: string }): JSX.Element {
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!containerRef.current) {
      return;
    }
    const html = marked.parse(props.content, { async: false }) as string;
    containerRef.current.innerHTML = DOMPurify.sanitize(html);
  }, [props.content]);

  const handleClick = (event: React.MouseEvent<HTMLDivElement>): void => {
    const target = event.target as HTMLElement;
    const anchor = target.closest("a");
    if (!anchor) {
      return;
    }
    const href = anchor.getAttribute("href");
    if (!href) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    void window.appShell.openExternal(href);
  };

  return <div ref={containerRef} className="about-markdown-content" onClick={handleClick} />;
}
