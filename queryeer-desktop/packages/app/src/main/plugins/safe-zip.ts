/**
 * Reads and extracts plugin ZIPs within limits (#234). A plugin ZIP can come from anywhere the user picks it, so it is
 * checked completely before anything is written:
 *
 * - the archive's size, its number of entries, and each entry's and the total uncompressed size; sizes are counted
 *   again while decompressing, since an archive can state them falsely;
 * - the central directory, before JSZip parses it: a directory of millions of records would exhaust the memory;
 * - each entry's name, as stored and as JSZip reads it: relative, with `/` separators, no `..` or `.` segments, no
 *   drive letter, and nothing Windows can't name or would read as another name (reserved device names, `<>:"|?*`, a
 *   trailing dot or space, a short name such as `PROGRA~1`), so a plugin extracts the same everywhere;
 * - each entry's type: files and folders only, no symbolic links or other special files;
 * - no two entries with the same path, ignoring case and Unicode normalization, so none overwrites another on Windows
 *   or macOS, and no file that other entries are inside.
 *
 * Extraction then writes into a folder of its own; the caller swaps it in.
 */
import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import type { Readable } from "node:stream";
import JSZip from "jszip";

export type ZipLimits = {
  /** The ZIP file itself. */
  maxArchiveBytes: number;
  maxEntries: number;
  /** One entry, uncompressed. */
  maxEntryBytes: number;
  /** All entries together, uncompressed. */
  maxTotalBytes: number;
};

const MIB = 1024 * 1024;

/** Far above any plugin so far (the largest unpacks to tens of MiB in a few dozen files), far below a ZIP bomb. */
export const PLUGIN_ZIP_LIMITS: ZipLimits = {
  maxArchiveBytes: 512 * MIB,
  maxEntries: 10_000,
  maxEntryBytes: 256 * MIB,
  maxTotalBytes: 1024 * MIB
};

/** A plugin.json larger than this isn't a manifest. */
export const MAX_MANIFEST_BYTES = MIB;

