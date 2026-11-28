import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import JSZip from "jszip";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  PLUGIN_ZIP_LIMITS,
  checkZipEntries,
  entryNameProblem,
  extractZip,
  loadZip,
  readZipEntry,
  readZipFile,
  readZipManifest,
  scanZipDirectory,
  type ZipLimits
} from "./safe-zip";

type Entry = { name: string; content?: string | Buffer; unixPermissions?: number; dir?: boolean };

/** A ZIP as stored, read back the way a plugin ZIP is read. */
async function zip(entries: Entry[]): Promise<JSZip> {
  const archive = new JSZip();
  for (const entry of entries) {
    if (entry.dir) {
      archive.folder(entry.name);
    } else {
      archive.file(entry.name, entry.content ?? "x", entry.unixPermissions === undefined ? {} : { unixPermissions: entry.unixPermissions });
    }
  }
  const platform = entries.some((entry) => entry.unixPermissions !== undefined) ? "UNIX" : "DOS";
  return JSZip.loadAsync(await archive.generateAsync({ type: "nodebuffer", compression: "DEFLATE", platform }));
}

const small: ZipLimits = { maxArchiveBytes: 1024 * 1024, maxEntries: 5, maxEntryBytes: 1000, maxTotalBytes: 1500 };

describe("entryNameProblem", () => {
  it("accepts relative paths with / separators, and folders", () => {
    expect(entryNameProblem("plugin.json")).toBeUndefined();
    expect(entryNameProblem("frontend/assets/index-1a2b.js")).toBeUndefined();
    expect(entryNameProblem("backend/lib/")).toBeUndefined();
  });

  it("refuses paths that leave the folder or are absolute", () => {
    expect(entryNameProblem("../evil.js")).toContain("'..' segment");
    expect(entryNameProblem("frontend/../../evil.js")).toContain("'..' segment");
    expect(entryNameProblem("/etc/passwd")).toContain("absolute");
    expect(entryNameProblem("C:/Windows/evil.dll")).toContain("absolute");
    expect(entryNameProblem("c:evil.dll")).toContain("absolute");
    expect(entryNameProblem("a//b")).toContain("'' segment");
    expect(entryNameProblem("./a")).toContain("'.' segment");
  });

  it("refuses names Windows can't create or would read differently", () => {
    expect(entryNameProblem("backend\\evil.dll")).toContain("Windows doesn't allow");
    expect(entryNameProblem("notes.txt:stream")).toContain("Windows doesn't allow");
    expect(entryNameProblem("lib/CON")).toContain("reserved name");
    expect(entryNameProblem("lib/aux.txt")).toContain("reserved name");
    expect(entryNameProblem("lib/com1.json")).toContain("reserved name");
    expect(entryNameProblem("lib/name.")).toContain("ends with a dot or a space");
    expect(entryNameProblem("lib/name ")).toContain("ends with a dot or a space");
    expect(entryNameProblem("bell\u0007")).toContain("control character");
    expect(entryNameProblem("ABCDEF~1/x.js")).toContain("Windows short name");
    expect(entryNameProblem("lib/PROGRA~12.JAR")).toContain("Windows short name");
    expect(entryNameProblem("..config.json")).toBeUndefined();
    expect(entryNameProblem("backup~old.js")).toBeUndefined();
    expect(entryNameProblem("")).toContain("no name");
  });
});

