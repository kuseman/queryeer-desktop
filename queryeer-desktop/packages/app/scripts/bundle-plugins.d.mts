export const BUNDLED_PLUGINS_LOCK_FILE: string;

export type BundleTarget = { appVersion?: string; javaFeatureVersion: number };

export type CatalogVersion = {
  version: string;
  prerelease?: boolean;
  url: string;
  sha256: string;
  size?: number;
  manifest?: Record<string, unknown>;
};

export type Catalog = { schemaVersion: number; plugins: { id: string; versions: CatalogVersion[] }[] };

export type SelectedVersion = {
  id: string;
  version: string;
  url: string;
  sha256: string;
  size?: number;
  passedOver: { version: string; prerelease: boolean; reason: string }[];
};

export type LockedPlugin = { id: string; version: string; file: string; sha256: string; url?: string };

export function javaFeatureVersion(javaHome: string): number;

export function versionProblem(
  entry: CatalogVersion,
  target: BundleTarget,
  bundledVersionOf?: (id: string) => string | null | undefined
): string | undefined;

export function selectBundledVersions(catalog: unknown, ids: string[], target: BundleTarget, leaveOut?: (problem: string) => void): SelectedVersion[];

export const CATALOG_MAX_BYTES: number;
export const SIGNATURE_MAX_BYTES: number;
export const ZIP_MAX_BYTES: number;

export type ReadOptions = { maxBytes?: number; timeoutMs?: number };

export type ReadSource = (source: string, options?: ReadOptions) => Promise<Buffer>;

export function readSource(source: string, options?: ReadOptions): Promise<Buffer>;

export function signatureSource(catalogSource: string): string;

export function readSignedCatalog(
  source: string,
  options?: { read?: ReadSource; unsigned?: boolean; trustedKeys?: readonly { keyId: string; publicKey: string }[]; attempts?: number; retryDelayMs?: number }
): Promise<{ catalog: unknown; keyId: string | null }>;

export type ChangeKind = "new" | "unchanged" | "updated" | "downgraded" | "changed" | "unknown";

export type BundledPluginChanges = { rows: { id: string; version: string; kind: ChangeKind; change: string }[]; removed: string[] };

export type PreviousLock = { plugins: { id: string; version: string; sha256: string }[] | null; reason?: string };

export function bundledPluginChanges(previous: PreviousLock["plugins"], plugins: { id: string; version: string; sha256: string }[]): BundledPluginChanges;

export function reviewBundledPluginChanges(changes: BundledPluginChanges, previous: PreviousLock, isRelease: boolean): { errors: string[]; warnings: string[] };

export function readPreviousLock(source: string, read?: ReadSource): Promise<PreviousLock>;

export function bundleFromCatalog(options: {
  catalog: unknown;
  ids: string[];
  target: BundleTarget;
  outDir: string;
  leaveOut?: (problem: string) => void;
  signedBy?: string | null;
  read?: ReadSource;
  log?: (line: string) => void;
}): Promise<LockedPlugin[]>;

export function copyBundle(options: { sourceDir: string; ids: string[]; outDir: string; requireSigned?: boolean; log?: (line: string) => void }): LockedPlugin[];
