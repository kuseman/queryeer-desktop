import type { OutputSeverity } from "@queryeer/api/backend/Types";

/**
 * Whether a query that completed should bring its messages (the Text output) to the front: it returned no rows and
 * the engine said something worth reading, a warning or an error, e.g. that the collection it read doesn't exist.
 * Otherwise the grid stays in front, saying only "No rows returned". Rows win: a warning next to real results doesn't
 * hide them. Nothing changes when the user picked an output during the run, or when the rows went to the Text or
 * File output anyway.
 */
export function showsMessagesAfterCompletion(input: {
  fetchedRowCount: number;
  messages: ReadonlyArray<{ severity: OutputSeverity }>;
  /** The output the rows were sent to */
  targetPrimaryId: string;
  /** Text and File outputs, where the messages are already in front or the rows went to a file */
  excludedPrimaryIds: readonly string[];
  /** The user selected another output tab while the query ran */
  userPickedOutput: boolean;
}): boolean {
  return input.fetchedRowCount === 0
    && !input.userPickedOutput
    && !input.excludedPrimaryIds.includes(input.targetPrimaryId)
    && input.messages.some((message) => message.severity === "warning" || message.severity === "error");
}
