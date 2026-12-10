import type { Disposable } from "../editor/EditorApi.js";

export type ExpressionMode = "when" | "template" | "value";

export type ExpressionRuntimeOptions = {
  timeoutMs?: number;
  mode?: ExpressionMode;
  source?: string;
};

export type ExpressionRuntimeErrorKind = "parse" | "runtime" | "timeout" | "cancelled";

export class ExpressionRuntimeError extends Error {
  readonly kind: ExpressionRuntimeErrorKind;
  readonly expression: string;
  readonly source?: string;
  readonly causeValue?: unknown;

  constructor(params: {
    kind: ExpressionRuntimeErrorKind;
    message: string;
    expression: string;
    source?: string;
    cause?: unknown;
  }) {
    super(params.message);
    this.kind = params.kind;
    this.expression = params.expression;
    this.source = params.source;
    this.causeValue = params.cause;
  }
}

export type ExpressionRuntime = {
  evaluateBoolean(
    expression: string,
    context: Record<string, unknown>,
    options?: ExpressionRuntimeOptions
  ): Promise<boolean>;
  evaluateValue<T = unknown>(
    expression: string,
    context: Record<string, unknown>,
    options?: ExpressionRuntimeOptions
  ): Promise<T>;
  renderTemplate(
    template: string,
    context: Record<string, unknown>,
    options?: ExpressionRuntimeOptions
  ): Promise<string>;
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type ExpressionFunction = (...args: any[]) => unknown;

export type ExpressionFunctionMeta = {
  signature: string;
  description: string;
  examples?: string[];
  since?: string;
  deprecated?: boolean;
};

export type RegisteredExpressionFunction = {
  fqName: string;
  fn: ExpressionFunction;
  meta?: ExpressionFunctionMeta;
};

/**
 * `context.expressions`: functions for the expressions in templates and when-expressions, called as
 * `fn.<namespace>.<name>(...)`, e.g. `fn.sqlserver.identifier(node.name)`. Since 0.24.
 */
export type ExpressionFunctionRegistry = {
  /**
   * Adds `functions` as `fn.<namespace>.<name>`. Namespaces and names are JavaScript identifiers. Expressions run in
   * Queryeer's main process, which gets each function as its source text: a function may use only its arguments and
   * JavaScript's built-ins, not imports, variables or other functions of the plugin. Throws, adding none of them, when
   * a name is invalid or `fn.<namespace>.<name>` is already registered. Disposing removes them.
   */
  registerNamespace: (
    namespace: string,
    functions: Record<string, ExpressionFunction>,
    metadata?: Record<string, ExpressionFunctionMeta>
  ) => Disposable;
  /**
   * Evaluates a when-expression against the command context (`commands.getContext()`), with `values` added over it,
   * e.g. to decide whether a context menu item applies. Synchronous, for menus that decide at once; it blocks briefly,
   * so don't call it in a loop over many items. True for a blank expression, as for an item without `when`; false when
   * it fails or times out, and the failure is logged. Since 0.27.
   */
  evaluateWhen: (expression: string, values?: Record<string, unknown>) => boolean;
  /**
   * Renders a template, e.g. `select * from ${node.name}`, against the command context with `values` added over it.
   * Rejects with an `Error` whose message says why when it fails. Since 0.27.
   */
  renderTemplate: (template: string, values?: Record<string, unknown>) => Promise<string>;
};
