import { expect, test } from "vitest";
import { JOB_STEPS } from "@steelman/shared";
import type { JobView } from "@steelman/shared";
import { cardLabel, jobName, stepWords, waitingSentence } from "../src/jobs/words.ts";

// The side's argument draft's name and steps on the progress card (K-03,
// M4g-1; the M4g backlog's "Four steps"). A name and a step are labels:
// whole words, with no key left showing and no stray punctuation.

const job = (state: JobView["state"], step: string | null = null): JobView => ({
  job: "j1",
  kind: "argument_draft",
  board: "b1",
  option: "o1",
  revision: null,
  state,
  step,
  endedReason: null,
  price: 10,
  createdAt: "2026-12-11T12:00:00.000Z",
  endedAt: null,
});

test("M4g-1, K-03: the argument draft's steps are search, open, write, and check", () => {
  expect(JOB_STEPS.argument_draft).toEqual(["search", "open", "write", "check"]);
});

test("M4g-1, K-03: the job is named AI argument, and each step has the backlog's words", () => {
  expect(jobName("argument_draft")).toBe("AI argument");
  expect(JOB_STEPS.argument_draft.map((step) => stepWords("argument_draft", step))).toEqual([
    "Searching the web for a reason none of these arguments makes",
    "Reading what it found",
    "Writing the argument",
    "Checking each source against the wording",
  ]);
});

test("M4g-1, K-03: the name and each step are whole labels", () => {
  for (const label of [jobName("argument_draft"), ...JOB_STEPS.argument_draft.map((step) => stepWords("argument_draft", step))]) {
    expect(label).toMatch(/^[A-Z][A-Za-z ]+[a-z]$/);
    expect(label).not.toMatch(/_|\s{2}/);
    expect(label).not.toBe("Next step");
  }
});

test("M4g-1, K-03: a screen reader hears the AI argument's step as a sentence, with AI kept in capitals", () => {
  expect(cardLabel(job("running", "search"))).toBe("The AI argument is searching the web for a reason none of these arguments makes.");
  expect(cardLabel(job("running", "check"))).toBe("The AI argument is checking each source against the wording.");
  expect(cardLabel(job("queued"))).toBe("The AI argument is waiting to start.");
  expect(waitingSentence("argument_draft")).toBe("The AI argument is waiting to start.");
});
