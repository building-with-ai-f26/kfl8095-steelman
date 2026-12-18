import { expect, test } from "vitest";
import { ROLES, can } from "../src/index.ts";

// Who may resolve or reopen a comment thread (D-01, J-02, the class
// simulation of December 17): the person who started it, the author of what
// it is on, and a moderator (an Editor or the Owner), on an open board and a
// closed one. A student could tuck someone's rude comment under "1 resolved"
// before this. GitHub lets the person who opened a pull request, or someone
// with write access, resolve a conversation (docs.github.com, read live Dec 17).

const OPEN = { closed: false };
const CLOSED = { closed: true };
const AUTHORS = ["writer", "wording author"];

test("D-01, J-02: the thread's author and the author of what it's on may resolve, whatever their role, on an open board and a closed one", () => {
  for (const board of [OPEN, CLOSED]) {
    for (const role of ROLES) {
      expect(can("writer", role, "resolve", board, AUTHORS), `${role}, closed: ${board.closed}`).toBeNull();
      expect(can("wording author", role, "resolve", board, AUTHORS), `${role}, closed: ${board.closed}`).toBeNull();
    }
  }
});

test("D-01, J-02: anyone else may resolve only as an Editor or the Owner", () => {
  for (const board of [OPEN, CLOSED]) {
    for (const role of ROLES) {
      const moderator = role === "editor" || role === "owner";
      expect(can("someone else", role, "resolve", board, AUTHORS), `${role}, closed: ${board.closed}`).toBe(moderator ? null : "not_author");
    }
    expect(can(null, null, "resolve", board, AUTHORS)).toBe("signed_out");
    expect(can("someone else", null, "resolve", board, AUTHORS)).toBe("no_access");
  }
});
