import { expect, test } from "vitest";
import { accessHint } from "../src/board/spaceAccess.ts";

// Share's hint when a board's Owner isn't in its space (H-02, G-05, M3d-40;
// the builder's Nov 29 answer 6). The service sends `spaceClosed: true` to the
// Owner alone, and the hint then says that no one can open the board through
// the space and that only invited people can open it now. Without the new
// last argument, every existing call answers as before. Every line is a full
// sentence (AGENTS.md rule 13).

const SENTENCE = /^[A-Z0-9][^]* [^]*[.?]$/;
const CLOSED = "You aren’t in this steelman’s space, so no one can open it through the space.";
const NOW = "Only invited people can open it now.";

test("H-02, G-05: the hint says no one can open the board through the space when its new last argument is true", () => {
  // The saved setting the select keeps, and what the service reads it as once the Owner has left.
  for (const general of ["space", "invited"] as const) {
    for (const visibility of [undefined, "public"] as const) {
      expect(accessHint({ general, linkRole: "voter" }, null, visibility, true)).toBe(`${CLOSED} ${NOW}`);
    }
  }
});

test("H-02, G-05: each of the two sentences is a full sentence", () => {
  const hint = accessHint({ general: "space", linkRole: "contributor" }, null, undefined, true);
  const sentences = hint.split(/(?<=\.) /);
  expect(sentences).toEqual([CLOSED, NOW]);
  for (const sentence of sentences) expect(sentence).toMatch(SENTENCE);
});

test("H-02, G-05: without the new argument, or with it false, the hint answers as before", () => {
  expect(accessHint({ general: "space", linkRole: "voter" }, "POD 6")).toBe("Everyone in POD 6 can find this steelman and vote.");
  expect(accessHint({ general: "space", linkRole: "voter" }, "POD 6", undefined, false)).toBe("Everyone in POD 6 can find this steelman and vote.");
  expect(accessHint({ general: "invited", linkRole: "voter" }, null, undefined, false)).toBe("Only invited people can open it.");
  // A switch to the link, before the service answers, says what the link gives.
  expect(accessHint({ general: "link", linkRole: "voter" }, null, undefined, true)).toBe("Anyone with the link can read and vote.");
});
