import { expect, test } from "vitest";
import { checkRefusal } from "../src/board/check-words.ts";

// What a person reads when a check can't be asked for again (K-02, K-04; the
// builder's decision of December 21).

const sentence = /^[A-Z“][^]*[.]$/;

test("K-02, K-04: a start refused because nothing has changed says so in one sentence", () => {
  const said = checkRefusal({ status: "refused", reason: "nothing_changed" });
  expect(said).toBe("AI couldn’t judge any source, and nothing has changed since that check.");
  expect(said).toMatch(sentence);
});
