import { expect, test } from "vitest";
import type { AccountJobs, JobView } from "@steelman/shared";
import { createJobStore } from "../src/jobs/store.ts";
import { WAITING, cardLabel, jobName, outcomeSentence, refundNote, refusalSentence, shortSentence, startFace, stepWords } from "../src/jobs/words.ts";

// A person's jobs on screen (K-04, K-02, M4c-5; plans/ai-buildout.md §5,
// "Before", "Not enough credits has one sign", "During", and "Afterwards").
// Every line a person reads or a screen reader hears is one whole plain
// sentence (AGENTS.md rule 13), and the store asks for the list every 3
// seconds only while a job is queued or running.

const sentence = /^[A-Z][^]*[.]$/;
const job = (state: JobView["state"], endedReason: string | null = null, step: string | null = null): JobView => ({
  job: "j1",
  kind: "test",
  board: "b1",
  revision: null,
  state,
  step,
  endedReason,
  price: 1,
  createdAt: "2026-11-16T12:00:00.000Z",
  endedAt: state === "queued" || state === "running" ? null : "2026-11-16T12:00:30.000Z",
});

test("M4c-5, K-02: the test job's name and its steps' words", () => {
  expect(jobName("test")).toBe("Test job");
  expect(["first", "second", "third"].map((step) => stepWords("test", step))).toEqual(["First step", "Second step", "Third step"]);
  expect(WAITING).toBe("The test job is waiting to start.");
  expect(cardLabel(job("running", null, "second"))).toBe("The test job is on the second step.");
  expect(cardLabel(job("queued"))).toBe("The test job is waiting to start.");
});

test("M4c-5, K-02: each way a job ends is said in one sentence", () => {
  expect(outcomeSentence(job("done"))).toBe("The test job finished.");
  expect(outcomeSentence(job("stopped", "stopped_by_person"))).toBe("You stopped the test job, and your credit came back.");
  expect(outcomeSentence(job("failed", "failed"))).toBe("The test job failed, and your credit came back.");
  expect(outcomeSentence(job("failed", "ran_too_long"))).toBe("The test job failed, and your credit came back.");
  for (const by of ["steelman", "space", "reader"]) expect(outcomeSentence(job("cancelled", `ai_off_${by}`))).toBe("AI was turned off, so the test job didn’t run, and your credit came back.");
  for (const each of [job("done"), job("stopped", "account_deleted"), job("failed", "queue"), job("cancelled", "ai_off_space")]) expect(outcomeSentence(each)).toMatch(sentence);
});

test("M4c-5, K-04: the button's face carries the price, and a short balance says what's short", () => {
  expect(startFace(1)).toBe("Start · 1 credit");
  expect(startFace(10)).toBe("Start · 10 credits");
  expect(shortSentence(1, 0)).toBe("You’re out of AI credits.");
  expect(shortSentence(10, 5)).toBe("This costs 10 credits, and you have 5.");
  expect(shortSentence(2, 1)).toBe("This costs 2 credits, and you have 1.");
});

test("M4c-5, K-04: each refusal is one sentence, with the number the answer gives", () => {
  expect(refusalSentence({ status: "refused", reason: "ai_off", offBy: "steelman" })).toBe("AI is off for this steelman.");
  expect(refusalSentence({ status: "refused", reason: "ai_off", offBy: "space" })).toBe("AI is off for this space.");
  expect(refusalSentence({ status: "refused", reason: "ai_off", offBy: "reader" })).toBe("AI is off for you.");
  expect(refusalSentence({ status: "refused", reason: "hourly_limit", limit: 20 })).toBe("You’ve started 20 AI jobs in the last hour. Try again later.");
  expect(refusalSentence({ status: "refused", reason: "daily_ceiling" })).toBe("Steelman has reached its AI limit for today. Try again tomorrow.");
  expect(refusalSentence({ status: "refused", reason: "short", price: 1, balance: 0 })).toBe("You’re out of AI credits.");
  expect(refusalSentence({ status: "refused", reason: "not_allowed" })).toBe("Voting and assessing evidence need “can vote” access.");
  expect(refusalSentence({ status: "refused", reason: "board_closed" })).toBe("This board is closed.");
  expect(refusalSentence({ status: "queue_refused", job: "j1" })).toBe("Steelman couldn’t start the test job, and your credit came back.");
  expect(refusalSentence("unreachable")).toMatch(sentence);
  expect(refusalSentence({ status: "refused", reason: "no_access" })).toMatch(sentence);
});