describe("checkZipEntries", () => {
  it("accepts a plugin's files and folders", async () => {
    const archive = await zip([{ name: "plugin.json", content: "{}" }, { name: "frontend/index.js" }, { name: "backend/", dir: true }]);
    expect(() => checkZipEntries(archive, small)).not.toThrow();
  });

  it("refuses an entry JSZip had to move back inside the archive", async () => {
    await expect(zip([{ name: "../evil.js" }]).then((archive) => checkZipEntries(archive))).rejects.toThrow("'../evil.js' can't be extracted");
  });

  it("refuses symbolic links and other special files", async () => {
    await expect(zip([{ name: "link", content: "/etc/passwd", unixPermissions: 0o120777 }]).then((archive) => checkZipEntries(archive))).rejects.toThrow(
      "'link' is a symbolic link"
    );
    await expect(zip([{ name: "fifo", unixPermissions: 0o010644 }]).then((archive) => checkZipEntries(archive))).rejects.toThrow("is not a file or a folder");
    await expect(zip([{ name: "run.sh", unixPermissions: 0o100755 }]).then((archive) => checkZipEntries(archive))).resolves.toBeUndefined();
  });

  it("refuses two entries that would be the same file on Windows or macOS", async () => {
    await expect(zip([{ name: "Plugin.json" }, { name: "plugin.json" }]).then((archive) => checkZipEntries(archive))).rejects.toThrow("would be the same file");
    // é composed and decomposed
    await expect(zip([{ name: "café.js" }, { name: "café.js" }]).then((archive) => checkZipEntries(archive))).rejects.toThrow("would be the same file");
  });

  it("refuses a file that other entries are inside", async () => {
    // JSZip adds the folder 'a/' for 'a/b', which the duplicate check finds first; either way nothing is written
    await expect(zip([{ name: "a" }, { name: "a/b" }]).then((archive) => checkZipEntries(archive))).rejects.toThrow(
      /'a' and 'a\/' would be the same file|'a' is a file, but other entries are inside it/
    );
  });

  it("refuses too many entries, and entries larger than the limits by their stated size", async () => {
    await expect(zip([1, 2, 3, 4, 5, 6].map((n) => ({ name: `f${n}` }))).then((archive) => checkZipEntries(archive, small))).rejects.toThrow("6 entries, more than the 5");
    await expect(zip([{ name: "big", content: Buffer.alloc(1001) }]).then((archive) => checkZipEntries(archive, small))).rejects.toThrow(
      "'big' is 1001 bytes uncompressed, more than the 1000"
    );
    const two = [{ name: "a", content: Buffer.alloc(800) }, { name: "b", content: Buffer.alloc(800) }];
    await expect(zip(two).then((archive) => checkZipEntries(archive, small))).rejects.toThrow("more than 1500 bytes uncompressed");
  });
});

/**
 * A ZIP whose central directory repeats its one record `copies` times, all pointing at the same local header: JSZip
 * would make an object per record but keep one entry.
 */
async function directoryBomb(copies: number): Promise<Buffer> {
  const archive = new JSZip();
  archive.file("a.txt", "x");
  const bytes = await archive.generateAsync({ type: "nodebuffer", compression: "STORE" });
  const end = bytes.length - 22;
  const directoryOffset = bytes.readUInt32LE(end + 16);
  const record = bytes.subarray(directoryOffset, end);
  const tail = Buffer.from(bytes.subarray(end));
  tail.writeUInt16LE(Math.min(copies, 0xffff), 8);
  tail.writeUInt16LE(Math.min(copies, 0xffff), 10);
  tail.writeUInt32LE(record.length * copies, 12);
  return Buffer.concat([bytes.subarray(0, directoryOffset), ...Array.from({ length: copies }, () => record), tail]);
}

