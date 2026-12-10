import type { ExpressionFunctionRegistry } from "@queryeer/api/expressions/ExpressionRuntime";
import { getCommandContext } from "../core.commands/command-context-accessor";
import { getExpressionRuntime } from "./runtime";

/** Failing when-expressions already logged: a broken one is evaluated each time its menu opens. */
const loggedFailures = new Set<string>();
const MAX_LOGGED_FAILURES = 200;

/** `context.expressions`: plugins' functions, and evaluation against the command context. */
export function createPluginExpressions(): ExpressionFunctionRegistry {
  const contextWith = (values?: Record<string, unknown>) => ({ ...getCommandContext(), ...(values ?? {}) });
  return {
    registerNamespace: (namespace, functions, metadata) =>
      getExpressionRuntime().getFunctionRegistry().registerNamespace(namespace, functions, metadata),
    evaluateWhen: (expression, values) => {
      if (!expression.trim()) {
        return true;
      }
      try {
        return getExpressionRuntime().evaluateBooleanSync(expression, contextWith(values), { mode: "when", source: "plugin:when" });
      } catch (error) {
        if (!loggedFailures.has(expression)) {
          if (loggedFailures.size >= MAX_LOGGED_FAILURES) {
            loggedFailures.clear();
          }
          loggedFailures.add(expression);
          console.error(`[ExpressionRuntime][plugin] when failed (logged once) :: ${expression}`, error);
        }
        return false;
      }
    },
    renderTemplate: (template, values) =>
      getExpressionRuntime().renderTemplate(template, contextWith(values), { mode: "template", source: "plugin:template" })
  };
}
