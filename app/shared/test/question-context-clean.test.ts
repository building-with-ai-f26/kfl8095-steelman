import { expect, test } from "vitest";
import { cleanQuestionContext, questionContextInput } from "../src/index.ts";

// A steelman's context loses the characters that reverse or reorder how text
// is drawn (I-09; the second reader, December 17), so a link's text can't
// show a different address from the one it goes to. The service and the
// browser both tidy it with this function.

const CONTROLS = ["‪", "‫", "‬", "‭", "‮", "⁦", "⁧", "⁨", "⁩", "‎", "‏", "؜"];

test("I-09: every bidirectional control character is removed, and the rest of the text is kept", () => {
  for (const control of CONTROLS) {
    expect(cleanQuestionContext(`See https://a.test/${control}txt.exe here.`), control.codePointAt(0)!.toString(16)).toBe("See https://a.test/txt.exe here.");
  }
  expect(cleanQuestionContext("مرحبا\nhello")).toBe("مرحبا\nhello");
});

test("I-09: what the service saves has none of them", () => {
  expect(questionContextInput.parse("Read ‮gnp.exe‬ now.")).toBe("Read gnp.exe now.");
});
