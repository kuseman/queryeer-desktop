import type { ReactNode } from "react";
import { LAYOUT_WELCOME_SECTIONS, type LayoutWelcomeContribution, type LayoutWelcomeSection } from "@queryeer/api/extensions/LayoutExtension";
import PluginErrorBoundary from "./PluginErrorBoundary";

const SECTION_TITLES: Record<LayoutWelcomeSection, string> = {
  start: "Start",
  recent: "Recent",
  connect: "Connect",
  plugins: "Plugins",
  learn: "Learn"
};

/** The left column starts and reopens work; the right one sets things up and tells what's new. */
const COLUMNS: readonly (readonly LayoutWelcomeSection[])[] = [
  ["start", "recent"],
  ["connect", "plugins", "learn"]
];

function byOrder(left: LayoutWelcomeContribution, right: LayoutWelcomeContribution): number {
  return (left.order ?? 0) - (right.order ?? 0);
}

/** One entry on the welcome page: a button with an icon (a codicon's name, or an element), a label and an optional hint. */
export function WelcomeLink({ icon, label, hint, title, onClick }: { icon: string | ReactNode; label: ReactNode; hint?: ReactNode; title?: string; onClick: () => void }) {
  return (
    <button type="button" className="welcome-link" title={title} onClick={onClick}>
      {typeof icon === "string" ? <span className={`codicon codicon-${icon}`} aria-hidden="true" /> : <span className="welcome-link-icon" aria-hidden="true">{icon}</span>}
      <span className="welcome-link-label">{label}</span>
      {hint !== undefined && <span className="welcome-link-hint">{hint}</span>}
    </button>
  );
}

/**
 * What shows while no file is open: the contributions with a section, in their sections and columns, then those without
 * one as cards. A section whose entries all render nothing is hidden (CSS, `.welcome-section:not(:has(...))`).
 */
export function WelcomePage({ welcomes }: { welcomes: readonly LayoutWelcomeContribution[] }) {
  const inSection = (section: LayoutWelcomeSection) => welcomes.filter((welcome) => welcome.section === section).sort(byOrder);
  const cards = welcomes.filter((welcome) => !welcome.section || !LAYOUT_WELCOME_SECTIONS.includes(welcome.section)).sort(byOrder);
  return (
    <div className="welcome-page">
      <header className="welcome-header">
        <h1>Queryeer</h1>
        <p>Query databases, files and services side by side.</p>
      </header>
      <div className="welcome-columns">
        {COLUMNS.map((sections, index) => (
          <div key={index} className="welcome-column">
            {sections.map((section) => {
              const entries = inSection(section);
              if (entries.length === 0) {
                return null;
              }
              return (
                <section key={section} className={`welcome-section welcome-section-${section}`} aria-labelledby={`welcome-section-${section}`}>
                  <h2 id={`welcome-section-${section}`}>{SECTION_TITLES[section]}</h2>
                  {entries.map((welcome) => (
                    // Inside the entry: a crashed one shows its error, and keeps its section from being hidden as empty
                    <div key={welcome.id} className="welcome-entry">
                      <PluginErrorBoundary pluginId={welcome.id}>{welcome.render()}</PluginErrorBoundary>
                    </div>
                  ))}
                </section>
              );
            })}
          </div>
        ))}
      </div>
      {cards.map((welcome) => (
        <PluginErrorBoundary key={welcome.id} pluginId={welcome.id}>
          <article className="panel-card panel-card-wide welcome-card">{welcome.render()}</article>
        </PluginErrorBoundary>
      ))}
    </div>
  );
}
