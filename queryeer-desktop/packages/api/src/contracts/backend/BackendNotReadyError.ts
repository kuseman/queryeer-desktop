/** The `code` of a {@link BackendNotReadyError}, as `PluginBackendError.code`. Since 0.26.0. */
export const BACKEND_NOT_READY = "BACKEND_NOT_READY";

/**
 * The backend isn't running yet, e.g. while Queryeer starts: try again later. A plugin bundles its own copy of this
 * class, so `instanceof` is false for Queryeer's; check with {@link isBackendNotReadyError}, which reads the `code`.
 */
export class BackendNotReadyError extends Error {
  /** Since 0.26.0. */
  public readonly code = BACKEND_NOT_READY;

  public constructor() {
    super("Backend is not up and running yet. Please wait a moment and try again.");
    this.name = "BackendNotReadyError";
  }
}

/** Whether `error` says the backend isn't running yet, also for an error from Queryeer's copy of the class. Since 0.26.0. */
export function isBackendNotReadyError(error: unknown): boolean {
  return error instanceof Error && (error as Error & { code?: unknown }).code === BACKEND_NOT_READY;
}
