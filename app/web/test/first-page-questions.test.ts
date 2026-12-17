import { expect, test } from "vitest";
import { COPIES, EXAMPLES, home } from "../src/firstPage/questions.ts";

test("M6-5, L-10: there are 12 to 16 example questions, each short, and each from a different kind of group", () => {
  expect(EXAMPLES.length).toBeGreaterThanOrEqual(12);
  expect(EXAMPLES.length).toBeLessThanOrEqual(16);
  expect(new Set(EXAMPLES.map((each) => each.who)).size).toBe(EXAMPLES.length);
  expect(new Set(EXAMPLES.map((each) => each.question)).size).toBe(EXAMPLES.length);
  for (const { who, question } of EXAMPLES) {
    expect(question).toMatch(/^[A-Z][^?]*\?$/);
    expect(question.length, question).toBeLessThanOrEqual(56);
    expect(who.length, who).toBeLessThanOrEqual(20);
  }
});

test("M6-5, L-10: the list rolls on without an end, with a whole list above and below wherever a turn starts", () => {
  const count = EXAMPLES.length;
  for (let row = 0; row < count * COPIES; row += 1) {
    expect(home(row, count) % count).toBe(row % count);
    expect(home(row, count)).toBeGreaterThanOrEqual(count);
    expect(home(row, count)).toBeLessThan(count * 2);
  }
});