const FILE_TYPE_MASK = 0o170000;
const REGULAR_FILE = 0o100000;
const DIRECTORY = 0o040000;
const SYMBOLIC_LINK = 0o120000;
const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(\..*)?$/i;
const WINDOWS_INVALID = /[<>:"|?*\\]/;

// JSZip keeps each entry's sizes from the central directory in an internal field
type EntryInternals = { _data?: { uncompressedSize?: number }; unsafeOriginalName?: string };

/** The ZIP at `path`, within `limits.maxArchiveBytes`, with its bytes (for hashing) and its parsed archive. */
export async function readZipFile(path: string, limits: ZipLimits = PLUGIN_ZIP_LIMITS): Promise<{ bytes: Buffer; archive: JSZip }> {
  const size = statSync(path).size;
  if (size > limits.maxArchiveBytes) {
    throw new Error(`The archive is ${size} bytes, more than the ${limits.maxArchiveBytes} a plugin may be`);
  }
  const bytes = readFileSync(path);
  return { bytes, archive: await loadZip(bytes, limits) };
}

/**
 * Parses a ZIP after scanning its central directory (scanZipDirectory): JSZip makes an object for every record before
 * anything can be checked, so a directory of millions of records would exhaust the memory first.
 */
export async function loadZip(bytes: Buffer, limits: ZipLimits = PLUGIN_ZIP_LIMITS): Promise<JSZip> {
  if (bytes.length > limits.maxArchiveBytes) {
    throw new Error(`The archive is ${bytes.length} bytes, more than the ${limits.maxArchiveBytes} a plugin may be`);
  }
  scanZipDirectory(bytes, limits);
  return JSZip.loadAsync(bytes);
}

const END_OF_DIRECTORY = 0x06054b50;
const ZIP64_LOCATOR = 0x07064b50;
const ZIP64_END_OF_DIRECTORY = 0x06064b50;
const DIRECTORY_RECORD = 0x02014b50;
const LOCAL_HEADER = 0x04034b50;
const UNICODE_NAMES = 0x0800;

/**
 * Walks the central directory the way JSZip will, from the end-of-directory record, and refuses more than
 * `limits.maxEntries` records or any entry whose name, as stored in the directory or in its local header, can't be
 * extracted. JSZip quietly rewrites some names (a folder's `..`, for one); these are the names as stored.
 */
export function scanZipDirectory(bytes: Buffer, limits: ZipLimits = PLUGIN_ZIP_LIMITS): void {
  const u16 = (at: number) => bytes.readUInt16LE(at);
  const u32 = (at: number) => bytes.readUInt32LE(at);
  const u64 = (at: number) => Number(bytes.readBigUInt64LE(at));
  const fits = (at: number, length: number) => at >= 0 && at + length <= bytes.length;

  let end = -1;
  for (let at = bytes.length - 22; at >= Math.max(0, bytes.length - 22 - 0xffff); at--) {
    if (u32(at) === END_OF_DIRECTORY) {
      end = at;
      break;
    }
  }
  if (end < 0) {
    throw new Error("The file is not a ZIP archive: it has no end of central directory");
  }
  let directorySize = u32(end + 12);
  let directoryOffset = u32(end + 16);
  let expectedEnd = directoryOffset + directorySize;
  if (u16(end + 10) === 0xffff || directorySize === 0xffffffff || directoryOffset === 0xffffffff) {
    if (!fits(end - 20, 20) || u32(end - 20) !== ZIP64_LOCATOR) {
      throw new Error("The ZIP archive's zip64 end of central directory is missing");
    }
    const zip64End = u64(end - 20 + 8);
    if (!fits(zip64End, 56) || u32(zip64End) !== ZIP64_END_OF_DIRECTORY) {
      throw new Error("The ZIP archive's zip64 end of central directory is invalid");
    }
    directorySize = u64(zip64End + 40);
    directoryOffset = u64(zip64End + 48);
    expectedEnd = directoryOffset + directorySize + 20 + 12 + u64(zip64End + 4);
  }
  // Bytes before the archive (a self-extractor's stub, say) shift every offset; JSZip allows for them the same way
  const shift = end - expectedEnd;
  let at = directoryOffset;
  if (!(fits(at, 4) && u32(at) === DIRECTORY_RECORD) && shift > 0) {
    at += shift;
  }
  const offset = fits(at, 4) && u32(at) === DIRECTORY_RECORD && at !== directoryOffset ? shift : 0;

  const nameAt = (start: number, length: number, unicode: boolean) =>
    fits(start, length) ? bytes.toString(unicode ? "utf8" : "latin1", start, start + length) : undefined;
  let records = 0;
  while (fits(at, 46) && u32(at) === DIRECTORY_RECORD) {
    records++;
    if (records > limits.maxEntries) {
      throw new Error(`The archive has more than ${limits.maxEntries} entries, the most a plugin may have`);
    }
    const unicode = (u16(at + 8) & UNICODE_NAMES) !== 0;
    const nameLength = u16(at + 28);
    const names = [nameAt(at + 46, nameLength, unicode)];
    const local = u32(at + 42);
    if (local !== 0xffffffff && fits(local + offset, 30) && u32(local + offset) === LOCAL_HEADER) {
      names.push(nameAt(local + offset + 30, u16(local + offset + 26), unicode));
    }
    for (const name of names) {
      const problem = name === undefined ? "its name is cut off" : entryNameProblem(name);
      if (problem) {
        throw new Error(`The archive entry '${name ?? ""}' can't be extracted: ${problem}`);
      }
    }
    at += 46 + nameLength + u16(at + 30) + u16(at + 32);
  }
}

/** Why an entry's name can't be extracted, or undefined when it can. */
export function entryNameProblem(name: string): string | undefined {
  const path = name.endsWith("/") ? name.slice(0, -1) : name;
  if (path.length === 0) {
    return "it has no name";
  }
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f]/.test(path)) {
    return "it has a control character in its name";
  }
  if (path.startsWith("/") || /^[A-Za-z]:/.test(path)) {
    return "it is an absolute path";
  }
  for (const segment of path.split("/")) {
    if (segment === "" || segment === "." || segment === "..") {
      return `it has a '${segment}' segment`;
    }
    if (WINDOWS_INVALID.test(segment)) {
      return `'${segment}' has a character Windows doesn't allow in a name`;
    }
    if (WINDOWS_RESERVED.test(segment)) {
      return `'${segment}' is a reserved name on Windows`;
    }
    if (/[. ]$/.test(segment)) {
      return `'${segment}' ends with a dot or a space`;
    }
    // A Windows short (8.3) name, such as PROGRA~1, can be another entry's long name on the same disk
    if (/~\d/.test(segment)) {
      return `'${segment}' looks like a Windows short name`;
    }
  }
  return undefined;
}

function declaredSize(entry: JSZip.JSZipObject): number | undefined {
  const size = (entry as unknown as EntryInternals)._data?.uncompressedSize;
  // JSZip reads 2 GiB and more as a negative number
  return typeof size === "number" ? (size < 0 ? Number.POSITIVE_INFINITY : size) : undefined;
}

/** The path as the file systems that ignore case, or normalize Unicode, would see it. */
function pathKey(name: string): string {
  return name.replace(/\/$/, "").normalize("NFC").toLowerCase();
}

/**
 * Checks every entry against the limits and the rules above, before anything is extracted. Throws with the first
 * problem.
 */
