// The builder's note 3 of December 16 (M7-3, F-02): New steelman no longer
// warns about options named Yes or No ("Cut that. People can do what they
// want."). The other two hints stay.

import { expect, test } from "vitest";
import { questionHints } from "../src/questionHints.ts";

const WHY = "A question that starts with “Why” assumes an answer. Try starting it with “Should”.";

test("M7-3, F-02: options named Yes and No get no hint", () => {
  expect(questionHints("Should we start later?", ["Yes", "No"])).toEqual([]);
  expect(questionHints("Should we start later?", ["  yes ", "NO"])).toEqual([]);
});

test("M7-3, F-02: the loaded-word and Why hints stay, in order, beside options named Yes and No", () => {
  expect(questionHints("Why is this clearly better?", ["Yes", "No"])).toEqual(["“clearly” may tilt the question.", WHY]);
});
