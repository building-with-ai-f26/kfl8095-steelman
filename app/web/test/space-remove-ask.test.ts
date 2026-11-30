import { expect, test } from "vitest";
import { removeQuestion } from "../src/spaces.ts";

// Remove's question in Space settings (G-04, M3d-41; the builder's Nov 29
// answer 10). Since M3d-35 a removal sticks, so Remove asks first, in place,
// and says that the person can't come back to the space until an Admin or
// the Owner invites them again. The sentence starts with the person's
// username exactly as it is written, as every other sentence on the page
// does ("jordan_w is now an Admin."), and a person with no username yet is
// "Someone without a username", with a capital, so that it still starts as a
// sentence (AGENTS.md rule 13).

const REST = (space: string) => ` can’t come back to ${space} until an Admin or the Owner invites them again.`;

test("G-04: the question names the person and the space in one full sentence", () => {
  expect(removeQuestion("lin.zhao", "POD 6")).toBe("lin.zhao can’t come back to POD 6 until an Admin or the Owner invites them again.");
});

test("G-04: the sentence is a full sentence for any name", () => {
  const names = ["lin.zhao", "jordan_w", "a", "x_1", "0wen", "someone.with.a.very.long.username_that_goes_on"];
  for (const space of ["POD 6", "Quokka pod", "A"]) {
    for (const name of names) {
      const sentence = removeQuestion(name, space);
      // It starts with the username as written, has its verb, and ends with one full stop.
      expect(sentence).toBe(`${name}${REST(space)}`);
      expect(sentence.match(/\./g)?.length).toBe((name.match(/\./g)?.length ?? 0) + (space.match(/\./g)?.length ?? 0) + 1);
      expect(sentence).not.toMatch(/\s{2}|\s$/);
    }
    // Someone with no username yet starts the sentence with a capital.
    const nobody = removeQuestion(null, space);
    expect(nobody).toBe(`Someone without a username${REST(space)}`);
    expect(nobody).toMatch(/^[A-Z][^]* [^]*\.$/);
  }
});
