import { describe, expect, it } from "vitest";
import { CODICON_GLYPHS_STYLE_ID, codiconGlyphRules, installCodiconGlyphs } from "./codicon-glyphs";

describe("codicon glyphs", () => {
  it("writes a rule per codicon with its font character", () => {
    expect(codiconGlyphRules({ file: 0xea7b, "go-to-file": 0xea94, "bad id": 1 })).toBe(
      '.codicon-file::before { content: "\\ea7b"; }\n.codicon-go-to-file::before { content: "\\ea94"; }'
    );
  });

  it("installs Monaco's codicons once, including the welcome page's", () => {
    installCodiconGlyphs();
    installCodiconGlyphs();
    const styles = document.querySelectorAll(`#${CODICON_GLYPHS_STYLE_ID}`);
    expect(styles).toHaveLength(1);
    for (const id of ["file", "go-to-file", "folder-opened", "database", "extensions", "arrow-circle-up", "sparkle", "keyboard", "book", "info"]) {
      expect(styles[0].textContent).toContain(`.codicon-${id}::before`);
    }
  });
});
