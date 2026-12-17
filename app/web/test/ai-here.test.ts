import { expect, test } from "vitest";
import type { PublicConfig } from "@steelman/shared";
import { ASK_AGAIN_MS, aiHereFrom, askUntilAnswered, settled } from "../src/ai-here.ts";

// Asking the service which AI it can start (K-04, Dec 17), after the second
// reader's finding: one failed or late answer hid AI for the life of the page,
// on staging too. A failed answer is asked again, a few times, with a wait
// that doubles; an answer that comes late and says AI is on still turns it on;
// and nothing turns AI off once it shows, so a page where AI is off never
// shows it and then hides it.

const ON = aiHereFrom({ checks: true, drafts: true });
const OFF = aiHereFrom(undefined);

/** A schedule whose waits run when the test says, with what each waited. */
function clock() {
  const waiting: { run: () => void; ms: number }[] = [];
  return {
    waits: () => waiting.map((one) => one.ms),
    schedule: (run: () => void, ms: number) => {
      const one = { run, ms };
      waiting.push(one);
      return () => void waiting.splice(waiting.indexOf(one), 1);
    },
    next: async () => {
      waiting.shift()!.run();
      await new Promise((done) => setTimeout(done, 0));
    },
  };
}

test("K-04: a failed answer is asked again after 1, 2, 4, and 8 seconds, and the first that comes is taken", async () => {
  const time = clock();
  const answers: (PublicConfig | null)[] = [null, null, null, { analytics: null, ai: { checks: true, drafts: false } }];
  const said: unknown[] = [];
  askUntilAnswered(async () => answers.shift() ?? null, (here) => said.push(here), time.schedule);
  await new Promise((done) => setTimeout(done, 0));
  expect(time.waits()).toEqual([ASK_AGAIN_MS[0]]);
  await time.next();
  await time.next();
  expect(said).toEqual([]);
  await time.next();
  expect(said).toEqual([{ checks: true, drafts: false, any: true }]);
  expect(time.waits()).toEqual([]);
  expect(ASK_AGAIN_MS).toEqual([1_000, 2_000, 4_000, 8_000]);
});

test("K-04: when every try fails, the answer is no AI, and stopping asks no more", async () => {
  const time = clock();
  const said: unknown[] = [];
  let asked = 0;
  askUntilAnswered(async () => (asked++, null), (here) => said.push(here), time.schedule);
  await new Promise((done) => setTimeout(done, 0));
  for (let wait = 0; wait < ASK_AGAIN_MS.length; wait++) await time.next();
  expect(asked).toBe(5);
  expect(said).toEqual([OFF]);

  const again = clock();
  let later = 0;
  const stop = askUntilAnswered(async () => (later++, null), () => {}, again.schedule);
  await new Promise((done) => setTimeout(done, 0));
  stop();
  expect(again.waits()).toEqual([]);
  expect(later).toBe(1);
});

test("K-04: a late answer turns AI on, and nothing turns it off once it shows", () => {
  expect(settled(null, OFF)).toBe(OFF);
  expect(settled(null, ON)).toBe(ON);
  expect(settled(OFF, ON)).toBe(ON);
  expect(settled(ON, OFF)).toBe(ON);
  expect(settled(OFF, OFF)).toBe(OFF);
});
