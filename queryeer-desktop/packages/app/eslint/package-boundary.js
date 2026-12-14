import { dirname, relative, resolve, sep } from "node:path";

/**
 * `queryeer/package-boundary`: a plugin folder that will become its own package (F28, documentation/PLUGIN_SERVICES_SPEC.md)
 * may import npm packages, `@queryeer/*` packages and the package's own files: its folder and the folders listed in
 * `with`, which go into the same package. Any other app module must be on the package's allowlist in
 * eslint/package-boundaries.json, which only shrinks: each entry is an API gap still to close. Checks imports,
 * re-exports, dynamic imports and `vi.mock` paths. Tests may also use `allowedInTests`.
 */
const rule = {
  meta: {
    type: "problem",
    schema: [
      {
        type: "object",
        properties: {
          folder: { type: "string" },
          with: { type: "array", items: { type: "string" } },
          allowed: { type: "array", items: { type: "string" } },
          allowedInTests: { type: "array", items: { type: "string" } }
        },
        required: ["folder", "allowed"],
        additionalProperties: false
      }
    ],
    messages: {
      outside:
        "'{{target}}' is outside {{folder}}, which becomes its own package: use @queryeer/api or the engine's API package. " +
        "Only the gaps listed in eslint/package-boundaries.json may still be imported."
    }
  },
  create(context) {
    const { folder, with: withFolders = [], allowed, allowedInTests = [] } = context.options[0];
    const srcDir = resolve(context.cwd, "src");
    const packageDirs = [folder, ...withFolders].map((entry) => resolve(srcDir, entry));
    const isTest = /\.test\.[jt]sx?$/.test(context.filename);
    const allowedSet = new Set(isTest ? [...allowed, ...allowedInTests] : allowed);
    const fileDir = dirname(context.filename);

    const check = (node, source) => {
      if (typeof source !== "string" || !source.startsWith(".")) {
        return;
      }
      const target = resolve(fileDir, source);
      if (packageDirs.some((dir) => target === dir || target.startsWith(dir + sep))) {
        return;
      }
      const key = relative(srcDir, target).split(sep).join("/").replace(/\.(js|jsx|ts|tsx)$/, "");
      if (!allowedSet.has(key)) {
        context.report({ node, messageId: "outside", data: { target: key, folder } });
      }
    };

    return {
      ImportDeclaration: (node) => check(node.source, node.source.value),
      ExportNamedDeclaration: (node) => node.source && check(node.source, node.source.value),
      ExportAllDeclaration: (node) => check(node.source, node.source.value),
      ImportExpression: (node) => node.source.type === "Literal" && check(node.source, node.source.value),
      CallExpression: (node) => {
        const callee = node.callee;
        const isViMock =
          callee.type === "MemberExpression" &&
          callee.object.type === "Identifier" &&
          callee.object.name === "vi" &&
          callee.property.type === "Identifier" &&
          (callee.property.name === "mock" || callee.property.name === "doMock");
        const first = node.arguments[0];
        if (isViMock && first && first.type === "Literal") {
          check(first, first.value);
        }
      }
    };
  }
};

export default { rules: { "package-boundary": rule } };
