import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { Linter } from "eslint";
import tseslint from "typescript-eslint";
import { describe, expect, it } from "vitest";
import packageBoundary from "./package-boundary.js";
import packageBoundaries from "./package-boundaries.json" with { type: "json" };

const appDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const srcDir = join(appDir, "src");

function lint(file, code, options) {
  const linter = new Linter({ cwd: appDir });
  return linter.verify(
    code,
    [
      {
        files: ["**/*.ts"],
        languageOptions: { parser: tseslint.parser },
        plugins: { queryeer: packageBoundary },
        rules: { "queryeer/package-boundary": ["error", options] }
      }
    ],
    join(srcDir, file)
  );
}

describe("queryeer/package-boundary", () => {
  const options = { folder: "plugins/example", allowed: ["plugins/core.settings/service"], allowedInTests: ["core/utils/ids"] };

  it("allows packages, the folder's own files and listed gaps", () => {
    const code = [
      'import { useState } from "react";',
      'import type { PluginContext } from "@queryeer/api/plugin/Plugin";',
      'import { own } from "./own";',
      'import { getCoreSettingsService } from "../core.settings/service";'
    ].join("\n");
    expect(lint("plugins/example/plugin.ts", code, options)).toEqual([]);
  });

  it("reports any other app module, also when re-exported, imported dynamically or mocked", () => {
    const code = [
      'import { getQueryEngineService } from "../core.queryengine/QueryEngineService";',
      'export { x } from "../../core/utils/ids";',
      'const lazy = import("../core.graph/GraphIcon");',
      'vi.mock("../core.quickcommand/service");'
    ].join("\n");
    expect(lint("plugins/example/plugin.ts", code, options).map((message) => message.line)).toEqual([1, 2, 3, 4]);
  });

  it("allows the folders that go into the same package", () => {
    const code = 'import { shared } from "../example.part/shared";';
    expect(lint("plugins/example/plugin.ts", code, { ...options, with: ["plugins/example.part"] })).toEqual([]);
    expect(lint("plugins/example/plugin.ts", code, options)).toHaveLength(1);
    expect(lint("plugins/example.part/plugin.ts", 'import { own } from "../example/own";', { ...options, with: ["plugins/example.part"] })).toEqual([]);
  });

  it("lets tests also use the test-only gaps", () => {
    const code = 'import { generateConnectionId } from "../../core/utils/ids";';
    expect(lint("plugins/example/plugin.test.ts", code, options)).toEqual([]);
    expect(lint("plugins/example/plugin.ts", code, options)).toHaveLength(1);
  });
});

/** Every relative import (and vi.mock path) in a package's folders, as paths relative to src/ without extension. */
function importsOf(folders) {
  const used = { prod: new Set(), test: new Set() };
  for (const folder of folders) {
    collectImports(join(srcDir, folder), used);
  }
  return used;
}

function collectImports(folderDir, used) {
  for (const name of readdirSync(folderDir, { recursive: true })) {
    if (!/\.(ts|tsx)$/.test(name)) {
      continue;
    }
    const file = join(folderDir, name);
    const kind = /\.test\.tsx?$/.test(name) ? "test" : "prod";
    const text = readFileSync(file, "utf8");
    for (const match of text.matchAll(/(?:from\s+|import\(\s*|vi\.(?:do)?[mM]ock\(\s*)"(\.[^"]+)"/g)) {
      const target = relative(srcDir, resolve(dirname(file), match[1])).split(sep).join("/");
      used[kind].add(target.replace(/\.(js|jsx|ts|tsx)$/, ""));
    }
  }
}

describe("eslint/package-boundaries.json", () => {
  for (const [folder, { with: withFolders = [], allowed, allowedInTests = [] }] of Object.entries(packageBoundaries)) {
    it(`lists only gaps ${folder} still uses, so the list shrinks as they close`, () => {
      const used = importsOf([folder, ...withFolders]);
      // A gap only tests use belongs in allowedInTests
      expect(allowed.filter((entry) => !used.prod.has(entry))).toEqual([]);
      expect(allowedInTests.filter((entry) => !used.test.has(entry))).toEqual([]);
    });
  }
});
