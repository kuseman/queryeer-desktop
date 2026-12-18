import { ipcMain } from "electron";
import { appendFile, mkdir, readdir, readFile, rename, stat, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { QueryOutputArtifact } from "@queryeer/api/backend/Types.js";
import type { QueryHistoryAppendParams, QueryHistoryEntry, QueryHistoryLimits, QueryHistoryListEntry } from "@queryeer/api/shell/QueryHistory.js";

export type QueryHistoryStoreOptions = {
  historyDir: string;
  /** Entries kept; the oldest are dropped. */
  maxEntries?: number;
  /** Entries whose plans are kept; older entries keep their row but lose their plans. */
  maxPlans?: number;
  /** Entries older than this many days go; 0 (the default) keeps them however old. */
  maxAgeDays?: number;
  /** The most bytes all plan files together take; the oldest plans go first. 0 (the default) for no limit. */
  maxPlanBytes?: number;
  /** The longest SQL text kept per entry, in characters. */
  maxTextLength?: number;
  logError?: (message: string, error: Error) => void;
  now?: () => number;
};

const DAY_MS = 24 * 60 * 60 * 1000;
const MEGABYTE = 1024 * 1024;

const DEFAULT_MAX_ENTRIES = 1000;
const DEFAULT_MAX_PLANS = 100;
const DEFAULT_MAX_TEXT_LENGTH = 256 * 1024;
const ENTRIES_FILE = "entries.jsonl";
const PLANS_DIR = "plans";
const PLAN_SUFFIX = ".json";
const SAFE_ID = /^[A-Za-z0-9_-]{1,128}$/;

/**
 * The query history: one JSON line per run in `entries.jsonl`, oldest first, and each run's plans in
 * `plans/<entryId>.json`. Operations run one at a time; the entries stay in memory after the first read.
 */
export class QueryHistoryStore {
  private readonly historyDir: string;
  private maxEntries: number;
  private maxPlans: number;
  private maxAgeDays: number;
  private maxPlanBytes: number;
  private readonly maxTextLength: number;
  private readonly logError: (message: string, error: Error) => void;
  private readonly now: () => number;
  /**
   * Whether the limits are the user's: given here, or by configure(). Until then nothing is trimmed, so that the
   * defaults never cut a history kept with larger limits, e.g. when settings failed to load.
   */
  private limitsKnown: boolean;
  private entries: QueryHistoryEntry[] | null = null;
  /** The entries with plan files, and each file's size in bytes. */
  private readonly planSizes = new Map<string, number>();
  private queue: Promise<unknown> = Promise.resolve();

  public constructor(options: QueryHistoryStoreOptions) {
    this.historyDir = options.historyDir;
    this.maxEntries = Math.max(1, options.maxEntries ?? DEFAULT_MAX_ENTRIES);
    this.maxPlans = Math.max(0, options.maxPlans ?? DEFAULT_MAX_PLANS);
    this.maxAgeDays = Math.max(0, options.maxAgeDays ?? 0);
    this.maxPlanBytes = Math.max(0, options.maxPlanBytes ?? 0);
    this.now = options.now ?? (() => Date.now());
    this.limitsKnown = [options.maxEntries, options.maxPlans, options.maxAgeDays, options.maxPlanBytes].some((value) => value !== undefined);
    this.maxTextLength = Math.max(1, options.maxTextLength ?? DEFAULT_MAX_TEXT_LENGTH);
    this.logError = options.logError ?? ((message, error) => console.error(message, error));
  }

  public wireIpc(): void {
    ipcMain.handle("queryHistory:append", async (_event, params: QueryHistoryAppendParams) => {
      await this.append(params.entry, params.plans);
      return { accepted: true };
    });
    ipcMain.handle("queryHistory:list", async () => this.list());
    ipcMain.handle("queryHistory:getPlans", async (_event, params: { entryId: string }) => this.getPlans(params.entryId));
    ipcMain.handle("queryHistory:remove", async (_event, params: { entryIds: string[] }) => {
      await this.remove(params.entryIds);
      return { removed: true };
    });
    ipcMain.handle("queryHistory:clear", async () => {
      await this.clear();
      return { cleared: true };
    });
    ipcMain.handle("queryHistory:configure", async (_event, limits: QueryHistoryLimits) => {
      await this.configure(limits);
      return { applied: true };
    });
  }

  /**
   * Takes new limits, e.g. from Settings. They trim at the next run, not now: a number field in Settings saves while it
   * is typed in, so "3" on the way to "365" days would otherwise delete the history at once.
   */
  public configure(limits: QueryHistoryLimits): Promise<void> {
    return this.enqueue(async () => {
      const whole = (value: unknown, fallback: number, min: number) =>
        typeof value === "number" && Number.isFinite(value) ? Math.max(min, Math.floor(value)) : fallback;
      this.maxEntries = whole(limits.maxEntries, DEFAULT_MAX_ENTRIES, 1);
      this.maxPlans = whole(limits.maxPlans, DEFAULT_MAX_PLANS, 0);
      this.maxAgeDays = whole(limits.maxAgeDays, 0, 0);
      this.maxPlanBytes = whole(limits.maxPlanMegabytes, 0, 0) * MEGABYTE;
      this.limitsKnown = true;
    });
  }

  /** Newest first. */
  public list(): Promise<QueryHistoryListEntry[]> {
    return this.enqueue(async () => {
      const entries = await this.load();
      // All on disk, also the ones within the tenth over the limit, so that a run a compare tab shows is still listed
      return [...entries]
        .reverse()
        .map((entry) => ({ ...entry, plansKept: this.planSizes.has(entry.id) }));
    });
  }

  public append(entry: QueryHistoryEntry, plans?: QueryOutputArtifact[]): Promise<void> {
    return this.enqueue(async () => {
      if (!SAFE_ID.test(entry.id)) {
        throw new Error(`Invalid query history entry id: ${entry.id}`);
      }
      const entries = await this.load();
      const stored = this.limitText(entry);
      await mkdir(this.historyDir, { recursive: true });
      if (plans && plans.length > 0 && this.maxPlans > 0) {
        await mkdir(this.plansDir(), { recursive: true });
        const json = JSON.stringify(plans);
        await this.writeAtomic(this.planPath(entry.id), json);
        this.planSizes.set(entry.id, Buffer.byteLength(json, "utf8"));
      }
      await appendFile(this.entriesPath(), `${JSON.stringify(stored)}\n`, "utf8");
      entries.push(stored);
      await this.trim(entries);
    });
  }

  /** The entry's plans, or null when it has none (any more). */
  public getPlans(entryId: string): Promise<QueryOutputArtifact[] | null> {
    return this.enqueue(async () => {
      await this.load();
      if (!SAFE_ID.test(entryId) || !this.planSizes.has(entryId)) {
        return null;
      }
      try {
        const parsed = JSON.parse(await readFile(this.planPath(entryId), "utf8")) as unknown;
        return Array.isArray(parsed) ? parsed as QueryOutputArtifact[] : null;
      } catch (error) {
        this.reportError(`Failed to read the plans of query history entry ${entryId}`, error);
        return null;
      }
    });
  }

  public remove(entryIds: string[]): Promise<void> {
    return this.enqueue(async () => {
      const entries = await this.load();
      const ids = new Set(entryIds);
      const kept = entries.filter((entry) => !ids.has(entry.id));
      if (kept.length === entries.length) {
        return;
      }
      await this.deletePlans([...ids]);
      await this.rewrite(kept);
    });
  }

  public clear(): Promise<void> {
    return this.enqueue(async () => {
      const entries = await this.load();
      await this.deletePlans([...this.planSizes.keys()]);
      if (entries.length > 0) {
        await this.rewrite([]);
      }
    });
  }

  private enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.queue.then(operation);
    this.queue = result.catch(() => undefined);
    return result;
  }

  private async load(): Promise<QueryHistoryEntry[]> {
    if (this.entries) {
      return this.entries;
    }
    const entries: QueryHistoryEntry[] = [];
    let unterminated = false;
    try {
      const raw = await readFile(this.entriesPath(), "utf8");
      for (const line of raw.split("\n")) {
        const entry = parseEntry(line);
        if (entry) {
          entries.push(entry);
        }
      }
      // A last line cut short by a crash would swallow the next appended line
      unterminated = raw.length > 0 && !raw.endsWith("\n");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        // E.g. locked by a virus scanner: fail, and read again next time. An empty history in its place would delete
        // every plan as an orphan and the runs at the next rewrite.
        this.reportError(`Failed to read the query history at ${this.entriesPath()}`, error);
        throw error;
      }
    }
    try {
      for (const name of await readdir(this.plansDir())) {
        if (name.endsWith(PLAN_SUFFIX)) {
          const size = await stat(join(this.plansDir(), name)).then((info) => info.size, () => 0);
          this.planSizes.set(name.slice(0, -PLAN_SUFFIX.length), size);
        }
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        this.reportError(`Failed to list the query history plans at ${this.plansDir()}`, error);
        this.planSizes.clear();
        throw error;
      }
    }
    if (unterminated) {
      await this.rewrite(entries);
    }
    this.entries = entries;
    return entries;
  }

  /**
   * Drops the entries older than `maxAgeDays`, and the oldest beyond `maxEntries` once there are a tenth more, so that
   * the file isn't rewritten for every run; then the plans of all but the newest `maxPlans` entries with plans, and the
   * oldest plans while all of them take more than `maxPlanBytes`, the newest run's always kept.
   */
  private async trim(entries: QueryHistoryEntry[]): Promise<void> {
    if (!this.limitsKnown) {
      await this.deleteOrphanPlans();
      return;
    }
    const cutoff = this.maxAgeDays > 0 ? this.now() - this.maxAgeDays * DAY_MS : undefined;
    // Not by position: an entry is appended when its run ends, so a long run can follow a later short one
    const fresh = cutoff === undefined ? entries : entries.filter((entry) => !(Date.parse(entry.startedAt) < cutoff));
    const slack = Math.max(1, Math.floor(this.maxEntries / 10));
    const kept = fresh.length > this.maxEntries + slack ? fresh.slice(-this.maxEntries) : fresh;
    if (kept.length < entries.length) {
      const keptIds = new Set(kept.map((entry) => entry.id));
      await this.deletePlans(entries.filter((entry) => !keptIds.has(entry.id)).map((entry) => entry.id));
      await this.rewrite(kept);
    }
    const withPlans = this.entries!.filter((entry) => this.planSizes.has(entry.id));
    if (withPlans.length > this.maxPlans) {
      await this.deletePlans(withPlans.splice(0, withPlans.length - this.maxPlans).map((entry) => entry.id));
    }
    if (this.maxPlanBytes > 0) {
      let total = withPlans.reduce((sum, entry) => sum + (this.planSizes.get(entry.id) ?? 0), 0);
      const over: string[] = [];
      for (const entry of withPlans.slice(0, -1)) {
        if (total <= this.maxPlanBytes) {
          break;
        }
        total -= this.planSizes.get(entry.id) ?? 0;
        over.push(entry.id);
      }
      await this.deletePlans(over);
    }
    await this.deleteOrphanPlans();
  }

  /** Plan files whose entry is gone, e.g. after a crash between writing the plans and the entry. */
  private async deleteOrphanPlans(): Promise<void> {
    const known = new Set(this.entries!.map((entry) => entry.id));
    await this.deletePlans([...this.planSizes.keys()].filter((id) => !known.has(id)));
  }

  private async rewrite(entries: QueryHistoryEntry[]): Promise<void> {
    await mkdir(this.historyDir, { recursive: true });
    await this.writeAtomic(this.entriesPath(), entries.map((entry) => `${JSON.stringify(entry)}\n`).join(""));
    this.entries = entries;
  }

  private async deletePlans(entryIds: string[]): Promise<void> {
    for (const id of entryIds) {
      if (!this.planSizes.delete(id)) {
        continue;
      }
      try {
        await unlink(this.planPath(id));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
          this.reportError(`Failed to delete the plans of query history entry ${id}`, error);
        }
      }
    }
  }

  private limitText(entry: QueryHistoryEntry): QueryHistoryEntry {
    if (entry.text.length <= this.maxTextLength) {
      return entry;
    }
    return { ...entry, text: entry.text.slice(0, this.maxTextLength), textTruncated: true };
  }

  private async writeAtomic(path: string, content: string): Promise<void> {
    const tempPath = `${path}.tmp`;
    await writeFile(tempPath, content, "utf8");
    await rename(tempPath, path);
  }

  private reportError(message: string, error: unknown): void {
    this.logError(message, error instanceof Error ? error : new Error(String(error)));
  }

  private entriesPath(): string {
    return join(this.historyDir, ENTRIES_FILE);
  }

  private plansDir(): string {
    return join(this.historyDir, PLANS_DIR);
  }

  private planPath(entryId: string): string {
    return join(this.plansDir(), `${entryId}${PLAN_SUFFIX}`);
  }
}

function parseEntry(line: string): QueryHistoryEntry | null {
  if (line.trim().length === 0) {
    return null;
  }
  try {
    const candidate = JSON.parse(line) as Partial<QueryHistoryEntry> | null;
    if (!candidate || typeof candidate !== "object" || typeof candidate.id !== "string" || !SAFE_ID.test(candidate.id)
      || typeof candidate.text !== "string" || typeof candidate.startedAt !== "string" || typeof candidate.fileId !== "string") {
      return null;
    }
    return { ...candidate, planCount: typeof candidate.planCount === "number" ? candidate.planCount : 0 } as QueryHistoryEntry;
  } catch {
    // A line cut short by a crash, or edited by hand
    return null;
  }
}

export function defaultQueryHistoryDir(userDataDir: string): string {
  return join(userDataDir, "query-history");
}
