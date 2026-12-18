import { describe, expect, it, vi } from "vitest";
import { registerJdbcDialect, getJdbcDialect, subscribeJdbcDialects, createJdbcDialectRegistry, jdbcDialectQueryPlanCompare, jdbcDialectSupportsQueryPlan } from "./jdbc-dialect-registry";

describe("jdbc-dialect-registry", () => {

  it("returns undefined for unregistered dialect", () => {
    expect(getJdbcDialect("nonexistent")).toBeUndefined();
  });

  it("stores and retrieves a dialect contribution", () => {
    const contribution = { dialectId: "testdialect" };
    registerJdbcDialect(contribution);
    expect(getJdbcDialect("testdialect")).toBe(contribution);
  });

  it("overwrites existing registration for the same dialectId", () => {
    registerJdbcDialect({ dialectId: "dup" });
    const updated = { dialectId: "dup", ConnectionForm: (() => null) as unknown as import("./jdbc-dialect-registry").JdbcDialectContribution["ConnectionForm"] };
    registerJdbcDialect(updated);
    expect(getJdbcDialect("dup")).toBe(updated);
  });

  it("stores multiple dialects independently", () => {
    const a = { dialectId: "dialect-a" };
    const b = { dialectId: "dialect-b" };
    registerJdbcDialect(a);
    registerJdbcDialect(b);
    expect(getJdbcDialect("dialect-a")).toBe(a);
    expect(getJdbcDialect("dialect-b")).toBe(b);
  });

  it("supports query plans for a dialect that opts in", () => {
    registerJdbcDialect({ dialectId: "plan-dialect", supportsQueryPlan: true });
    registerJdbcDialect({ dialectId: "non-plan-dialect" });

    expect(jdbcDialectSupportsQueryPlan("plan-dialect")).toBe(true);
    expect(jdbcDialectSupportsQueryPlan(" plan-dialect ")).toBe(true);
    expect(jdbcDialectSupportsQueryPlan("non-plan-dialect")).toBe(false);
    expect(jdbcDialectSupportsQueryPlan("unregistered")).toBe(false);
    expect(jdbcDialectSupportsQueryPlan(undefined)).toBe(false);
  });

  it("gives a dialect's query plan compare support", () => {
    const queryPlanCompare = { matchKey: () => "key" };
    registerJdbcDialect({ dialectId: "compare-dialect", supportsQueryPlan: true, queryPlanCompare });
    expect(jdbcDialectQueryPlanCompare("compare-dialect")).toBe(queryPlanCompare);
    expect(jdbcDialectQueryPlanCompare("plan-dialect")).toBeUndefined();
    expect(jdbcDialectQueryPlanCompare(undefined)).toBeUndefined();
  });

  it("removes a dialect and its query-plan support when disposed", () => {
    const registration = createJdbcDialectRegistry().registerDialect({ dialectId: "disposable", supportsQueryPlan: true });

    registration.dispose();

    expect(getJdbcDialect("disposable")).toBeUndefined();
    expect(jdbcDialectSupportsQueryPlan("disposable")).toBe(false);
  });

  it("drops query-plan support when a dialect is registered again without it", () => {
    registerJdbcDialect({ dialectId: "replanned", supportsQueryPlan: true });
    registerJdbcDialect({ dialectId: "replanned" });

    expect(jdbcDialectSupportsQueryPlan("replanned")).toBe(false);
  });

  it("disposing a replaced registration leaves the newer one", () => {
    const first = registerJdbcDialect({ dialectId: "replaced" });
    const second = { dialectId: "replaced" };
    registerJdbcDialect(second);

    first.dispose();

    expect(getJdbcDialect("replaced")).toBe(second);
  });

  it("notifies subscribers when dialects change", () => {
    const listener = vi.fn();
    const unsubscribe = subscribeJdbcDialects(listener);

    const registration = registerJdbcDialect({ dialectId: "notified" });
    registration.dispose();
    unsubscribe();
    registerJdbcDialect({ dialectId: "after-unsubscribe" });

    expect(listener).toHaveBeenCalledTimes(2);
  });
});
