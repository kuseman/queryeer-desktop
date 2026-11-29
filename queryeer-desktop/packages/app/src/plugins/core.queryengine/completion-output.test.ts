import { describe, expect, it } from "vitest";
import { showsMessagesAfterCompletion } from "./completion-output";

describe("showsMessagesAfterCompletion", () => {
  const base = {
    fetchedRowCount: 0,
    messages: [{ severity: "warning" as const }],
    targetPrimaryId: "table",
    excludedPrimaryIds: ["text", "file"],
    userPickedOutput: false
  };

  it("brings a warning or error forward when no rows came back", () => {
    expect(showsMessagesAfterCompletion(base)).toBe(true);
    expect(showsMessagesAfterCompletion({ ...base, messages: [{ severity: "info" }, { severity: "error" }] })).toBe(true);
  });

  it("leaves the output as it is otherwise", () => {
    expect(showsMessagesAfterCompletion({ ...base, fetchedRowCount: 1 })).toBe(false);
    expect(showsMessagesAfterCompletion({ ...base, messages: [{ severity: "info" }] })).toBe(false);
    expect(showsMessagesAfterCompletion({ ...base, messages: [] })).toBe(false);
    expect(showsMessagesAfterCompletion({ ...base, userPickedOutput: true })).toBe(false);
    expect(showsMessagesAfterCompletion({ ...base, targetPrimaryId: "file" })).toBe(false);
    expect(showsMessagesAfterCompletion({ ...base, targetPrimaryId: "text" })).toBe(false);
  });
});
