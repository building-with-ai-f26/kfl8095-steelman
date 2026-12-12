import { expect, test } from "vitest";
import { ROLES, can, checkMayBeAsked, hasReadableSource } from "../src/index.ts";

// The rule book's `check` action (K-02, M4e-6; plans/ai-buildout.md §13,
// answer 18): a Voter and every role above may ask AI to check a wording,
// and nobody may on a closed steelman. The two rules beside it decide when
// Check is offered for a wording: it has a source AI can read, and it has
// no current check with a verdict.

const OPEN = { closed: false };
const CLOSED = { closed: true };

test("M4e-6, K-02: a Voter and every role above may ask for a check on an open steelman, and a Viewer may not", () => {
  for (const role of ROLES) expect(can("someone", role, "check", OPEN), role).toBe(role === "viewer" ? "not_allowed" : null);
  expect(can(null, null, "check", OPEN)).toBe("signed_out");
  expect(can("someone", null, "check", OPEN)).toBe("no_access");
});

test("M4e-6, K-02: nobody may ask for a check on a closed steelman", () => {
  for (const role of ROLES) expect(can("someone", role, "check", CLOSED), role).toBe(role === "viewer" ? "not_allowed" : "board_closed");
  expect(can(null, null, "check", CLOSED)).toBe("signed_out");
});

test("M4e-6, K-02: a wording has a source AI can read when one of its first 10 sources, by ID, has a web link and isn't marked unavailable", () => {
  const source = (id: string, locator: string, unavailable = false) => ({ id, locator, unavailable });
  expect(hasReadableSource([])).toBe(false);
  expect(hasReadableSource([source("a", "Chapter 3, page 41"), source("b", "https://news.example/1", true)])).toBe(false);
  expect(hasReadableSource([source("a", "Chapter 3, page 41"), source("b", "  https://news.example/1 ")])).toBe(true);
  // An eleventh source is never read, whatever order the wording lists them in.
  const ten = ["j", "i", "h", "g", "f", "e", "d", "c", "b", "a"].map((id) => source(id, "A printed report"));
  expect(hasReadableSource([source("k", "https://news.example/11"), ...ten])).toBe(false);
  expect(hasReadableSource([source("0", "https://news.example/0"), ...ten])).toBe(true);
});

test("M4e-6, K-02: a check may be asked for again when there is none, or it read nothing, or it is out of date, and not while it is current with a verdict", () => {
  expect(checkMayBeAsked(undefined)).toBe(true);
  expect(checkMayBeAsked({ verdict: "unread", outOfDate: false })).toBe(true);
  expect(checkMayBeAsked({ verdict: "supports", outOfDate: true })).toBe(true);
  for (const verdict of ["supports", "partly", "doesnt"] as const) expect(checkMayBeAsked({ verdict, outOfDate: false }), verdict).toBe(false);
});