test("M4c-5, K-04: a refund's note on the usage list is a sentence, never a stored word", () => {
  expect(refundNote("stopped_by_person")).toBe("You stopped the AI job.");
  expect(refundNote("queue")).toBe("Steelman couldn’t start the AI job.");
  expect(refundNote("ai_off_steelman")).toBe("AI was turned off for this steelman before the job started.");
  expect(refundNote("ai_off_space")).toBe("AI was turned off for this space before the job started.");
  expect(refundNote("ai_off_reader")).toBe("You turned off your AI before the job started.");
  for (const reason of ["failed", "refused", "over_cap", "error"]) expect(refundNote(reason)).toBe("The AI job failed.");
  expect(refundNote("ran_too_long")).toBe("The AI job ran too long.");
  expect(refundNote("queued_too_long")).toBe("The AI job waited too long to start.");
  expect(refundNote("account_deleted")).toBe("The account was deleted.");
  expect(refundNote("something_new")).toBe("The AI job ended early.");
  // A note already written as a sentence stays as it is.
  expect(refundNote("The check failed.")).toBe("The check failed.");
});

/** A scheduler the test runs by hand: what's waiting, and after how long. */
function handScheduler() {
  const waiting: { run: () => void; ms: number }[] = [];
  return {
    waiting,
    schedule(run: () => void, ms: number) {
      const entry = { run, ms };
      waiting.push(entry);
      return () => waiting.splice(waiting.indexOf(entry), 1);
    },
    async next() {
      const entry = waiting.shift();
      entry?.run();
      await new Promise((resolve) => setTimeout(resolve, 0));
    },
  };
}
const answer = (running: JobView[]): AccountJobs => ({ running, ended: [], canTest: true, testPrice: 1, balance: 3, now: "2026-11-16T12:00:00.000Z" });

test("M4c-5, K-02: the store asks every 3 seconds while a job is running, and stops asking when none is", async () => {
  const clock = handScheduler();
  const answers = [answer([job("running", null, "first")]), answer([job("running", null, "second")]), answer([])];
  let reads = 0;
  const store = createJobStore({ read: async () => answers[Math.min(reads++, answers.length - 1)]!, schedule: clock.schedule });
  const seen: (AccountJobs | null)[] = [];
  store.subscribe(() => seen.push(store.get()));

  await store.refresh();
  expect(reads).toBe(1);
  expect(clock.waiting.map((entry) => entry.ms)).toEqual([3000]);
  await clock.next();
  expect(reads).toBe(2);
  expect(store.get()?.running[0]?.step).toBe("second");
  expect(clock.waiting.map((entry) => entry.ms)).toEqual([3000]);
  await clock.next();
  expect(reads).toBe(3);
  expect(store.get()?.running).toEqual([]);
  expect(clock.waiting).toEqual([]);
  expect(seen.length).toBe(3);
});

test("M4c-5, K-02: a refresh after a start begins the asking again, and never leaves two timers waiting", async () => {
  const clock = handScheduler();
  let next = answer([]);
  const store = createJobStore({ read: async () => next, schedule: clock.schedule });
  await store.refresh();
  expect(clock.waiting).toEqual([]);

  next = answer([job("queued")]);
  await store.refresh();
  await store.refresh();
  expect(clock.waiting.length).toBe(1);
});

test("M4c-5, K-02: signing out while a job is going clears the list and stops the asking", async () => {
  const clock = handScheduler();
  let next: AccountJobs | "signed_out" | null = answer([job("running", null, "first")]);
  const store = createJobStore({ read: async () => next, schedule: clock.schedule });
  await store.refresh();
  expect(clock.waiting.length).toBe(1);

  next = "signed_out";
  await clock.next();
  expect(store.get()).toBeNull();
  expect(clock.waiting).toEqual([]);
});

test("M4c-5, K-02: a service that can't be reached while a job is going keeps the list and asks again", async () => {
  const clock = handScheduler();
  let next: AccountJobs | "signed_out" | null = answer([job("running", null, "first")]);
  const store = createJobStore({ read: async () => next, schedule: clock.schedule });
  await store.refresh();

  next = null;
  await clock.next();
  expect(store.get()?.running.length).toBe(1);
  expect(clock.waiting.map((entry) => entry.ms)).toEqual([3000]);
});

test("M4c-5, K-02: signed out, or when the list can't be read, the store holds nothing and asks no more", async () => {
  const clock = handScheduler();
  const store = createJobStore({ read: async () => null, schedule: clock.schedule });
  await store.refresh();
  expect(store.get()).toBeNull();
  expect(clock.waiting).toEqual([]);
});