export function checkZipEntries(archive: JSZip, limits: ZipLimits = PLUGIN_ZIP_LIMITS): void {
  const entries = Object.values(archive.files);
  if (entries.length > limits.maxEntries) {
    throw new Error(`The archive has ${entries.length} entries, more than the ${limits.maxEntries} a plugin may have`);
  }
  // JSZip resolves `..` in a name it reads and keeps the original; a name it changed pointed somewhere else. Checked
  // first, since the folders JSZip adds for such a name are not the problem.
  for (const entry of entries) {
    const original = (entry as unknown as EntryInternals).unsafeOriginalName;
    if (original !== undefined && original !== entry.name) {
      throw new Error(`The archive entry '${original}' can't be extracted: ${entryNameProblem(original) ?? "its path isn't as stored"}`);
    }
  }
  const seen = new Map<string, string>();
  const files = new Map<string, string>();
  const folders = new Set<string>();
  let total = 0;
  for (const entry of entries) {
    const problem = entryNameProblem(entry.name);
    if (problem) {
      throw new Error(`The archive entry '${entry.name}' can't be extracted: ${problem}`);
    }
    const mode = typeof entry.unixPermissions === "number" ? entry.unixPermissions & FILE_TYPE_MASK : 0;
    if (mode === SYMBOLIC_LINK) {
      throw new Error(`The archive entry '${entry.name}' is a symbolic link`);
    }
    if (mode !== 0 && mode !== REGULAR_FILE && mode !== DIRECTORY) {
      throw new Error(`The archive entry '${entry.name}' is not a file or a folder`);
    }
    const key = pathKey(entry.name);
    const earlier = seen.get(key);
    if (earlier !== undefined) {
      throw new Error(`The archive entries '${earlier}' and '${entry.name}' would be the same file`);
    }
    seen.set(key, entry.name);
    if (!entry.dir) {
      files.set(key, entry.name);
    }
    // Each folder above an entry must not also be a file
    const segments = key.split("/");
    for (let depth = 1; depth < segments.length; depth++) {
      folders.add(segments.slice(0, depth).join("/"));
    }
    if (!entry.dir) {
      const size = declaredSize(entry) ?? 0;
      if (size > limits.maxEntryBytes) {
        throw new Error(`The archive entry '${entry.name}' is ${size} bytes uncompressed, more than the ${limits.maxEntryBytes} one file may be`);
      }
      total += size;
      if (total > limits.maxTotalBytes) {
        throw new Error(`The archive is more than ${limits.maxTotalBytes} bytes uncompressed`);
      }
    }
  }
  for (const [key, name] of files) {
    if (folders.has(key)) {
      throw new Error(`The archive entry '${name}' is a file, but other entries are inside it`);
    }
  }
}

/**
 * An entry's content, stopping as soon as it is larger than `maxBytes`, so a ZIP bomb is never decompressed in full.
 */
export function readZipEntry(entry: JSZip.JSZipObject, maxBytes: number): Promise<Buffer> {
  return new Promise((done, fail) => {
    const chunks: Buffer[] = [];
    let length = 0;
    let stopped = false;
    // Decompressed chunk by chunk, so it stops early
    const stream = entry.nodeStream("nodebuffer") as Readable;
    stream.on("data", (chunk: Buffer) => {
      if (stopped) {
        return;
      }
      length += chunk.length;
      if (length > maxBytes) {
        stopped = true;
        stream.destroy();
        fail(new Error(`The archive entry '${entry.name}' is more than ${maxBytes} bytes uncompressed`));
        return;
      }
      chunks.push(chunk);
    });
    stream.on("error", (error: Error) => {
      if (!stopped) {
        stopped = true;
        fail(error);
      }
    });
    stream.on("end", () => {
      if (!stopped) {
        done(Buffer.concat(chunks));
      }
    });
  });
}

/** plugin.json at the archive's root, as text, or undefined when there is none. */
export async function readZipManifest(archive: JSZip, manifestFile: string): Promise<string | undefined> {
  const entry = archive.file(manifestFile);
  return entry ? (await readZipEntry(entry, MAX_MANIFEST_BYTES)).toString("utf8") : undefined;
}

/**
 * Extracts the archive into `destinationDir` after checking all of it (checkZipEntries). The folder should be new: a
 * file already there is only replaced with `overwrite`.
 */
export async function extractZip(archive: JSZip, destinationDir: string, options: { limits?: ZipLimits; overwrite?: boolean } = {}): Promise<void> {
  const limits = options.limits ?? PLUGIN_ZIP_LIMITS;
  checkZipEntries(archive, limits);
  const root = resolve(destinationDir);
  mkdirSync(root, { recursive: true });
  const entries = Object.values(archive.files).sort((left, right) => left.name.localeCompare(right.name));
  let total = 0;
  for (const entry of entries) {
    const target = resolve(root, entry.name);
    // The names are checked already; this only guards against a mistake in those checks
    const fromRoot = relative(root, target);
    if (fromRoot === "" || fromRoot === ".." || fromRoot.startsWith(`..${sep}`) || isAbsolute(fromRoot)) {
      throw new Error(`The archive entry '${entry.name}' escapes the destination folder`);
    }
    if (entry.dir) {
      mkdirSync(target, { recursive: true });
      continue;
    }
    // The real sizes count, not the stated ones
    const content = await readZipEntry(entry, Math.min(limits.maxEntryBytes, limits.maxTotalBytes - total));
    total += content.length;
    mkdirSync(join(target, ".."), { recursive: true });
    writeFileSync(target, content, { flag: options.overwrite ? "w" : "wx" });
  }
}
