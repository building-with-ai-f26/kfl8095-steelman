// The AI mark on an argument AI wrote (M4g-5, K-01): an argument draft records
// the pages it read as `pagesRead` (runner/argument-draft.ts), and the mark
// carries them as the new pages it read, so the hover can say how many.

import { expect, test } from "vitest";
import { aiMarkOf } from "../src/ai-mark.ts";

test("M4g-5, K-01: an argument draft's mark gives its searches, the pages it read, and the citations it kept", () => {
  const counts = { searches: 1, pagesFound: 6, pagesRead: 5, pagesLeftOut: 0, citations: 3, citationsKept: 2 };
  expect(aiMarkOf({ kind: "argument_draft", model: "anthropic/claude-haiku-5.5", createdAt: new Date("2026-12-12T12:00:00Z"), counts }).counts).toEqual({ wordings: 0, sources: 0, sourcesRead: 0, searches: 1, newPagesRead: 5, citations: 3, citationsKept: 2 });
});
