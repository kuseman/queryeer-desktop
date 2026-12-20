import type { Disposable } from "../editor/EditorApi.js";
export type JdbcManagedDriverContribution = {
  dialectId: string;
  displayName: string;
  groupId: string;
  artifactId: string;
  driverClassName: string;
  compatibleVersionRegex?: string;
  downloadPageUrl?: string;
  companionArtifacts?: JdbcDriverCompanionArtifact[];
};

export type JdbcDriverPlatform = {
  os: "windows" | "linux" | "macos";
  arch: "x64" | "x86" | "arm64";
};

export type JdbcDriverGitHubReleaseArchiveSource = {
  type: "githubReleaseArchive";
  repository: `${string}/${string}`;
  releaseTagTemplate: string;
  assetName: string;
  driverVersionToReleaseVersion: { pattern: string; replacement: string };
  archiveEntryTemplate: string;
};

export type JdbcDriverCompanionArtifact = {
  id: string;
  displayName: string;
  kind: "nativeLibrary";
  platforms: JdbcDriverPlatform[];
  source: JdbcDriverGitHubReleaseArchiveSource;
  targetDirectory: "libNative";
  expectedFileExtension: ".dll";
  versionLockedToDriver?: boolean;
};

export type RegisteredJdbcManagedDriverContribution = JdbcManagedDriverContribution & {
  readonly ownerPluginId: string;
};

export type JdbcDriverSource = "missing" | "manual" | "managed";

export type JdbcDriverPendingOperation = "install" | "update" | "remove";

export type JdbcDriverDisabledArtifactStatus = {
  artifactId: string;
  fileName: string;
  source: Exclude<JdbcDriverSource, "missing">;
  version?: string;
};

export type JdbcDriverDisabledSetStatus = {
  id: string;
  version?: string;
  disabledAt: string;
  reason: string;
  pendingRestore: boolean;
  restorable: boolean;
  artifacts: JdbcDriverDisabledArtifactStatus[];
};

export type JdbcDriverArtifactStatus = {
  id: string;
  displayName: string;
  kind: "driver" | "nativeLibrary";
  applicable: boolean;
  source: JdbcDriverSource;
  installedVersion?: string;
  latestVersion?: string;
  updateAvailable: boolean;
  restartRequired: boolean;
  managementAvailable: boolean;
  managedWithPrimary?: boolean;
  versionMismatch?: boolean;
  warning?: string;
  pendingOperation?: JdbcDriverPendingOperation;
  error?: string;
};

export type JdbcDriverStatus = {
  contribution: RegisteredJdbcManagedDriverContribution;
  source: JdbcDriverSource;
  installedVersion?: string;
  latestVersion?: string;
  updateAvailable: boolean;
  restartRequired: boolean;
  managementAvailable: boolean;
  /**
   * The user has not yet confirmed that core may install this plugin's driver. The host asks before the first
   * install, and again when the plugin changes what it declares.
   */
  approvalRequired?: boolean;
  versionMismatch?: boolean;
  warning?: string;
  artifacts?: JdbcDriverArtifactStatus[];
  disabledSets?: JdbcDriverDisabledSetStatus[];
  pendingOperation?: JdbcDriverPendingOperation;
  lastCheckedAt?: string;
  error?: string;
};

export type JdbcDriverOperationResult = {
  accepted: boolean;
  reason?: string;
  status: JdbcDriverStatus;
};

export type JdbcDriverBackendRestartResult = {
  accepted: boolean;
  reason?: string;
};

export type JdbcDriverSubscriber = (drivers: readonly RegisteredJdbcManagedDriverContribution[]) => void;

export type JdbcDriverRegistry = {
  registerDriver: (contribution: JdbcManagedDriverContribution) => Disposable;
  listDrivers: () => readonly RegisteredJdbcManagedDriverContribution[];
  getDriver: (dialectId: string) => RegisteredJdbcManagedDriverContribution | undefined;
  subscribe: (subscriber: JdbcDriverSubscriber) => Disposable;
  /** Whether connections of `dialectId` have their driver; see {@link JdbcDialectDriverState}. Since 0.27. */
  getDriverState: (dialectId: string) => JdbcDialectDriverState;
  /**
   * Called when what `getDriverState` answers may have changed: drivers were listed or checked, or one was installed,
   * updated, removed or restored. Since 0.27.
   */
  subscribeToDriverStates: (listener: () => void) => Disposable;
  /**
   * After a connection failed, perhaps for want of its driver: offers to install a missing driver, or to repair an
   * incomplete one in the driver settings. Once per dialect in a session, also when the user declines; nothing when
   * the driver is there or core doesn't manage it. Since 0.27.
   */
  offerInstall: (dialectId: string) => void;
  /**
   * Installs the dialect's driver, asking the user first (approval for a plugin's driver). A failure is shown to the
   * user; a cancel isn't. The driver loads after the backend restarts (`restartBackend`). Rejects, with nothing shown,
   * before driver management has started at startup; until then `getDriverState` answers `unmanaged`. Since 0.27.
   */
  installDriver: (dialectId: string) => Promise<void>;
  /**
   * Restarts the backend so installed or updated drivers load. Deferred, and the user told, while queries run.
   * Rejects, like `installDriver`, before driver management has started. Since 0.27.
   */
  restartBackend: () => Promise<void>;
  /** Opens the Database Drivers settings. Since 0.27. */
  openDriverSettings: () => void;
  /**
   * Opens the folder of drivers the user places by hand (`libShared/` in the app data directory) in the system's file
   * manager. Since 0.28; optional so a plugin's fakes of this registry don't need it.
   */
  openSharedDriverFolder?: () => Promise<void>;
};

/**
 * What connections of a dialect need before they can connect. Since 0.27.
 * - `missing`: core can install the driver and it isn't installed
 * - `restartPending`: installed, active after the backend restarts
 * - `installed`: the driver is there
 * - `incomplete`: installed, but its version-locked native library is missing or of another version, so it may not
 *   load; an update in the driver settings repairs it
 * - `unmanaged`: core doesn't manage this dialect's driver (no plugin registered one, or management is unavailable),
 *   so it is placed in libShared/ by hand
 *
 * A driver whose removal is pending counts as installed: it works until the restart.
 */
export type JdbcDialectDriverState = "missing" | "restartPending" | "installed" | "incomplete" | "unmanaged";
