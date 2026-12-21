export function readReleaseNotes(version: string, dir?: string): string;

export function writeReleaseSection(lines: string[], version: string, categories: Map<string, string[]>, notes?: string): void;

export type Release = { name: string; ref: string };

export function mergeReleases(tags: Release[], releaseCommits: Release[]): Release[];

export function compareVersions(a: string, b: string): number;

export function releaseNameFromSubject(subject: string | undefined): string | undefined;

export function previousDesktopRelease(releases: Release[], headCommit: string, isLibrariesOnly: (ref: string) => boolean): string;
