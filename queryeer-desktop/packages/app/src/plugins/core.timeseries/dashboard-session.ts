import type { DashboardDefinition } from "@queryeer/api/plugin/TimeSeries";
import { getDashboardFactory, onDashboardFactoryRemoved, type DashboardDescriptor } from "./dashboard-registry";
import { MIN_INTERVAL_MS, Poller } from "./poller";
import { RETENTION_MS, SeriesStore } from "./series-store";

export const DEFAULT_WINDOW_MS = 15 * 60_000;
/** The windows the user can pick; the longest is how much history is kept. */
export const WINDOWS_MS = [5 * 60_000, 15 * 60_000, 60 * 60_000] as const;
/** The intervals the user can pick, besides the dashboard's own. */
export const INTERVALS_MS = [1000, 5000, 15_000] as const;

export type SessionPhase =
  /** Not started: restored after a restart, with a Start button. */
  | "idle"
  /** Asking the plugin's factory for the definition. */
  | "loading"
  /** The definition couldn't be made, e.g. the plugin isn't active. */
  | "failed"
  /** Has a definition: polling, or paused. */
  | "live";

/**
 * One dashboard tab: its definition, its history and its polling. Lives outside React, so a tab that isn't shown keeps
 * polling and keeps its history; disposed when the tab closes.
 */
export class DashboardSession {
  public readonly descriptor: DashboardDescriptor;
  private phaseValue: SessionPhase = "idle";
  private definitionValue: DashboardDefinition | undefined;
  private storeValue: SeriesStore | undefined;
  private poller: Poller | undefined;
  private failureValue: string | undefined;
  private sampleError: { message: string; at: number } | undefined;
  private lastSuccess: number | undefined;
  private busyValue = false;
  private windowValue = DEFAULT_WINDOW_MS;
  private version = 0;
  private readonly listeners = new Set<() => void>();
  private disposed = false;
  private readonly onDefinition: ((definition: DashboardDefinition) => void) | undefined;

  public constructor(descriptor: DashboardDescriptor, onDefinition?: (definition: DashboardDefinition) => void) {
    this.descriptor = descriptor;
    this.onDefinition = onDefinition;
  }

  public get phase(): SessionPhase {
    return this.phaseValue;
  }

  public get definition(): DashboardDefinition | undefined {
    return this.definitionValue;
  }

  public get store(): SeriesStore | undefined {
    return this.storeValue;
  }

  /** Why the definition couldn't be made (phase `failed`). */
  public get failure(): string | undefined {
    return this.failureValue;
  }

  /** The last failed sample, until one succeeds. */
  public get error(): { message: string; at: number } | undefined {
    return this.sampleError;
  }

  public get lastSuccessAt(): number | undefined {
    return this.lastSuccess;
  }

  public get running(): boolean {
    return this.poller?.running ?? false;
  }

  public get busy(): boolean {
    return this.busyValue;
  }

  public get intervalMs(): number | undefined {
    return this.poller?.intervalMs;
  }

  public get windowMs(): number {
    return this.windowValue;
  }

  /** Raised by every change: what React's `useSyncExternalStore` compares. */
  public get snapshot(): number {
    return this.version;
  }

  public subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Makes the definition when there is none yet (also again after a failure), then polls. */
  public async start(): Promise<void> {
    if (this.disposed) {
      return;
    }
    if (this.phaseValue === "live") {
      this.poller?.start();
      this.changed();
      return;
    }
    if (this.phaseValue === "loading") {
      return;
    }
    this.phaseValue = "loading";
    this.failureValue = undefined;
    this.changed();
    let definition: DashboardDefinition;
    try {
      const factory = getDashboardFactory(this.descriptor.pluginId, this.descriptor.kind);
      if (!factory) {
        throw new Error(`No dashboard '${this.descriptor.kind}' is registered by ${this.descriptor.pluginId}. Is the plugin installed and enabled?`);
      }
      definition = validate(await factory({ ...this.descriptor.params }));
    } catch (error) {
      if (this.disposed) {
        return;
      }
      this.phaseValue = "failed";
      this.failureValue = message(error);
      this.changed();
      return;
    }
    // Disposed, or detached (the plugin went) while the factory ran
    if (this.disposed || this.phaseValue !== "loading") {
      return;
    }
    this.definitionValue = definition;
    this.windowValue = definition.windowMs ?? DEFAULT_WINDOW_MS;
    this.storeValue = new SeriesStore(definition.metrics);
    this.poller = new Poller({
      sample: definition.sample,
      intervalMs: definition.intervalMs,
      onSample: (sample) => {
        this.sampleError = undefined;
        this.lastSuccess = Date.now();
        this.storeValue?.add(sample, this.poller?.intervalMs ?? definition.intervalMs);
        this.changed();
      },
      onError: (error) => {
        this.sampleError = { message: message(error), at: Date.now() };
        this.changed();
      },
      onBusy: (busy) => {
        this.busyValue = busy;
        this.changed();
      }
    });
    this.phaseValue = "live";
    this.onDefinition?.(definition);
    this.poller.start();
    this.changed();
  }

