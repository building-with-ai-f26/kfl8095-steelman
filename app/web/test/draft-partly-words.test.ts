// What a person reads once a draft with Search on attaches pages that only
// partly support its wording, and posts nothing without a source (K-01, K-02,
// K-03, K-04; the builder's decision of December 17). Each is a whole plain
// sentence (AGENTS.md rule 13).

import { expect, test } from "vitest";
import type { CheckSummary, JobView, VersionAi } from "@steelman/shared";
import { aiHint } from "../src/board/ai-words.ts";
import { firstSourcesSentence, verdictSentence } from "../src/board/check-words.ts";
import { outcomeSentence, refundNote } from "../src/jobs/words.ts";

const WHOLE = /^[A-Z][^.?!]*[a-z]\.$/;
const hintOf = (kind: string, counts: Partial<VersionAi["counts"]>) => aiHint("lin_zhao", { kind, model: "Gemini 4 Hydrogen", at: "2026-12-17T12:00:00.000Z", counts: { wordings: 1, sources: 0, sourcesRead: 0, searches: 1, citations: 3, newPagesRead: 3, ...counts } }).split(/(?<=\.) (?=[A-Z])/);

test("K-01, K-03: a row draft's hover says how many of the pages it added support the wording only partly", () => {
  for (const [counts, said] of [
    [{ citationsKept: 1, citationsPartly: 1 }, "It searched the web, read 3 pages, and added the 1 that its evidence check found to partly support this wording."],
    [{ citationsKept: 2, citationsPartly: 2 }, "It searched the web, read 3 pages, and added the 2 that its evidence check found to partly support this wording."],
    [{ citationsKept: 2, citationsPartly: 1 }, "It searched the web, read 3 pages, and added the 2 that its evidence check found to support this wording, and 1 of them supports it only partly."],
    [{ citationsKept: 2 }, "It searched the web, read 3 pages, and added the 2 that its evidence check found to support this wording."],
  ] as const) {
    const sentences = hintOf("wording_draft", counts);
    expect(sentences).toContain(said);
    expect(said).toMatch(WHOLE);
    // A wording with sources says to read them.
    expect(sentences.at(-1)).toBe("AI can be wrong, so read the sources before you vote.");
  }
});

test("K-01, K-03: a side draft's hover says it too", () => {
  expect(hintOf("argument_draft", { citationsKept: 3, citationsPartly: 2 })).toContain("Gemini 4 Hydrogen searched the web, read 3 pages, and cites the 3 that its evidence check found to support this wording, and 2 of them support it only partly.");
  expect(hintOf("argument_draft", { citationsKept: 1 })).toContain("Gemini 4 Hydrogen searched the web, read 3 pages, and cites the 1 that its evidence check found to support this wording.");
});

test("K-03, K-04: a draft that found no source to attach says so, on the card and beside the credits that came back", () => {
  const job = (kind: string): JobView => ({ job: "j", kind, board: "b", revision: null, state: "failed", step: null, endedReason: "no_citation", price: 6, createdAt: "2026-12-17T12:00:00.000Z", endedAt: "2026-12-17T12:01:00.000Z" });
  expect(outcomeSentence(job("wording_draft"))).toBe("AI found no source that supports a clearer wording, so it posted none, and your 6 credits came back.");
  expect(refundNote("no_citation", "wording_draft")).toBe("AI found no source that supports a clearer wording, so it posted none.");
  expect(refundNote("no_citation", "argument_draft")).toBe("AI found no source that supports a new argument, so it wrote none.");
  for (const said of [outcomeSentence(job("wording_draft")), refundNote("no_citation", "wording_draft"), refundNote("no_citation", "argument_draft")]) expect(said).toMatch(WHOLE);
});

test("K-02, K-03: a check that read only the pages a draft added says how many of the wording's sources it read", () => {
  const check = (over: Partial<CheckSummary> = {}): CheckSummary => ({ verdict: "supports", outOfDate: false, sourcesGiven: 1, sourcesUnread: 0, at: "2026-12-17T12:00:00.000Z", ...over }) as CheckSummary;
  expect(verdictSentence(check(), 3)).toBe("AI says the sources support this wording. AI checked 1 of this wording’s 3 sources.");
  expect(verdictSentence(check({ verdict: "partly", sourcesGiven: 3 }), 3)).toBe("AI says the sources partly support this wording.");
  expect(verdictSentence(check({ outOfDate: true }), 3)).toBe("The wording or its sources changed after this check, so it’s out of date.");
  expect(firstSourcesSentence(1, 3)).toBe("AI checked 1 of this wording’s 3 sources.");
  // A person's check reads the first 10.
  expect(firstSourcesSentence(10, 12)).toBe("AI checked the first 10 of this wording’s 12 sources.");
});
