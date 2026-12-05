import type { TimeSeriesSample } from "@queryeer/api/plugin/TimeSeries";

/** The longest wait between polls while samples fail. */
export const MAX_BACKOFF_MS = 60_000;
/** A poll without an answer for this many intervals is aborted, and counts as failed. */
export const ABORT_AFTER_INTERVALS = 3;
export const MIN_INTERVAL_MS = 1000;

export type PollerOptions = {
  sample: (signal: AbortSignal) => Promise<TimeSeriesSample>;
  intervalMs: number;
  onSample: (sample: TimeSeriesSample) => void;
  /** A failed poll, with how many failed in a row. */
  onError: (error: unknown, consecutiveFailures: number) => void;
  /** Whether a poll is running changed. */
  onBusy?: (busy: boolean) => void;
};

/**
 * Polls `sample` at an interval while running. One poll at a time: a poll still running when the next is due isn't
 * doubled, the next one is skipped instead. A failed poll backs off (2×, 4×… the interval, at most a minute) until one
 * succeeds; polling never stops by itself. A poll is aborted after 3 intervals without an answer, on pause and on
 * dispose, and what it returns after that is ignored.
 */
export class Poller {
  private readonly options: PollerOptions;
  private interval: number;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private abortTimer: ReturnType<typeof setTimeout> | undefined;
  private controller: AbortController | undefined;
  /** Raised on pause and dispose: a poll of an older generation is ignored when it settles. */
  private generation = 0;
  private failures = 0;
  private active = false;
  private disposed = false;

  public constructor(options: PollerOptions) {
    this.options = options;
    this.interval = Math.max(MIN_INTERVAL_MS, options.intervalMs);
  }

  public get running(): boolean {
    return this.active;
  }

  public get intervalMs(): number {
    return this.interval;
  }

  public get consecutiveFailures(): number {
    return this.failures;
  }

  /** Polls now, then at the interval. */
  public start(): void {
    if (this.active || this.disposed) {
      return;
    }
    this.active = true;
    this.failures = 0;
    void this.poll();
  }

  /** Stops polling and aborts a running poll. */
  public pause(): void {
    if (!this.active) {
      return;
    }
    this.active = false;
    this.generation++;
    this.clearTimers();
    this.abortRunning();
  }

  /** Takes effect from the next wait: a poll that is waiting is rescheduled at the new interval from now. */
  public setInterval(intervalMs: number): void {
    this.interval = Math.max(MIN_INTERVAL_MS, intervalMs);
    if (this.active && this.controller === undefined && this.timer !== undefined) {
      clearTimeout(this.timer);
      this.timer = setTimeout(() => void this.poll(), this.delay());
    }
  }

  public dispose(): void {
    this.pause();
    this.disposed = true;
  }

  private async poll(): Promise<void> {
    const generation = this.generation;
    const startedAt = Date.now();
    const controller = new AbortController();
    this.controller = controller;
    // Raced, not awaited after the abort: a sample function that ignores its signal must not stop polling
    const timeout = new Promise<never>((_, reject) => {
      this.abortTimer = setTimeout(() => {
        controller.abort();
        reject(this.timeoutError());
      }, ABORT_AFTER_INTERVALS * this.interval);
    });
    this.options.onBusy?.(true);
    let sample: TimeSeriesSample | undefined;
    let error: unknown;
    try {
      sample = await Promise.race([Promise.resolve().then(() => this.options.sample(controller.signal)), timeout]);
    } catch (caught) {
      error = caught ?? new Error("The sample failed");
    }
    if (generation !== this.generation) {
      // Paused or disposed meanwhile: what came back doesn't count
      return;
    }
    clearTimeout(this.abortTimer);
    this.abortTimer = undefined;
    this.controller = undefined;
    this.options.onBusy?.(false);
    try {
      if (error === undefined && sample !== undefined) {
        this.failures = 0;
        this.options.onSample(sample);
      } else {
        this.failures++;
        this.options.onError(error ?? new Error("The sample returned nothing"), this.failures);
      }
    } catch (callbackError) {
      // A callback that throws (e.g. a malformed sample) mustn't stop polling
      console.error("[core.timeseries] handling a sample failed", callbackError);
    }
    if (!this.active) {
      return;
    }
    // A poll that ran past its next time skips it: the next one is on the following tick
    const delay = this.delay();
    const elapsed = Date.now() - startedAt;
    const wait = elapsed < delay ? delay - elapsed : delay - (elapsed % delay);
    this.timer = setTimeout(() => void this.poll(), wait);
  }

  private delay(): number {
    // Backing off never polls faster than the interval, also one over a minute
    return this.failures === 0 ? this.interval : Math.max(this.interval, Math.min(MAX_BACKOFF_MS, this.interval * 2 ** this.failures));
  }

  private timeoutError(): Error {
    return new Error(`No answer within ${(ABORT_AFTER_INTERVALS * this.interval) / 1000} s`);
  }

  private clearTimers(): void {
    if (this.timer !== undefined) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }
    if (this.abortTimer !== undefined) {
      clearTimeout(this.abortTimer);
      this.abortTimer = undefined;
    }
  }

  private abortRunning(): void {
    if (this.controller !== undefined) {
      this.controller.abort();
      this.controller = undefined;
      this.options.onBusy?.(false);
    }
  }
}
