import type { AdvancedValidationResult, SettingsContributionRegistry } from "@queryeer/api/settings/SettingsExtension";
import { SettingsService } from "../../renderer/settings/settings-service";

let coreSettingsService: SettingsService | null = null;
let coreSettingsServiceReady = false;
let pendingOpenRequest: { settingId?: string } | null = null;
let registrySync = Promise.resolve();
const coreSettingsServiceSubscribers = new Set<(service: SettingsService) => void>();

export async function initializeCoreSettingsService(registry: SettingsContributionRegistry): Promise<SettingsService> {
  if (!coreSettingsService) {
    coreSettingsService = new SettingsService({
      registry,
      bridge: {
        getSettingsIndex: () => window.appShell.getSettingsIndex(),
        getSettingsModule: (params) => window.appShell.getSettingsModule(params),
        saveSettingsIndex: (document) => window.appShell.saveSettingsIndex(document),
        saveSettingsModule: (params) => window.appShell.saveSettingsModule(params)
      },
      notifyBackendModuleChanged: async (moduleId, version) => {
        await window.appShell.notifyBackendSettingsModuleChanged({ moduleId, version });
      }
    });
  }
  await coreSettingsService.initialize();
  if (!coreSettingsServiceReady) {
    coreSettingsServiceReady = true;
    for (const subscriber of coreSettingsServiceSubscribers) {
      subscriber(coreSettingsService);
    }
  }
  if (pendingOpenRequest) {
    const { settingId } = pendingOpenRequest;
    pendingOpenRequest = null;
    if (settingId) {
      coreSettingsService.openModalForSetting(settingId);
    } else {
      coreSettingsService.openModal();
    }
  }
  return coreSettingsService;
}

export function getCoreSettingsService(): SettingsService | null {
  return coreSettingsService;
}

/** Whether settings loaded: before that, or when loading failed, nothing should be written from what's cached. */
export function isCoreSettingsServiceReady(): boolean {
  return coreSettingsServiceReady;
}

export function onCoreSettingsServiceInitialized(
  listener: (service: SettingsService) => void
): () => void {
  coreSettingsServiceSubscribers.add(listener);
  if (coreSettingsService && coreSettingsServiceReady) {
    listener(coreSettingsService);
  }
  return () => {
    coreSettingsServiceSubscribers.delete(listener);
  };
}

export function getEffectiveSetting<T = unknown>(settingId: string): T | undefined {
  return coreSettingsServiceReady ? coreSettingsService?.getValue(settingId) as T | undefined : undefined;
}

export function getAllEffectiveSettings(): Readonly<Record<string, unknown>> {
  return coreSettingsServiceReady ? (coreSettingsService?.getAllValues() ?? {}) : {};
}

export function subscribeEffectiveSettings(listener: () => void): () => void {
  let disposed = false;
  let unsubscribeValues: (() => void) | undefined;
  const unsubscribeReady = onCoreSettingsServiceInitialized((service) => {
    if (disposed || unsubscribeValues) {
      return;
    }
    unsubscribeValues = service.subscribe(listener);
    listener();
  });

  return () => {
    if (disposed) {
      return;
    }
    disposed = true;
    unsubscribeReady();
    unsubscribeValues?.();
  };
}

export function openCoreSettings(settingId?: string): void {
  if (!coreSettingsServiceReady || !coreSettingsService) {
    pendingOpenRequest = { settingId };
    return;
  }
  if (settingId) {
    coreSettingsService.openModalForSetting(settingId);
  } else {
    coreSettingsService.openModal();
  }
}

export function refreshCoreSettingsRegistry(): void {
  if (!coreSettingsServiceReady || !coreSettingsService) {
    return;
  }
  coreSettingsService.refreshSchemaFromRegistry();
  registrySync = registrySync
    .then(() => coreSettingsService?.syncRegistryModules())
    .catch((error: unknown) => {
      console.error("Failed to synchronize registered settings", error);
    });
}

/** A setting's new value, validated and saved like an edit in Settings. Fails for a setting no plugin registers. */
export async function setCoreSetting(settingId: string, value: unknown): Promise<AdvancedValidationResult> {
  if (!coreSettingsServiceReady || !coreSettingsService) {
    return { ok: false, message: "Settings are not loaded yet" };
  }
  await registrySync;
  return coreSettingsService.setValue(settingId, value);
}

/** A module's stored values, also of a module no plugin registers. */
export async function readCoreSettingsModuleValues(moduleId: string): Promise<Readonly<Record<string, unknown>>> {
  if (!coreSettingsServiceReady || !coreSettingsService) {
    throw new Error("Settings are not loaded yet");
  }
  return coreSettingsService.readModuleValues(moduleId);
}

/** The versions a per-version task gets: `previousVersion` is undefined on a fresh install. */
export type AppVersionChange = { previousVersion?: string; currentVersion: string };

type RunOnceTask = {
  id: string;
  run: () => void | Promise<void>;
  perVersion?: (change: AppVersionChange) => void | Promise<void>;
  /** A per-version task's: called when it doesn't run on this start (done for this version, a downgrade, failed). */
  onNotRun?: () => void;
};
const pendingRunOnce: RunOnceTask[] = [];
/** Ids queued or run in this session, so the same id never runs twice at once. */
const runOnceIds = new Set<string>();
let runOnceStarted = false;
/** Tasks run one at a time: two at once could interleave their writes. */
let runOnceQueue: Promise<void> = Promise.resolve();

/**
 * Runs `run` once per installation, after settings are loaded (at startup, once every plugin has activated and its
 * settings are read). It counts as done only when it resolves; one that throws runs again on the next start. Tasks
 * run one at a time, in the order they are registered.
 */
