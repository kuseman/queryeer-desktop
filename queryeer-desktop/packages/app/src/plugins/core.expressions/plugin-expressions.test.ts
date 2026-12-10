import { beforeEach, describe, expect, it, vi } from "vitest";
import { createContextChain } from "../core.commands/context-chain";
import { setCommandContextChain } from "../core.commands/command-context-accessor";
import { ContextPriority } from "../core.commands/context-priority";
import { createPluginExpressions } from "./plugin-expressions";

const runtime = vi.hoisted(() => ({
  evaluateBooleanSync: vi.fn((_expression: string, _context: Record<string, unknown>, _options?: unknown): boolean => true),
  renderTemplate: vi.fn(async (_template: string, _context: Record<string, unknown>, _options?: unknown) => "rendered")
}));

vi.mock("./runtime", () => ({
  getExpressionRuntime: () => runtime
}));

describe("context.expressions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    const chain = createContextChain();
    chain.register({ id: "file", priority: ContextPriority.ACTIVE_FILE, context: { activeFileId: "file-1", node: "chain's" } });
    setCommandContextChain(chain);
  });

  it("evaluates a when-expression against the command context, with the given values over it", () => {
    const expressions = createPluginExpressions();

    expect(expressions.evaluateWhen("node.kind == 'table'", { node: { kind: "table" } })).toBe(true);

    const [expression, context, options] = runtime.evaluateBooleanSync.mock.calls[0];
    expect(expression).toBe("node.kind == 'table'");
    expect(context).toEqual({ activeFileId: "file-1", node: { kind: "table" } });
    expect(options).toMatchObject({ mode: "when" });
  });

  it("is true for a blank expression without evaluating, and false when evaluation fails", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const expressions = createPluginExpressions();

    expect(expressions.evaluateWhen("  ")).toBe(true);
    expect(runtime.evaluateBooleanSync).not.toHaveBeenCalled();

    runtime.evaluateBooleanSync.mockImplementationOnce(() => {
      throw new Error("parse error");
    });
    expect(expressions.evaluateWhen("node.")).toBe(false);
    expect(error).toHaveBeenCalledTimes(1);
    // The same broken expression again: false, and not logged again
    runtime.evaluateBooleanSync.mockImplementationOnce(() => {
      throw new Error("parse error");
    });
    expect(expressions.evaluateWhen("node.")).toBe(false);
    expect(error).toHaveBeenCalledTimes(1);
    error.mockRestore();
  });

  it("renders a template against the command context, with the given values over it", async () => {
    const expressions = createPluginExpressions();

    await expect(expressions.renderTemplate("select ${node}", { extra: 1 })).resolves.toBe("rendered");

    const [template, context, options] = runtime.renderTemplate.mock.calls[0];
    expect(template).toBe("select ${node}");
    expect(context).toEqual({ activeFileId: "file-1", node: "chain's", extra: 1 });
    expect(options).toMatchObject({ mode: "template" });
  });
});
