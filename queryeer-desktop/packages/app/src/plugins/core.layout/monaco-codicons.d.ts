// Monaco's codicon table, which its package exports without type declarations (package.json "./*": "./esm/vs/*.js")

declare module "monaco-editor/base/common/codicons.js" {
  export const Codicon: Record<string, { id: string }>;
}

declare module "monaco-editor/base/common/codiconsUtil.js" {
  /** Each codicon's id and its character in the codicon font, once codicons.js is loaded. */
  export function getCodiconFontCharacters(): Record<string, number>;
}
