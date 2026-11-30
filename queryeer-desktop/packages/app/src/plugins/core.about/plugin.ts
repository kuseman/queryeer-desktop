import { createElement } from "react";
import type { Plugin } from "@queryeer/api/plugin/Plugin.js";
import { DOCUMENTATION_URL, LearnWelcome } from "./LearnWelcome";
import { getCoreSettingsService, openCoreSettings, runCoreSettingsOncePerVersion, type AppVersionChange } from "../core.settings/service";
import { openAboutDialog, requestAboutTab, setAppMetadata, setDesktopChangelog, setBackendChangelogs, takeRequestedAboutTab } from "./about-service.js";
import { highlightsBetween, isUpgrade, latestHighlights, parseHighlights, updatedPlugins } from "./whats-new";
import { getWhatsNewState, openWhatsNew, setWhatsNewActions, settleWhatsNewDecision, SHOW_WHATS_NEW_SETTING_ID, type WhatsNewContent } from "./whats-new-service";

export const WHATS_NEW_COMMAND_ID = "core.about.whatsNew";
/** The per-version task that shows What's New after an upgrade. */
export const WHATS_NEW_TASK_ID = "core.about.whatsNew";

async function readHighlights() {
  const changelog = await window.appShell.getDesktopChangelog().catch(() => null);
  return changelog ? parseHighlights(changelog) : [];
}

/** What's New after an upgrade: the highlights of every version since the previous one, and the plugins it updated. */
export async function upgradeContent(change: { previousVersion: string; currentVersion: string }): Promise<WhatsNewContent> {
  const [highlights, outcomes, inventory] = await Promise.all([
    readHighlights(),
    window.appShell.getBundledPluginOutcomes().catch(() => []),
    window.appShell.getPluginInventory().catch(() => null)
  ]);
  const names = new Map((inventory?.plugins ?? []).map((plugin) => [plugin.id, plugin.name]));
  return {
    currentVersion: change.currentVersion,
    previousVersion: change.previousVersion,
    versions: highlightsBetween(highlights, change.previousVersion, change.currentVersion),
    updatedPlugins: updatedPlugins(outcomes, (id) => names.get(id))
  };
}

/**
 * Shows What's New once per version, after an upgrade: not on a fresh install, a downgrade, or with the setting off, and
 * not when there is nothing to tell. Returns whether it showed.
 */
export async function showWhatsNewAfterUpgrade(change: AppVersionChange, enabled: () => boolean): Promise<boolean> {
  if (!isUpgrade(change.previousVersion, change.currentVersion) || !enabled()) {
    return false;
  }
  const content = await upgradeContent({ previousVersion: change.previousVersion, currentVersion: change.currentVersion });
  if (content.versions.length === 0 && content.updatedPlugins.length === 0) {
    return false;
  }
  openWhatsNew(content);
  return true;
}

export const coreAboutPlugin: Plugin = {
  manifest: {
    id: "core.about",
    name: "Core About",
    version: "0.1.0",
    kind: "core",
    dependencies: ["core.settings"],
    description: "About dialog with version info and changelogs, and What's New after upgrades"
  },
  activate: (context) => {
    const openAbout = async () => {
      const meta = await window.appShell.getAboutMetadata();
      setAppMetadata(meta);

      const desktopChangelog = await window.appShell.getDesktopChangelog();
      setDesktopChangelog(desktopChangelog);

      const status = await window.appShell.getBackendStatus();
      if (status.state === "healthy") {
        try {
          const result = await window.appShell.fetchBackendPluginChangelogs();
          setBackendChangelogs(result.plugins);
        } catch {
          // backend changelogs unavailable; dialog still opens
        }
      }

      openAboutDialog();
    };

    context.commands.registerCommand({
      id: "core.commands.about",
      title: "About Queryeer",
      category: "Help",
      handler: openAbout
    });

    context.menu.registerMenuItem({
      id: "core.menu.help.about.item",
      label: "About Queryeer",
      order: 10,
      parentId: "core.menu.help",
      commandId: "core.commands.about"
    });

    context.settings.registerSettings({
      moduleId: "core.about",
      title: "About",
      order: 42,
      settings: [
        {
          id: SHOW_WHATS_NEW_SETTING_ID,
          moduleId: "core.about",
          title: "Show What's New After Upgrades",
          description: "After Queryeer is upgraded, show the new version's highlights once. Help → What's New shows them any time.",
          sectionPath: ["Notifications", "Updates"],
          tags: ["whats new", "release notes", "upgrade", "changelog"],
          type: "boolean",
          defaultValue: true
        }
      ]
    });
    const settings = getCoreSettingsService();
    settings?.refreshSchemaFromRegistry();
    void settings?.syncRegistryModules();

    setWhatsNewActions({
      openChangelog: () => {
        requestAboutTab("changelogs");
        openAbout().catch((error: unknown) => {
          takeRequestedAboutTab();
          console.warn("[about] Can't open the changelog", error);
        });
      },
      openObservability: () => {
        context.commands.executeCommand("core.observability.openPluginProblems").catch(() => undefined);
      }
    });

    context.commands.registerCommand({
      id: WHATS_NEW_COMMAND_ID,
      title: "What's New",
      category: "Help",
      handler: async () => {
        // The dialog after an upgrade says more; it stays as it is
        if (getWhatsNewState().open) {
          return;
        }
        const meta = await window.appShell.getAboutMetadata();
        openWhatsNew({ currentVersion: meta.appVersion, versions: latestHighlights(await readHighlights(), meta.appVersion), updatedPlugins: [] });
      }
    });

    context.menu.registerMenuItem({
      id: "core.menu.help.whatsNew.item",
      label: "What's New",
      order: 5,
      parentId: "core.menu.help",
      commandId: WHATS_NEW_COMMAND_ID
    });

    const appVersion = async () => (await window.appShell.getAboutMetadata()).appVersion;
    context.layout.registerWelcome({
      id: "core.about.welcome.learn",
      section: "learn",
      order: 10,
      render: () =>
        createElement(LearnWelcome, {
          appVersion,
          whatsNew: () => void context.commands.executeCommand(WHATS_NEW_COMMAND_ID),
          shortcuts: () => openCoreSettings("core.commands.keybindings"),
          documentation: () => void window.appShell.openExternal(DOCUMENTATION_URL),
          about: () => void context.commands.executeCommand("core.commands.about")
        })
    });

    runCoreSettingsOncePerVersion(
      WHATS_NEW_TASK_ID,
      async (change) => {
        try {
          const shown = await showWhatsNewAfterUpgrade(change, () => getCoreSettingsService()?.getValue(SHOW_WHATS_NEW_SETTING_ID) !== false);
          settleWhatsNewDecision(shown);
        } catch (error) {
          settleWhatsNewDecision(false);
          throw error;
        }
      },
      { onNotRun: () => settleWhatsNewDecision(false) }
    );
  }
};
