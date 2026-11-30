import type { PluginUpgradeReport } from "@queryeer/api/plugin/PluginInventory";
import type { UpdatedPlugin, VersionHighlights } from "./whats-new";

export type WhatsNewContent = {
  currentVersion: string;
  /** Set after an upgrade: the version before it. */
  previousVersion?: string;
  /** Newest first. */
  versions: VersionHighlights[];
  /** The bundled plugins the upgrade installed or updated. */
  updatedPlugins: UpdatedPlugin[];
};

export type WhatsNewState = {
  open: boolean;
  content?: WhatsNewContent;
  /** The plugins the upgrade broke (the upgrade report), shown here instead of in their own notification. */
  attention?: PluginUpgradeReport;
};

/** The setting that turns What's New after upgrades off; Help → What's New works either way. */
export const SHOW_WHATS_NEW_SETTING_ID = "core.about.whatsNew.showAfterUpgrade";

type Listener = () => void;

const listeners = new Set<Listener>();
let state: WhatsNewState = { open: false };

function update(next: WhatsNewState): void {
  state = next;
  for (const listener of [...listeners]) {
    listener();
  }
}

export function subscribeWhatsNew(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getWhatsNewState(): WhatsNewState {
  return state;
}

/** What the dialog's buttons do; the plugin sets them, since they run commands. */
export type WhatsNewActions = { openChangelog?: () => void; openObservability?: () => void };
let actions: WhatsNewActions = {};

export function setWhatsNewActions(next: WhatsNewActions): void {
  actions = next;
}

export function getWhatsNewActions(): WhatsNewActions {
  return actions;
}

export function openWhatsNew(content: WhatsNewContent): void {
  update({ open: true, content });
}

export function closeWhatsNew(): void {
  if (state.open) {
    update({ ...state, open: false });
  }
}

/*
 * After an upgrade the dialog also lists the plugins the upgrade broke, which the main process reports once the backend
 * has loaded its plugins (see renderer/shell/plugin-upgrade-report.ts). Whether the dialog shows is decided by a startup
 * task; the report waits for that decision and goes to the dialog while it is open, otherwise to its own notification.
 */
let decided = false;
let showsAfterUpgrade = false;
const waiting: (() => void)[] = [];

/** Whether this start shows What's New after an upgrade; the first call counts. The shell settles it with false once the startup tasks ran. */
export function settleWhatsNewDecision(shows: boolean): void {
  if (decided) {
    return;
  }
  decided = true;
  showsAfterUpgrade = shows;
  for (const resolve of waiting.splice(0)) {
    resolve();
  }
}

/** Puts the upgrade report in the What's New dialog when it shows after this upgrade and is still open; false otherwise. */
export async function deliverUpgradeReport(report: PluginUpgradeReport): Promise<boolean> {
  if (!decided) {
    await new Promise<void>((resolve) => waiting.push(resolve));
  }
  // Not to one opened from the Help menu since
  if (!showsAfterUpgrade || !state.open || state.content?.previousVersion === undefined) {
    return false;
  }
  update({ ...state, attention: report });
  return true;
}

/** For tests: back to a start with nothing decided. */
export function resetWhatsNewForTests(): void {
  decided = false;
  showsAfterUpgrade = false;
  waiting.splice(0);
  state = { open: false };
}
