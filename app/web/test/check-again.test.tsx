import { expect, test } from "vitest";
import type { AccountJobs } from "@steelman/shared";
import { checkRefusal } from "../src/board/check-words.ts";
import { createJobStore } from "../src/jobs/store.ts";

// What a person reads when a check can't be asked for again (K-02, K-04; the
// builder's decision of December 21).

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
