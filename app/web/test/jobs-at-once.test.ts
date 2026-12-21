import { expect, test } from "vitest";
import { checkRefusal } from "../src/board/check-words.ts";
import { draftRefusal, sideDraftRefusal } from "../src/board/draft-words.ts";
import { refusalSentence } from "../src/jobs/words.ts";

// What a person reads, and a screen reader says, when they already have 3 AI
// jobs queued or running (K-04; the builder's decision of December 21). Each
// place a job starts from writes the same sentences to its status line.

const SAID = "You can have 3 AI jobs running at once. Try again when one finishes.";
const answer = { status: "refused", reason: "running_limit", limit: 3 } as const;

test("K-04, K-02, K-03: a start past the limit on jobs at once says the same two sentences for a check, both drafts, and the test job", () => {
  expect(refusalSentence(answer)).toBe(SAID);
  expect(checkRefusal(answer)).toBe(SAID);
  expect(draftRefusal(answer, 6)).toBe(SAID);
  expect(sideDraftRefusal(answer, 10)).toBe(SAID);
});

test("K-04: the number is the service's own, so the page never says a limit the service doesn't have", () => {
  expect(refusalSentence({ ...answer, limit: 5 })).toBe("You can have 5 AI jobs running at once. Try again when one finishes.");
});
