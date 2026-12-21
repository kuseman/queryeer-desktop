import { execFileSync, execSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

const projectRoot = resolve(import.meta.dirname, "..");
const repoRoot = resolve(projectRoot, "..", "..", "..");
const outputPath = resolve(process.env.QUERYEER_CHANGELOG_OUTPUT ?? join(projectRoot, "dist", "generated", "CHANGELOG.md"));
/** Hand-written notes per release, `<version>.md` (e.g. `0.25.0.md`), shown above the commits */
const releaseNotesDir = resolve(process.env.QUERYEER_RELEASE_NOTES_DIR ?? join(projectRoot, "..", "..", "release-notes"));

/** A release's hand-written notes, or "" when it has none. A `v` before the version is ignored. */
export function readReleaseNotes(version, dir = releaseNotesDir) {
  const path = join(dir, `${String(version).trim().replace(/^v/, "")}.md`);
  // trim() also drops the byte order mark an editor may write
  return existsSync(path) ? readFileSync(path, "utf8").trim() : "";
}

function git(args, fallback = "") {
  try {
    return execSync(`git ${args}`, { cwd: repoRoot, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return fallback;
  }
}

/** git without a shell, for arguments a shell would change (cmd.exe treats ^ and % specially, and spaces split them) */
function gitArgs(args, fallback = "") {
  try {
    return execFileSync("git", args, { cwd: repoRoot, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return fallback;
  }
}

function categorize(subject) {
  if (/^feat(\(.+\))?:/i.test(subject)) {
    return "Features";
  }
  if (/^fix(\(.+\))?:/i.test(subject)) {
    return "Bug Fixes";
  }
  const chorePattern = /^chore(\(.+\))?:|^build(\(.+\))?:|^ci(\(.+\))?:|^docs(\(.+\))?:|^refactor(\(.+\))?:|^test(\(.+\))?:/i;
  if (chorePattern.test(subject)) {
    return "Chores";
  }
  return "Other Changes";
}

function formatSubject(subject) {
  return subject
    .replace(/^(feat|fix|chore|build|ci|docs|refactor|test)(\(.+\))?:\s*/i, "")
    .trim();
}

function commitsSince(tag) {
  const range = tag ? `${tag}..HEAD` : "HEAD";
  const log = git(`log ${range} --pretty=format:%s`);
  return parseCommits(log);
}

function commitsBetween(fromTag, toTag) {
  const range = fromTag ? `${fromTag}..${toTag}` : toTag;
  const log = git(`log ${range} --pretty=format:%s`);
  return parseCommits(log);
}

function parseCommits(raw) {
  const categories = new Map([
    ["Features", []],
    ["Bug Fixes", []],
    ["Chores", []],
    ["Other Changes", []]
  ]);
  for (const subject of raw.split(/\r?\n/).filter(Boolean)) {
    const entries = splitConventionalCommits(subject);
    for (const entry of entries) {
      if (/^release:|^chore: prepare for next development iteration/i.test(entry)) {
        continue;
      }
      categories.get(categorize(entry)).push(formatSubject(entry));
    }
  }
  return categories;
}

/** Split a commit subject line that may contain multiple conventional commits concatenated together. */
function splitConventionalCommits(subject) {
  const parts = subject.split(/\s(?=(?:feat|fix|chore|build|ci|docs|refactor|test)(?:\([^)]*\))?:\s)/);
  const result = [];
  for (const part of parts) {
    const trimmed = part.trim();
    if (trimmed && /^(?:feat|fix|chore|build|ci|docs|refactor|test)/i.test(trimmed)) {
      result.push(trimmed);
    }
  }
  return result.length > 0 ? result : [subject];
}

export function writeReleaseSection(lines, version, categories, notes = readReleaseNotes(version)) {
  const hasEntries = [...categories.values()].some((e) => e.length > 0);
  lines.push("", `## ${version}`, "");
  if (notes) {
    lines.push(notes, "");
  }
  if (!hasEntries) {
    if (!notes) {
      lines.push("- Release build", "");
    }
    return;
  }
  for (const [title, entries] of categories) {
    if (entries.length === 0) {
      continue;
    }
    lines.push(`### ${title}`, "");
    for (const entry of entries) {
      lines.push(`- ${entry}`);
    }
    lines.push("");
  }
}

function generateForGithubRelease() {
  const releaseVersion = (process.env.QUERYEER_RELEASE_VERSION ?? readPackageVersion()).trim();
  const fromTag = process.env.QUERYEER_CHANGELOG_FROM_REF?.trim() || latestTagBeforeHead();
  const categories = fromTag ? commitsBetween(fromTag, "HEAD") : commitsSince("");
  const lines = ["# Queryeer Changelog"];
  writeReleaseSection(lines, releaseVersion, categories);
  writeChangelog(lines);
  console.log(`Generated changelog: ${outputPath}`);
  console.log(`Release version: ${releaseVersion}`);
  if (fromTag) {
    console.log(`Changelog range: ${fromTag}..HEAD`);
  }
}

function generateFullChangelog() {
  const releases = listReleases();
  const lines = ["# Queryeer Changelog"];
  // What isn't released yet comes first: the version being built, or "Unreleased"
  const headCommits = commitsSince(releases[0]?.ref ?? "");
  if (releases.length === 0 || [...headCommits.values()].some((e) => e.length > 0)) {
    writeReleaseSection(lines, process.env.QUERYEER_RELEASE_VERSION?.trim() || "Unreleased", headCommits);
  }
  for (let i = 0; i < releases.length; i++) {
    writeReleaseSection(lines, releases[i].name, commitsBetween(releases[i + 1]?.ref ?? "", releases[i].ref));
  }
  writeChangelog(lines);
  console.log(`Generated full changelog: ${outputPath}`);
}

/**
 * The releases, newest first, as `{ name: "v0.24.0", ref }`: the v* tags, and the `release: v<version>` commits of
 * releases whose tag a clone doesn't have (tags made by the release workflow arrive only with a fetch of tags).
 */
export function mergeReleases(tags, releaseCommits) {
  const byName = new Map(tags.map((tag) => [tag.name, tag]));
  for (const commit of releaseCommits) {
    if (!byName.has(commit.name)) {
      byName.set(commit.name, commit);
    }
  }
  return [...byName.values()].sort((a, b) => compareVersions(b.name, a.name));
}

/** Compares v1.2.3 style names by their numbers; a prerelease (-beta.1) sorts before its release */
export function compareVersions(a, b) {
  const parse = (name) => {
    const [core, pre] = name.replace(/^v/, "").split("-", 2);
    return { numbers: core.split(".").map((part) => Number.parseInt(part, 10) || 0), pre };
  };
  const left = parse(a);
  const right = parse(b);
  for (let i = 0; i < Math.max(left.numbers.length, right.numbers.length); i++) {
    const difference = (left.numbers[i] ?? 0) - (right.numbers[i] ?? 0);
    if (difference !== 0) {
      return difference;
    }
  }
  if (left.pre === right.pre) {
    return 0;
  }
  return left.pre === undefined ? 1 : right.pre === undefined ? -1 : left.pre.localeCompare(right.pre);
}

function listReleases() {
  // %(*objectname) is an annotated tag's commit; empty for a lightweight tag, whose objectname is the commit
  const tags = gitArgs(["for-each-ref", "refs/tags/v*", "--format=%(refname:short)%09%(*objectname)%09%(objectname)"])
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => {
      const [name, peeled, object] = line.split("\t");
      return { name, ref: peeled || object };
    });
  const releaseCommits = gitArgs(["log", "--format=%H%x09%s", "--grep=^release: v"])
    .split(/\r?\n/)
    .map((line) => line.split("\t"))
    .map(([ref, subject]) => ({ ref, name: releaseNameFromSubject(subject) }))
    .filter((entry) => entry.name)
    .map((entry) => ({ name: entry.name, ref: entry.ref }));
  return mergeReleases(tags, releaseCommits);
}

function readPackageVersion() {
  const raw = execSync("node -p \"JSON.parse(require('fs').readFileSync('package.json','utf8')).version\"", {
    cwd: projectRoot,
    encoding: "utf8"
  });
  return raw.trim();
}

/** The version a release commit's subject names (`release: v0.28.0`, or `release: v0.28.0 (libraries only)`), or undefined */
export function releaseNameFromSubject(subject) {
  return /^release: (v\d+\.\d+\.\d+\S*)(?: \(libraries only\))?$/.exec(subject ?? "")?.[1];
}

/** Whether a release commit carries the `Queryeer-Release: libraries-only` trailer (Create Release's libraries_only) */
function isLibrariesOnlyRelease(ref) {
  return gitArgs(["log", "-1", "--format=%(trailers:key=Queryeer-Release,valueonly)", ref]).trim() === "libraries-only";
}

/**
 * The newest release before HEAD that had a GitHub Release, from `releases` newest first: a libraries-only release had
 * none, so its commits belong to the next desktop release's notes.
 */
export function previousDesktopRelease(releases, headCommit, isLibrariesOnly) {
  return releases.find((release) => release.ref !== headCommit && !isLibrariesOnly(release.ref))?.ref ?? "";
}

/** The newest desktop release before HEAD: its tag's or release commit's ref, or "" when there is none */
function latestTagBeforeHead() {
  return previousDesktopRelease(listReleases(), git("rev-parse HEAD"), isLibrariesOnlyRelease);
}

function writeChangelog(lines) {
  const content = lines.join("\n").trim() + "\n";
  mkdirSync(dirname(outputPath), { recursive: true });
  writeFileSync(outputPath, content, "utf8");
}

// Main, unless imported (tests)
if (resolve(process.argv[1] ?? "") === resolve(import.meta.filename)) {
  if (process.env.QUERYEER_CHANGELOG_FULL === "true") {
    generateFullChangelog();
  } else {
    generateForGithubRelease();
  }
}
