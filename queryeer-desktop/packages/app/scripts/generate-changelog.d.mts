export function readReleaseNotes(version: string, dir?: string): string;

export function writeReleaseSection(lines: string[], version: string, categories: Map<string, string[]>, notes?: string): void;
