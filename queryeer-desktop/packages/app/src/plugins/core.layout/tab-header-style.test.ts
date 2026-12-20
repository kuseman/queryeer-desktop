import { describe, expect, it, vi } from "vitest";
import type { TabHeaderStyleContext, TabHeaderStyleContribution } from "@queryeer/api/extensions/LayoutExtension";
import type { FileEntity } from "@queryeer/api/files/FileEntity";
import { composeTabHeaderStyle, orderTabHeaderStyles, tabElementStyle } from "./tab-header-style";

const context: TabHeaderStyleContext = {
  file: { fileId: "f1", mimeType: "application/sql" } as FileEntity,
  isActive: false,
  hasCapability: () => false
};

function accent(id: string, color: string, order?: number): TabHeaderStyleContribution {
  return { id, order, render: () => ({ accentColor: color }) };
}

/** A style from before 0.28: the host's class and CSS variable. */
function legacyAccent(id: string, color: string, order?: number): TabHeaderStyleContribution {
  return {
    id,
    order,
    render: () => ({ className: "tab-accent", style: { "--tab-accent-color": color } as React.CSSProperties })
  };
}

describe("composeTabHeaderStyle", () => {
  it("lets the later contribution's accent win, in order", () => {
    // Registered out of order: the engine's connection colour (60) beats the MIME type's (50)
    const ordered = orderTabHeaderStyles([accent("engine", "#ff0000", 60), accent("mime", "#00ff00", 50)]);

    expect(ordered.map((c) => c.id)).toEqual(["mime", "engine"]);
    expect(composeTabHeaderStyle(ordered, context).accentColor).toBe("#ff0000");
  });

  it("reads an accent set the pre-0.28 way, through the CSS variable", () => {
    expect(composeTabHeaderStyle([legacyAccent("old", "#123456")], context).accentColor).toBe("#123456");
    // Mixed: the later one wins, however each sets it
    expect(composeTabHeaderStyle([accent("mime", "#00ff00", 50), legacyAccent("old", "#123456", 60)], context).accentColor)
      .toBe("#123456");
    expect(composeTabHeaderStyle([legacyAccent("old", "#123456", 50), accent("new", "#00ff00", 60)], context).accentColor)
      .toBe("#00ff00");
  });

  it("skips contributions that render nothing", () => {
    const ordered = orderTabHeaderStyles([accent("mime", "#00ff00", 50), { id: "none", order: 60, render: () => null }]);

    expect(composeTabHeaderStyle(ordered, context).accentColor).toBe("#00ff00");
  });

  it("has no accent without contributions, or with an empty colour", () => {
    expect(composeTabHeaderStyle([], context).accentColor).toBeUndefined();
    expect(composeTabHeaderStyle([accent("empty", "")], context).accentColor).toBeUndefined();
  });

  it("skips a contribution that throws, keeps the others, and logs it once", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const failing: TabHeaderStyleContribution = {
      id: "test.failing",
      order: 60,
      render: () => {
        throw new Error("boom");
      }
    };
    const ordered = orderTabHeaderStyles([failing, accent("mime", "#00ff00", 50)]);

    expect(composeTabHeaderStyle(ordered, context).accentColor).toBe("#00ff00");
    composeTabHeaderStyle(ordered, context);
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });

  it("keeps the last status icon and icon, and joins the class names", () => {
    const first = () => null;
    const second = () => null;
    const composed = composeTabHeaderStyle(
      [
        { id: "a", render: () => ({ className: "a", indicatorClassName: "ia", statusIcon: first, icon: first }) },
        { id: "b", render: () => ({ className: "b", statusIcon: second }) }
      ],
      context
    );

    expect(composed.className).toBe("a b");
    expect(composed.indicatorClassName).toBe("ia");
    expect(composed.statusIcon).toBe(second);
    expect(composed.icon).toBe(first);
  });
});

describe("tabElementStyle", () => {
  it("draws the accent with the host's class and variable", () => {
    const element = tabElementStyle(composeTabHeaderStyle([accent("mime", "#00ff00")], context));

    expect(element.className).toBe("tab-accent");
    expect((element.style as Record<string, unknown>)["--tab-accent-color"]).toBe("#00ff00");
  });

  it("doesn't repeat the class for a pre-0.28 style, and leaves a tab without accent alone", () => {
    expect(tabElementStyle(composeTabHeaderStyle([legacyAccent("old", "#123456")], context)).className).toBe("tab-accent");
    expect(tabElementStyle(composeTabHeaderStyle([{ id: "c", render: () => ({ className: "x" }) }], context)))
      .toEqual({ className: "x", style: {} });
  });
});
