import { expect, test } from "vitest";
import { JOB_STEPS } from "@steelman/shared";
import type { JobView } from "@steelman/shared";
import { cardLabel, jobName, stepWords, waitingSentence } from "../src/jobs/words.ts";

// The wording draft's name and steps on the progress card (K-03, M4f-1; the
// prototype's steps). A name and a step are labels: whole words, with no
// key left showing and no stray punctuation.

const job = (state: JobView["state"], step: string | null = null): JobView => ({
  job: "j1",
  kind: "wording_draft",
  board: "b1",
  argument: "a1",
  revision: null,
  state,
  step,
  endedReason: null,
  price: 3,
  createdAt: "2026-12-11T12:00:00.000Z",
  endedAt: null,
});

test("M4f-1, K-03: the wording draft's steps are read, sources, and write", () => {
  expect(JOB_STEPS.wording_draft).toEqual(["read", "sources", "write"]);
});

test("M4f-1, K-03: the job is named AI wording, and each step has the prototype's words", () => {
  expect(jobName("wording_draft")).toBe("AI wording");
  expect(JOB_STEPS.wording_draft.map((step) => stepWords("wording_draft", step))).toEqual([
    "Reading the wordings in this row",
    "Reading the sources the top three wordings cite",
    "Writing a clearer wording",
  ]);
});

test("M4f-1, K-03: the name and each step are whole labels", () => {
  for (const label of [jobName("wording_draft"), ...JOB_STEPS.wording_draft.map((step) => stepWords("wording_draft", step))]) {
    expect(label).toMatch(/^[A-Z][A-Za-z ]+[a-z]$/);
    expect(label).not.toMatch(/_|\s{2}/);
    expect(label).not.toBe("Next step");
  }
});

test("M4f-1, K-03: a screen reader hears the AI wording's step as a sentence, with AI kept in capitals", () => {
  expect(cardLabel(job("running", "sources"))).toBe("The AI wording is reading the sources the top three wordings cite.");
  expect(cardLabel(job("queued"))).toBe("The AI wording is waiting to start.");
  expect(waitingSentence("wording_draft")).toBe("The AI wording is waiting to start.");
});
