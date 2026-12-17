// The option an argument sketch names (K-03, the second reader, Dec 16). An
// option typed on a phone as "Don’t build it" comes back from a model as
// "Don't build it", or with another capital, and is still the same option.
// sameOption compares the two after plainCharacters (NFKC, with format
// characters taken out), with curly and straight apostrophes and quotation
// marks alike, spaces collapsed, and capitals ignored. Option names are
// unique ignoring capitals (options.ts), so two real options never match.

import { describe, expect, test } from "vitest";
import { sameOption } from "../../src/runner/draft-model.ts";
import { sameOption as runnerSameOption } from "../../src/runner/sketch.ts";

describe("sameOption", () => {
  test("K-03: a curly or straight apostrophe, either way round, is the same", () => {
    expect(sameOption("Don't build it", "Don’t build it")).toBe(true);
    expect(sameOption("Don’t build it", "Don't build it")).toBe(true);
    expect(sameOption("Don‘t build it", "Don't build it")).toBe(true);
  });

  test("K-03: curly and straight quotation marks are the same", () => {
    expect(sameOption('Keep the "old" hours', "Keep the “old” hours")).toBe(true);
  });

  test("K-03: a different capital is the same", () => {
    expect(sameOption("don't build it", "Don't Build It")).toBe(true);
  });

  test("K-03: a format character or a compatibility form is the same, and spaces collapse", () => {
    expect(sameOption("Don't​ build it", "Don't build it")).toBe(true);
    expect(sameOption("Ｋｅｅｐ ｉｔ", "Keep it")).toBe(true);
    expect(sameOption("  Keep \n it ", "Keep it")).toBe(true);
  });

  test("K-03: two different names still don't match, and neither does an empty or missing one", () => {
    expect(sameOption("Run it", "Cut it")).toBe(false);
    expect(sameOption("Build it", "Don't build it")).toBe(false);
    expect(sameOption("Don't build it", "Build it")).toBe(false);
    expect(sameOption("", "Build it")).toBe(false);
    expect(sameOption("​", "​")).toBe(false);
    expect(sameOption(undefined, "Build it")).toBe(false);
  });

  test("K-03: the runner and the evaluation share the one function", () => {
    expect(runnerSameOption).toBe(sameOption);
  });
});
