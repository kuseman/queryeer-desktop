import type { TimeSeriesSample } from "@queryeer/api/plugin/TimeSeries";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MAX_BACKOFF_MS, Poller } from "./poller";

const sampleAt = (time: number): TimeSeriesSample => ({ time, values: {} });

describe("Poller", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  function poller(sample: (signal: AbortSignal) => Promise<TimeSeriesSample>, intervalMs = 1000) {
    const samples: TimeSeriesSample[] = [];
    const errors: { error: unknown; failures: number }[] = [];
    const instance = new Poller({
      sample,
      intervalMs,
      onSample: (s) => samples.push(s),
      onError: (error, failures) => errors.push({ error, failures })
    });
    return { instance, samples, errors };
  }

  it("polls at once, then at the interval, until paused", async () => {
    const sample = vi.fn(async () => sampleAt(Date.now()));
    const { instance, samples } = poller(sample);

    instance.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(samples).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(3000);
    expect(samples).toHaveLength(4);

    instance.pause();
    await vi.advanceTimersByTimeAsync(5000);
    expect(samples).toHaveLength(4);
    expect(instance.running).toBe(false);
  });

  it("runs one poll at a time: a slow one skips the poll that was due meanwhile", async () => {
    let calls = 0;
    const sample = vi.fn(async () => {
      calls++;
      // The first poll takes 1.5 intervals
      await new Promise((resolve) => setTimeout(resolve, calls === 1 ? 1500 : 10));
      return sampleAt(Date.now());
    });
    const { instance } = poller(sample);

    instance.start();
    await vi.advanceTimersByTimeAsync(1000);
    // Still running at 1000: not called again
    expect(sample).toHaveBeenCalledTimes(1);
    // Finished at 1500; the next one is on the following tick, at 2000
    await vi.advanceTimersByTimeAsync(999);
    expect(sample).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(sample).toHaveBeenCalledTimes(2);
    instance.dispose();
  });

  it("backs off while samples fail, at most a minute, and goes back to the interval on success", async () => {
    let fail = true;
    const sample = vi.fn(async () => {
      if (fail) {
        throw new Error("unauthorized");
      }
      return sampleAt(Date.now());
    });
    const { instance, errors, samples } = poller(sample);

    instance.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(errors).toEqual([{ error: new Error("unauthorized"), failures: 1 }]);
    // 2 s, then 4 s
    await vi.advanceTimersByTimeAsync(1999);
    expect(sample).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(sample).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(4000);
    expect(sample).toHaveBeenCalledTimes(3);
    expect(errors.map((e) => e.failures)).toEqual([1, 2, 3]);

    // Never more than a minute apart
    await vi.advanceTimersByTimeAsync(10 * MAX_BACKOFF_MS);
    const times: number[] = [];
    sample.mockImplementation(async () => {
      times.push(Date.now());
      throw new Error("still down");
    });
    await vi.advanceTimersByTimeAsync(2 * MAX_BACKOFF_MS);
    expect(times[1] - times[0]).toBe(MAX_BACKOFF_MS);

    fail = false;
    sample.mockImplementation(async () => sampleAt(Date.now()));
    await vi.advanceTimersByTimeAsync(MAX_BACKOFF_MS);
    expect(samples.length).toBeGreaterThan(0);
    expect(instance.consecutiveFailures).toBe(0);
    // Back at the interval
    const before = samples.length;
    await vi.advanceTimersByTimeAsync(1000);
    expect(samples).toHaveLength(before + 1);
    instance.dispose();
  });

  it("aborts a poll after 3 intervals without an answer, also when the sample ignores its signal", async () => {
    const signals: AbortSignal[] = [];
    const sample = vi.fn((signal: AbortSignal) => {
      signals.push(signal);
      return new Promise<TimeSeriesSample>(() => undefined);
    });
    const { instance, errors } = poller(sample);

    instance.start();
    await vi.advanceTimersByTimeAsync(3000);
    expect(signals[0].aborted).toBe(true);
    expect(errors).toHaveLength(1);
    expect(String(errors[0].error)).toContain("No answer within 3 s");
    // Polling goes on, backed off
    await vi.advanceTimersByTimeAsync(2000);
    expect(sample).toHaveBeenCalledTimes(2);
    instance.dispose();
  });

  it("aborts a running poll on pause and ignores what it returns", async () => {
    let resolve: (sample: TimeSeriesSample) => void = () => undefined;
    let signal: AbortSignal | undefined;
    const { instance, samples, errors } = poller((s) => {
      signal = s;
      return new Promise((r) => (resolve = r));
    });

    instance.start();
    await vi.advanceTimersByTimeAsync(100);
    instance.pause();
    expect(signal?.aborted).toBe(true);
    resolve(sampleAt(1));
    await vi.advanceTimersByTimeAsync(5000);
    expect(samples).toHaveLength(0);
    expect(errors).toHaveLength(0);

    // Resumed: polls again at once
    instance.start();
    await vi.advanceTimersByTimeAsync(0);
    resolve(sampleAt(2));
    await vi.advanceTimersByTimeAsync(0);
    expect(samples).toEqual([sampleAt(2)]);
    instance.dispose();
  });

  it("waits a new interval from the next wait, and never less than a second", async () => {
    const sample = vi.fn(async () => sampleAt(Date.now()));
    const { instance } = poller(sample, 5000);

    instance.start();
    await vi.advanceTimersByTimeAsync(1000);
    instance.setInterval(200);
    expect(instance.intervalMs).toBe(1000);
    await vi.advanceTimersByTimeAsync(1000);
    expect(sample).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1000);
    expect(sample).toHaveBeenCalledTimes(3);
    instance.dispose();
  });

  it("never backs off below an interval that is already longer than a minute", async () => {
    const sample = vi.fn(async (): Promise<TimeSeriesSample> => {
      throw new Error("down");
    });
    const { instance } = poller(sample, 120_000);

    instance.start();
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(119_999);
    expect(sample).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(sample).toHaveBeenCalledTimes(2);
    instance.dispose();
  });

  it("keeps polling when handling a sample throws", async () => {
    const errorLog = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const sample = vi.fn(async () => sampleAt(Date.now()));
    const instance = new Poller({
      sample,
      intervalMs: 1000,
      onSample: () => {
        throw new Error("malformed");
      },
      onError: () => undefined
    });

    instance.start();
    await vi.advanceTimersByTimeAsync(2000);
    expect(sample).toHaveBeenCalledTimes(3);
    instance.dispose();
    errorLog.mockRestore();
  });
});