/** A ZIP stored with the given raw names, which JSZip would rewrite when it reads them. */
function rawZip(names: string[]): Buffer {
  const locals: Buffer[] = [];
  const records: Buffer[] = [];
  let offset = 0;
  for (const name of names) {
    const raw = Buffer.from(name, "latin1");
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(10, 4);
    local.writeUInt16LE(raw.length, 26);
    const record = Buffer.alloc(46);
    record.writeUInt32LE(0x02014b50, 0);
    record.writeUInt16LE(10, 6);
    record.writeUInt16LE(raw.length, 28);
    record.writeUInt32LE(name.endsWith("/") ? 0x10 : 0, 38);
    record.writeUInt32LE(offset, 42);
    locals.push(local, raw);
    records.push(record, raw);
    offset += local.length + raw.length;
  }
  const directory = Buffer.concat(records);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(names.length, 8);
  end.writeUInt16LE(names.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

describe("scanZipDirectory", () => {
  it("refuses a central directory with more records than entries allowed, before JSZip parses it", async () => {
    const bomb = await directoryBomb(6);
    // JSZip itself would see one entry
    expect(Object.keys((await JSZip.loadAsync(bomb)).files)).toEqual(["a.txt"]);
    expect(() => scanZipDirectory(bomb, small)).toThrow("more than 5 entries");
    await expect(loadZip(bomb, small)).rejects.toThrow("more than 5 entries");
    expect(() => scanZipDirectory(bomb, { ...small, maxEntries: 6 })).not.toThrow();
  });

  it("refuses names as stored, which JSZip would quietly rewrite, folders included", async () => {
    expect(() => scanZipDirectory(rawZip(["plugin.json", "../../escaped/"]))).toThrow("'../../escaped/' can't be extracted: it has a '..' segment");
    expect(() => scanZipDirectory(rawZip(["/etc/cron.d/"]))).toThrow("absolute path");
    expect(() => scanZipDirectory(rawZip(["plugin.json", "frontend/index.js"]))).not.toThrow();
  });

  it("refuses a file that isn't a ZIP", () => {
    expect(() => scanZipDirectory(Buffer.from("not a zip at all, just some text that is long enough"))).toThrow("not a ZIP archive");
  });

  it("accepts every real plugin layout: files, folders and names starting with dots", async () => {
    const archive = new JSZip();
    archive.file("plugin.json", "{}");
    archive.file("..config.json", "{}");
    archive.file("frontend/.vite/manifest.json", "{}");
    archive.folder("backend/lib");
    const bytes = await archive.generateAsync({ type: "nodebuffer" });
    expect(() => scanZipDirectory(bytes)).not.toThrow();
  });
});

describe("reading and extracting", () => {
  let root: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "queryeer-safe-zip-"));
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it("extracts files and folders into the destination", async () => {
    const archive = await zip([
      { name: "plugin.json", content: "{}" },
      { name: "frontend/index.js", content: "export {}" },
      { name: "backend/", dir: true },
      { name: "..config.json", content: "{}" }
    ]);
    const destination = join(root, "out");
    await extractZip(archive, destination);
    expect(readdirSync(destination).sort()).toEqual(["..config.json", "backend", "frontend", "plugin.json"]);
    expect(readFileSync(join(destination, "frontend", "index.js"), "utf8")).toBe("export {}");
  });

  it("writes nothing when any entry is refused, even after good ones", async () => {
    const archive = await zip([{ name: "a.js" }, { name: "lib/CON" }]);
    const destination = join(root, "out");
    await expect(extractZip(archive, destination)).rejects.toThrow("reserved name");
    expect(existsSync(join(destination, "a.js"))).toBe(false);
  });

  it("counts the real size while decompressing, so a ZIP stating a small size can't unpack a large one", async () => {
    const archive = await zip([{ name: "bomb", content: Buffer.alloc(100_000) }]);
    // As if the archive stated a size far below the real one
    (archive.files.bomb as unknown as { _data: { uncompressedSize: number } })._data.uncompressedSize = 10;
    expect(() => checkZipEntries(archive, small)).not.toThrow();
    await expect(extractZip(archive, join(root, "out"), { limits: small })).rejects.toThrow("'bomb' is more than 1000 bytes uncompressed");

    const honest = await zip([{ name: "zeros", content: Buffer.alloc(100_000) }]);
    await expect(readZipEntry(honest.files.zeros, 99_999)).rejects.toThrow("more than 99999 bytes");
    expect((await readZipEntry(honest.files.zeros, 100_000)).length).toBe(100_000);
  });

  it("replaces existing files only when asked to", async () => {
    const archive = await zip([{ name: "plugin.json", content: "{}" }]);
    const destination = join(root, "out");
    await extractZip(archive, destination);
    await expect(extractZip(archive, destination)).rejects.toThrow("EEXIST");
    await extractZip(archive, destination, { overwrite: true });
  });

  it("reads a ZIP file within the archive size limit, and its manifest within its own", async () => {
    const path = join(root, "plugin.zip");
    const archive = new JSZip();
    archive.file("plugin.json", '{"id":"com.example.a"}');
    writeFileSync(path, await archive.generateAsync({ type: "nodebuffer" }));

    const read = await readZipFile(path);
    expect(read.bytes.length).toBeGreaterThan(0);
    expect(await readZipManifest(read.archive, "plugin.json")).toBe('{"id":"com.example.a"}');
    expect(await readZipManifest(read.archive, "missing.json")).toBeUndefined();
    await expect(readZipFile(path, { ...PLUGIN_ZIP_LIMITS, maxArchiveBytes: 10 })).rejects.toThrow("more than the 10 a plugin may be");

    const huge = await zip([{ name: "plugin.json", content: Buffer.alloc(1024 * 1024 + 1, 0x20) }]);
    await expect(readZipManifest(huge, "plugin.json")).rejects.toThrow("more than 1048576 bytes");
  });
});
