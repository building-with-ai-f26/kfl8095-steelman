// The row draft's words on the board after December 15 (M4f-9, K-03, K-01):
// the robot's hint on the form says the draft searches, with no price (Start
// shows it), and the AI mark's hover gains one sentence on the search for a
// draft that searched. A draft from before M4f-8 keeps the hover it had.

import { expect, test } from "vitest";
import type { VersionAi } from "@steelman/shared";
import { aiHint } from "../src/board/ai-words.ts";
import { draftAbout } from "../src/board/draft-words.ts";

const WHOLE = /^[A-Z][^.?!]*[a-z]\.$/;
const ai = (counts: VersionAi["counts"]): VersionAi => ({ kind: "wording_draft", model: "Gemini 4 Hydrogen", at: "2026-12-15T12:00:00.000Z", counts });

test("M4f-9, K-03: the hint is one whole sentence with no price in it", () => {
  expect(draftAbout()).toBe("AI reads this row and its sources, searches the web for more, and writes a clearer wording of the same idea.");
  expect(draftAbout()).toMatch(WHOLE);
  expect(draftAbout()).not.toMatch(/credit|\d/);
});

const searchSentence = (counts: VersionAi["counts"]) => aiHint("lin_zhao", ai(counts)).split(/(?<=\.) /).find((one) => one.startsWith("It searched"));

test("M4f-9, K-01: the hover's search sentence is whole for one page and many, for one kept source and many, and for none", () => {
  const base = { wordings: 1, sources: 1, sourcesRead: 1, searches: 1 };
  const cases: [Partial<VersionAi["counts"]>, string][] = [
    [{ newPagesRead: 3, citationsKept: 1 }, "It searched the web, read 3 pages, and added the 1 that its evidence check found to support this wording."],
    [{ newPagesRead: 3, citationsKept: 2 }, "It searched the web, read 3 pages, and added the 2 that its evidence check found to support this wording."],
    [{ newPagesRead: 1, citationsKept: 1 }, "It searched the web, read 1 page, and added the 1 that its evidence check found to support this wording."],
    [{ newPagesRead: 3, citationsKept: 0 }, "It searched the web and read 3 pages, but its evidence check found none that supports this wording."],
    [{ newPagesRead: 1, citationsKept: 0 }, "It searched the web and read 1 page, but its evidence check found none that supports this wording."],
    [{ newPagesRead: 0, citationsKept: 0 }, "It searched the web and found no page it could read."],
  ];
  for (const [counts, sentence] of cases) {
    expect(searchSentence({ ...base, ...counts } as VersionAi["counts"])).toBe(sentence);
    expect(sentence).toMatch(WHOLE);
  }
  // It comes after the sentence on what it read, and before the caution.
  const hint = aiHint("lin_zhao", ai({ ...base, newPagesRead: 3, citationsKept: 1 }));
  expect(hint.indexOf("read the only wording")).toBeLessThan(hint.indexOf("It searched"));
  expect(hint.indexOf("It searched")).toBeLessThan(hint.indexOf("AI can be wrong"));
});

test("M4f-9, K-01: a draft with no search counts gets the hover it had", () => {
  const before = aiHint("lin_zhao", ai({ wordings: 1, sources: 1, sourcesRead: 1 }));
  expect(before).not.toContain("searched");
  expect(before).toBe("On Dec 15, 2026, lin_zhao asked AI to write this. Gemini 4 Hydrogen read the only wording in this row and the source it cites. AI can be wrong, so read the sources before you vote.");
});
