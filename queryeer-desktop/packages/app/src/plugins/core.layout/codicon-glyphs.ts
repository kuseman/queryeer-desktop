// Loads Monaco's codicon table, which registers every codicon's character
import "monaco-editor/base/common/codicons.js";
import { getCodiconFontCharacters } from "monaco-editor/base/common/codiconsUtil.js";

export const CODICON_GLYPHS_STYLE_ID = "queryeer-codicon-glyphs";

/** A `.codicon-<id>::before` rule for each codicon, with its character in the codicon font. */
export function codiconGlyphRules(characters: Readonly<Record<string, number>>): string {
  return Object.entries(characters)
    .filter(([id, character]) => /^[a-z0-9-]+$/.test(id) && Number.isInteger(character))
    .map(([id, character]) => `.codicon-${id}::before { content: "\\${character.toString(16)}"; }`)
    .join("\n");
}

/**
 * Writes the codicon glyphs once, so `<span class="codicon codicon-file">` shows its icon anywhere. Monaco's codicon.css
 * loads only the font; Monaco writes the glyphs when it creates its first editor, so the welcome page and other views
 * shown before one would have blank icons.
 */
export function installCodiconGlyphs(doc: Document = document): void {
  if (doc.getElementById(CODICON_GLYPHS_STYLE_ID)) {
    return;
  }
  const style = doc.createElement("style");
  style.id = CODICON_GLYPHS_STYLE_ID;
  style.textContent = codiconGlyphRules(getCodiconFontCharacters());
  doc.head.append(style);
}
