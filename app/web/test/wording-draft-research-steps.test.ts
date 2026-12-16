// The five steps of a row's wording draft once it researches (M4f-8, K-03;
// the M4f backlog's "The steps", chosen on December 15).

import { JOB_STEPS } from "@steelman/shared";
import { expect, test } from "vitest";
import { stepWords } from "../src/jobs/words.ts";

test("M4f-8, K-03: the progress card names the wording draft's five steps", () => {
  expect(JOB_STEPS.wording_draft.map((step) => stepWords("wording_draft", step))).toEqual([
    "Reading the wordings in this row",
    "Searching the web for sources on this idea",
    "Reading the sources and what it found",
    "Writing a clearer wording",
    "Checking each new source against the wording",
  ]);
});
