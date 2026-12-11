import { describe, expect, test } from "vitest";
import { checkOutOfDate } from "../src/check.ts";

// The one rule for "out of date" (K-02, M4e-7; plans/ai-buildout.md §4, rule
// 4, and the M4e backlog's choice): a check is out of date when the wording has
// a newer revision than the one checked, or when a source the check read is now
// marked unavailable. A source it didn't read (a dead link, one it couldn't
// read, or one already marked unavailable) changes nothing when it is marked.
// The board's answers and the check's panel both ask this rule.

const read = (unavailable = false) => ({ outcome: "supports", unavailable });

describe("whether a check is out of date", () => {
  test("M4e-7, K-02: a check of the current revision whose sources stand is current", () => {
    expect(checkOutOfDate({ checkedRev: 2, currentRev: 2, sources: [read(), { outcome: "partly", unavailable: false }] })).toBe(false);
  });

  test("M4e-7, K-02: a newer revision than the one checked makes it out of date", () => {
    expect(checkOutOfDate({ checkedRev: 1, currentRev: 2, sources: [read()] })).toBe(true);
  });

  test("M4e-7, K-02: a source the check read that is now marked unavailable makes it out of date, whatever it said", () => {
    for (const outcome of ["supports", "partly", "doesnt", "not_enough", "quote_dropped"]) {
      expect(checkOutOfDate({ checkedRev: 1, currentRev: 1, sources: [read(), { outcome, unavailable: true }] }), outcome).toBe(true);
    }
  });

  test("M4e-7, K-02, C-02: a source the check didn't read leaves it current when it is marked unavailable", () => {
    for (const outcome of ["dead_link", "not_read", "unavailable"]) {
      expect(checkOutOfDate({ checkedRev: 1, currentRev: 1, sources: [read(), { outcome, unavailable: true }] }), outcome).toBe(false);
    }
  });

  test("M4e-7, K-02: a check with no sources is out of date only by revision", () => {
    expect(checkOutOfDate({ checkedRev: 3, currentRev: 3, sources: [] })).toBe(false);
    expect(checkOutOfDate({ checkedRev: 3, currentRev: 4, sources: [] })).toBe(true);
  });
});