  /** The plugin's factory went (the plugin deactivated): polling stops, and Start makes the definition again. */
  public detach(): void {
    if (this.phaseValue !== "live" && this.phaseValue !== "loading") {
      return;
    }
    this.poller?.dispose();
    this.poller = undefined;
    this.phaseValue = "failed";
    this.failureValue = `The plugin that provides this dashboard (${this.descriptor.pluginId}) is no longer active.`;
    this.changed();
  }

  /** Stops polling, keeping the history. */
  public pause(): void {
    this.poller?.pause();
    this.changed();
  }

  /** Drops the history. */
  public clear(): void {
    this.storeValue?.clear();
    this.changed();
  }

  public setInterval(intervalMs: number): void {
    this.poller?.setInterval(intervalMs);
    this.changed();
  }

  public setWindow(windowMs: number): void {
    this.windowValue = windowMs;
    this.changed();
  }

  public dispose(): void {
    this.disposed = true;
    this.poller?.dispose();
    this.listeners.clear();
  }

  private changed(): void {
    this.version++;
    for (const listener of [...this.listeners]) {
      listener();
    }
  }
}

/** Checks what a plugin's factory returned, so a mistake shows in the tab rather than as a broken chart. */
function validate(definition: DashboardDefinition): DashboardDefinition {
  if (!definition || typeof definition.sample !== "function") {
    throw new Error("The dashboard has no sample function");
  }
  const metrics = new Set(definition.metrics.map((metric) => metric.id));
  for (const panel of definition.panels) {
    const missing = (panel.kind === "line" ? panel.metrics : panel.kind === "stat" || panel.kind === "dial" ? [panel.metric] : []).filter((id) => !metrics.has(id));
    if (missing.length > 0) {
      throw new Error(`Panel "${panel.title}" names metrics the dashboard doesn't define: ${missing.join(", ")}`);
    }
    if (panel.kind === "dial" && !(Number.isFinite(panel.min ?? 0) && Number.isFinite(panel.max) && panel.max > (panel.min ?? 0))) {
      throw new Error(`Dial "${panel.title}" needs a finite min and a max above it`);
    }
  }
  const windowMs = definition.windowMs === undefined ? undefined : Math.min(RETENTION_MS, Math.max(60_000, definition.windowMs));
  return { ...definition, intervalMs: Math.max(MIN_INTERVAL_MS, definition.intervalMs), ...(windowMs !== undefined ? { windowMs } : {}) };
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

const sessions = new Map<string, DashboardSession>();

onDashboardFactoryRemoved((pluginId, kind) => {
  for (const session of sessions.values()) {
    if (session.descriptor.pluginId === pluginId && session.descriptor.kind === kind) {
      session.detach();
    }
  }
});

/** The session of a dashboard tab, made (not started) when there is none yet, e.g. for a tab restored after a restart. */
export function sessionFor(fileId: string, descriptor: DashboardDescriptor, onDefinition?: (definition: DashboardDefinition) => void): DashboardSession {
  let session = sessions.get(fileId);
  if (!session) {
    session = new DashboardSession(descriptor, onDefinition);
    sessions.set(fileId, session);
  }
  return session;
}

export function existingSession(fileId: string): DashboardSession | undefined {
  return sessions.get(fileId);
}

/** Disposes the sessions of tabs that aren't open anymore. */
export function disposeSessionsExcept(openFileIds: ReadonlySet<string>): void {
  for (const [fileId, session] of sessions) {
    if (!openFileIds.has(fileId)) {
      session.dispose();
      sessions.delete(fileId);
    }
  }
}

/** For tests. */
export function disposeAllSessions(): void {
  disposeSessionsExcept(new Set());
}
