import { expect, test } from "vitest";
import { CHECK_ENDINGS } from "@steelman/shared";
import type { AccountJobs, CheckSummary, JobView, SharedEnding } from "@steelman/shared";
import { checkRefusal, sourceSentence, verdictSentence } from "../src/board/check-words.ts";
import { ENDING_WORDS } from "../src/ending-words.ts";
import { createJobStore } from "../src/jobs/store.ts";
import { outcomeSentence } from "../src/jobs/words.ts";

// What a person reads when a check gave no verdict, and when one can't be asked
// for again (K-02, K-04; the builder's decision of December 21).

const sentence = /^[A-Z“][^]*[.]$/;

test("K-02, K-04: a start refused because nothing has changed says so in one sentence", () => {
  const said = checkRefusal({ status: "refused", reason: "nothing_changed" });
  expect(said).toBe("AI couldn’t judge any source, and nothing has changed since that check.");
  expect(said).toMatch(sentence);
});

test("K-02, K-04: a start refused because the hour isn't over says when it can be asked again", () => {
  const said = checkRefusal({ status: "refused", reason: "too_soon" });
  expect(said).toBe("You can check this wording again an hour after its last check.");
  expect(said).toMatch(sentence);
});

test("K-02: the page counts the hour by the service's clock, whatever the browser's says", async () => {
  // The browser's clock is a day ahead of the service's.
  let browser = Date.parse("2026-12-22T12:00:00.000Z");
  const list = { running: [], ended: [], canTest: false, testPrice: 1, balance: 3, now: "2026-12-21T12:00:00.000Z" } satisfies AccountJobs;
  let answer: AccountJobs | null = list;
  const store = createJobStore({ read: async () => answer, schedule: () => () => {}, clock: () => browser });
  expect(store.now()).toBeNull();
  await store.refresh();
  expect(store.now()).toEqual(new Date("2026-12-21T12:00:00.000Z"));
  browser += 61 * 60_000;
  expect(store.now()).toEqual(new Date("2026-12-21T13:01:00.000Z"));
  // A list that couldn't be read keeps the last one's time.
  answer = null;
  await store.refresh();
  expect(store.now()).toEqual(new Date("2026-12-21T13:01:00.000Z"));
});

const summary = (why?: SharedEnding): CheckSummary => ({ verdict: "unread", at: "2026-12-21T12:00:00.000Z", sourcesGiven: why?.sources ?? 2, sourcesUnread: 1, outOfDate: false, askAgain: null, ...(why ? { why } : {}) });
const ended = (why?: SharedEnding): JobView => ({
  job: "j1",
  kind: "check",
  board: "b1",
  revision: { version: "v1", rev: 1 },
  state: "failed",
  step: null,
  endedReason: "read_nothing",
  price: 1,
  createdAt: "2026-12-21T12:00:00.000Z",
  endedAt: "2026-12-21T12:00:30.000Z",
  ...(why ? { why } : {}),
});

test("K-02, K-04: when every source ended for one cause, the progress card and the robot say it, for one source and for several", () => {
  expect(outcomeSentence(ended({ ending: "blocked", sources: 1 }))).toBe("The site turned AI’s reader away, so your credit came back.");
  expect(verdictSentence(summary({ ending: "blocked", sources: 1 }))).toBe("The site turned AI’s reader away, so the check cost nothing.");
  expect(outcomeSentence(ended({ ending: "blocked", sources: 3 }))).toBe("Every source’s site turned AI’s reader away, so your credit came back.");
  expect(verdictSentence(summary({ ending: "dead_link", sources: 2 }))).toBe("Every source’s link is dead, so the check cost nothing.");
});

test("K-02, K-04: when the causes differ, or the page doesn't know the word, both say AI couldn't judge any source", () => {
  for (const why of [undefined, { ending: "something_new", sources: 1 }, { ending: "toString", sources: 1 }]) {
    expect(outcomeSentence(ended(why))).toBe("AI couldn’t judge any source, so your credit came back.");
    expect(verdictSentence(summary(why))).toBe("AI couldn’t judge any source, so the check cost nothing.");
  }
});

test("K-02: every cause makes whole sentences on the card, on the robot, and in the panel", () => {
  for (const ending of Object.keys(ENDING_WORDS)) {
    for (const sources of [1, 2]) {
      for (const said of [outcomeSentence(ended({ ending, sources })), verdictSentence(summary({ ending, sources }))]) {
        expect(said, ending).toMatch(sentence);
        expect(said.match(/, so /g), ending).toHaveLength(1);
      }
    }
    const outcomes = ["dead_link", "unavailable", "not_enough", "quote_dropped"] as const;
    const outcome = outcomes.find((each) => each === ending);
    expect(outcome ? sourceSentence(outcome, null) : sourceSentence("not_read", ending), ending).toContain(ENDING_WORDS[ending]!.inPanel);
  }
});

test("K-02: every reason has its words, except the one that no saved check can hold", () => {
  expect(Object.keys(CHECK_ENDINGS).filter((ending) => !Object.hasOwn(ENDING_WORDS, ending))).toEqual(["steelman_deleted"]);
  expect(Object.keys(ENDING_WORDS).filter((ending) => !Object.hasOwn(CHECK_ENDINGS, ending))).toEqual([]);
});
