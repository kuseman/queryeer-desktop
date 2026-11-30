import type { BundledPluginOutcome } from "@queryeer/api/plugin/PluginInventory";
import { compareVersions } from "../core.notification/update-checker";

/** One version's highlights, from its hand-written release notes in the changelog. */
export type VersionHighlights = { version: string; highlights: string };

/** A plugin the upgrade installed or updated, from the bundled plugins this start applied. */
export type UpdatedPlugin = { id: string; name: string; version: string; previousVersion?: string };

/**
 * Each released version's "### Highlights" from the changelog (packages/app/scripts/generate-changelog.mjs: a "## v1.2.3"
 * section per release, its release notes first, then the commits by category), newest first. A version without
 * highlights, and "Unreleased", are left out.
 */
export function parseHighlights(changelog: string): VersionHighlights[] {
  const result: VersionHighlights[] = [];
  const sections = changelog.replace(/\r\n/g, "\n").split(/^## /m).slice(1);
  for (const section of sections) {
    const newline = section.indexOf("\n");
    const heading = (newline === -1 ? section : section.slice(0, newline)).trim();
    const version = /^v?(\d+\.\d+\.\d+(?:[-+][\w.-]+)?)$/.exec(heading)?.[1];
    if (!version) {
      continue;
    }
    const body = newline === -1 ? "" : section.slice(newline + 1);
    const start = /^### Highlights[ \t]*$/m.exec(body);
    if (!start) {
      continue;
    }
    const rest = body.slice(start.index + start[0].length);
    const end = /^#{1,3} /m.exec(rest);
    const highlights = (end ? rest.slice(0, end.index) : rest).trim();
    if (highlights) {
      result.push({ version, highlights });
    }
  }
  return result.sort((left, right) => compareVersions(right.version, left.version));
}

/** The highlights of the versions after `previousVersion` up to `currentVersion`, newest first: what an upgrade brings. */
export function highlightsBetween(all: readonly VersionHighlights[], previousVersion: string, currentVersion: string): VersionHighlights[] {
  return all.filter((entry) => compareVersions(entry.version, previousVersion) > 0 && compareVersions(entry.version, currentVersion) <= 0);
}

/** The newest highlights up to `currentVersion`: what Help → What's New shows. */
export function latestHighlights(all: readonly VersionHighlights[], currentVersion: string): VersionHighlights[] {
  const latest = all.find((entry) => compareVersions(entry.version, currentVersion) <= 0);
  return latest ? [latest] : [];
}

/** The bundled plugins this start installed or upgraded, by name. */
export function updatedPlugins(outcomes: readonly BundledPluginOutcome[], nameOf: (id: string) => string | undefined): UpdatedPlugin[] {
  return outcomes
    .filter((outcome) => outcome.result === "installed" || outcome.result === "upgraded")
    .map((outcome) => ({
      id: outcome.id,
      name: nameOf(outcome.id) ?? outcome.id,
      version: outcome.version,
      ...(outcome.previousVersion !== undefined ? { previousVersion: outcome.previousVersion } : {})
    }))
    .sort((left, right) => left.name.localeCompare(right.name));
}

/** Whether `currentVersion` is newer than `previousVersion`: a downgrade or the same version isn't an upgrade. */
export function isUpgrade(previousVersion: string | undefined, currentVersion: string): previousVersion is string {
  return previousVersion !== undefined && compareVersions(currentVersion, previousVersion) > 0;
}
