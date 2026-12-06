import { describe, expect, it } from "vitest";

import { toDocumentation } from "./sql-completion-language";

describe("toDocumentation", () => {
  it("passes plain documentation as a string", () => {
    expect(toDocumentation({ label: "orders", kind: "table", documentation: "The orders" })).toBe("The orders");
  });

  it("renders markdown documentation as an untrusted markdown string", () => {
    expect(toDocumentation({ label: "unpivot", kind: "option", documentation: "**unpivot**", documentationFormat: "markdown" }))
      .toEqual({ value: "**unpivot**", isTrusted: false });
  });

  it("has no documentation when there is none", () => {
    expect(toDocumentation({ label: "x", kind: "value" })).toBeUndefined();
    expect(toDocumentation({ label: "x", kind: "value", documentation: "", documentationFormat: "markdown" })).toBeUndefined();
  });
});
