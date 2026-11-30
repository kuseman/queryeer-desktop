import { useEffect, useRef, useState } from "react";
import { getCoreSettingsService } from "../core.settings/service";
import { MarkdownRenderer } from "./AboutDialogHost";
import { closeWhatsNew, getWhatsNewActions, getWhatsNewState, SHOW_WHATS_NEW_SETTING_ID, subscribeWhatsNew } from "./whats-new-service";
import "./whats-new.css";

function useShowAfterUpgrade(): [boolean, (value: boolean) => void] {
  const settings = getCoreSettingsService();
  const read = () => settings?.getValue(SHOW_WHATS_NEW_SETTING_ID) !== false;
  const [value, setValue] = useState(read);
  useEffect(() => settings?.subscribe(() => setValue(read())), [settings]);
  return [
    value,
    (next) => {
      setValue(next);
      void settings?.setValue(SHOW_WHATS_NEW_SETTING_ID, next);
    }
  ];
}

export function WhatsNewDialogHost(): JSX.Element | null {
  const [, setRevision] = useState(0);
  const closeRef = useRef<HTMLButtonElement>(null);
  const [showAfterUpgrade, setShowAfterUpgrade] = useShowAfterUpgrade();

  useEffect(() => subscribeWhatsNew(() => setRevision((value) => value + 1)), []);

  const { open, content, attention } = getWhatsNewState();

  useEffect(() => {
    if (!open) {
      return;
    }
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    closeRef.current?.focus();
    const onKeyDown = (event: KeyboardEvent): void => {
      // A dialog or palette above it handles its own Escape
      if (event.key === "Escape" && !event.defaultPrevented) {
        event.preventDefault();
        closeWhatsNew();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      if (previous?.isConnected) {
        previous.focus();
      }
    };
  }, [open]);

  if (!open || !content) {
    return null;
  }
  const actions = getWhatsNewActions();
  const title = `What's new in Queryeer ${content.currentVersion}`;

  return (
    <div className="about-dialog-overlay" role="dialog" aria-modal="true" aria-label={title}>
      <div className="about-dialog whats-new-dialog">
        <header className="about-dialog-header">
          <h2>{title}</h2>
          <button type="button" className="about-dialog-close" onClick={() => closeWhatsNew()} aria-label="Close">
            ✕
          </button>
        </header>

        <div className="about-dialog-body whats-new-body">
          {content.previousVersion && <p className="whats-new-from">Updated from {content.previousVersion}.</p>}

          {attention && attention.plugins.length > 0 && (
            <section className="whats-new-attention" aria-label="Plugins that need attention">
              <h3>{attention.plugins.length === 1 ? "A plugin needs attention" : `${attention.plugins.length} plugins need attention`}</h3>
              <ul>
                {attention.plugins.map((plugin) => (
                  <li key={plugin.pluginId}>
                    <strong>{plugin.name && plugin.name !== plugin.pluginId ? plugin.name : plugin.pluginId}</strong>: {plugin.reason}
                  </li>
                ))}
              </ul>
              {actions.openObservability && (
                <button type="button" className="whats-new-button" onClick={() => actions.openObservability?.()}>
                  Open Observability
                </button>
              )}
            </section>
          )}

          {content.versions.length === 0 ? (
            <p className="whats-new-empty">This version's release notes have no highlights.</p>
          ) : (
            content.versions.map((entry) => (
              <section key={entry.version} className="whats-new-version" aria-label={`Queryeer ${entry.version}`}>
                {(content.versions.length > 1 || entry.version !== content.currentVersion) && <h3>Queryeer {entry.version}</h3>}
                <MarkdownRenderer content={entry.highlights} />
              </section>
            ))
          )}

          {content.updatedPlugins.length > 0 && (
            <section className="whats-new-plugins" aria-label="Plugins updated">
              <h3>Plugins updated</h3>
              <ul>
                {content.updatedPlugins.map((plugin) => (
                  <li key={plugin.id}>
                    {plugin.name} {plugin.previousVersion ? `${plugin.previousVersion} → ${plugin.version}` : `${plugin.version} (new)`}
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>

        <footer className="whats-new-footer">
          <label className="whats-new-toggle">
            <input type="checkbox" checked={showAfterUpgrade} onChange={(event) => setShowAfterUpgrade(event.target.checked)} />
            Show what's new after upgrades
          </label>
          <div className="whats-new-footer-actions">
            {actions.openChangelog && (
              <button
                type="button"
                className="whats-new-button"
                onClick={() => {
                  closeWhatsNew();
                  actions.openChangelog?.();
                }}
              >
                Full Changelog
              </button>
            )}
            <button ref={closeRef} type="button" className="whats-new-button primary" onClick={() => closeWhatsNew()}>
              Close
            </button>
          </div>
        </footer>
      </div>
    </div>
  );
}