export function runCoreSettingsOnce(id: string, run: () => void | Promise<void>): void {
  if (runOnceIds.has(id)) {
    return;
  }
  runOnceIds.add(id);
  const task = { id, run };
  if (runOnceStarted) {
    enqueueRunOnce(task);
  } else {
    pendingRunOnce.push(task);
  }
}

let startVersions: { currentVersion: string; lastRecordedVersion?: string } | undefined;

/** The app's version, and the version the last recorded start ran (see the main process); set before the tasks start. */
export function setStartVersions(versions: { currentVersion: string; lastRecordedVersion?: string }): void {
  startVersions = versions;
}

/**
 * Runs `run` once per app version, after settings are loaded, in the queue of the one-time tasks: on the first start of
 * each new version, and on a fresh install. It gets the version it last ran for as `previousVersion`; a task that never
 * ran takes the version of the last recorded start instead, so the first version with the task still sees the upgrade.
 * Undefined means a fresh install. It counts as done for this version only when it resolves; one that throws runs again
 * on the next start.
 */
export function runCoreSettingsOncePerVersion(
  id: string,
  run: (change: AppVersionChange) => void | Promise<void>,
  options: { onNotRun?: () => void } = {}
): void {
  const key = `version:${id}`;
  if (runOnceIds.has(key)) {
    return;
  }
  runOnceIds.add(key);
  const task: RunOnceTask = { id, run: () => undefined, perVersion: run, ...(options.onNotRun ? { onNotRun: options.onNotRun } : {}) };
  if (runOnceStarted) {
    enqueueRunOnce(task);
  } else {
    pendingRunOnce.push(task);
  }
}

/** Drops the one-time tasks whose id starts with `prefix` that haven't started, e.g. those of a plugin that failed to activate. */
export function dropPendingCoreSettingsTasks(prefix: string): void {
  for (let index = pendingRunOnce.length - 1; index >= 0; index--) {
    if (pendingRunOnce[index].id.startsWith(prefix)) {
      const task = pendingRunOnce[index];
      runOnceIds.delete(task.perVersion ? `version:${task.id}` : task.id);
      pendingRunOnce.splice(index, 1);
    }
  }
}

/** Starts the one-time tasks registered so far, in order; later ones run as they are registered. Called by the shell. */
export async function runPendingCoreSettingsTasks(): Promise<void> {
  runOnceStarted = true;
  for (const task of pendingRunOnce.splice(0)) {
    enqueueRunOnce(task);
  }
  await runOnceQueue;
}

function enqueueRunOnce(task: RunOnceTask): void {
  runOnceQueue = runOnceQueue.then(() => executeRunOnce(task));
}

/** Compares release versions by major, minor and patch; anything after them is ignored. */
function compareReleaseVersions(left: string, right: string): number {
  const parts = (version: string) => version.replace(/^v/i, "").split(/[-+]/)[0].split(".").map((part) => Number.parseInt(part, 10) || 0);
  const [a, b] = [parts(left), parts(right)];
  for (let index = 0; index < Math.max(a.length, b.length); index++) {
    const difference = (a[index] ?? 0) - (b[index] ?? 0);
    if (difference !== 0) {
      return Math.sign(difference);
    }
  }
  return 0;
}

/**
 * Runs a per-version task when this version is newer than the one it last ran for. An older version (a downgrade, or a
 * development run sharing the installed app's data) neither runs it nor records, so the newer version doesn't run it
 * again. The version before is kept with the attempt until it succeeds: a retry on a later start still knows it, after
 * this start recorded its own version as the last one.
 */
async function executePerVersion(service: NonNullable<typeof coreSettingsService>, task: RunOnceTask): Promise<void> {
  const notRun = () => task.onNotRun?.();
  const { id } = task;
  if (!startVersions?.currentVersion) {
    console.error(`[settings] Per-version task ${id} not run: the app version isn't known`);
    notRun();
    return;
  }
  const { currentVersion, lastRecordedVersion } = startVersions;
  const record = service.perVersionRecord(id);
  if (record.ranFor !== undefined && compareReleaseVersions(currentVersion, record.ranFor) <= 0) {
    notRun();
    return;
  }
  const previousVersion =
    record.attempt?.version === currentVersion
      ? record.attempt.previousVersion
      : record.ranFor ?? (lastRecordedVersion !== undefined && lastRecordedVersion !== currentVersion ? lastRecordedVersion : undefined);
  try {
    if (record.attempt?.version !== currentVersion) {
      await service.savePerVersionRecord(id, { ...record, attempt: { version: currentVersion, ...(previousVersion !== undefined ? { previousVersion } : {}) } });
    }
    await task.perVersion?.({ ...(previousVersion !== undefined ? { previousVersion } : {}), currentVersion });
    await service.flushPending();
    await service.savePerVersionRecord(id, { ranFor: currentVersion });
  } catch (error) {
    console.error(`[settings] Per-version task ${id} failed; it runs again on the next start`, error);
    notRun();
  }
}

async function executeRunOnce(task: RunOnceTask): Promise<void> {
  const service = coreSettingsService;
  if (!coreSettingsServiceReady || !service) {
    console.error(`[settings] One-time task ${task.id} not run: settings are not loaded`);
    return;
  }
  await registrySync;
  if (task.perVersion) {
    await executePerVersion(service, task);
    return;
  }
  if (service.hasCompletedOnce(task.id)) {
    return;
  }
  try {
    await task.run();
    // What it changed is written before it counts as done
    await service.flushPending();
    await service.completeOnce(task.id);
  } catch (error) {
    console.error(`[settings] One-time task ${task.id} failed; it runs again on the next start`, error);
  }
}
