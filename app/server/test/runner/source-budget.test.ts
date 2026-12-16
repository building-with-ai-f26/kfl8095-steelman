import { describe, expect, test } from "vitest";
import { MAX_WRITE_SOURCE_CHARS, fitSources } from "../../src/runner/source-budget.ts";

// The limit on a draft's source text (K-03, K-04, M4f-7; plans/ai-buildout.md
// §13, answer 26): a draft's write step reads at most about 120,000 characters
// of source text. fitSources takes the sources in groups, in order, keeps each
// one whole while the total stays within the limit, and leaves out and counts
// each one that doesn't fit.

/** A source named `name` whose text is `chars` characters long. */
const source = (name: string, chars: number) => ({ name, text: "x".repeat(chars) });
const names = (kept: { name: string }[]) => kept.map((one) => one.name);

describe("fitSources", () => {
  test("M4f-7, K-03, K-04: the limit is 120,000 characters", () => {
    expect(MAX_WRITE_SOURCE_CHARS).toBe(120_000);
  });

  test("M4f-7, K-03: sources that fit are all kept, in order", () => {
    const fitted = fitSources([[source("a", 10), source("b", 20)], [source("c", 30)]]);
    expect(names(fitted.kept)).toEqual(["a", "b", "c"]);
    expect(fitted.leftOut).toBe(0);
  });

  test("M4f-7, K-03, K-04: a source that would pass the limit is left out and counted, and a smaller one after it is still kept", () => {
    const fitted = fitSources([[source("a", 70_000), source("b", 60_000), source("c", 50_000)]]);
    expect(names(fitted.kept)).toEqual(["a", "c"]);
    expect(fitted.leftOut).toBe(1);
  });

  test("M4f-7, K-03: the first group always comes before the second", () => {
    const first = fitSources([[source("a", 70_000)], [source("b", 60_000), source("c", 50_000)]]);
    expect(names(first.kept)).toEqual(["a", "c"]);
    const swapped = fitSources([[source("b", 60_000), source("c", 50_000)], [source("a", 70_000)]]);
    expect(names(swapped.kept)).toEqual(["b", "c"]);
    expect(swapped.leftOut).toBe(1);
  });

  test("M4f-7, K-03: a source of exactly 20,000 characters is kept whole, and six of them fill the limit exactly", () => {
    const six = [1, 2, 3, 4, 5, 6].map((n) => source(`s${n}`, 20_000));
    const fitted = fitSources([six, [source("s7", 20_000)]]);
    expect(names(fitted.kept)).toEqual(["s1", "s2", "s3", "s4", "s5", "s6"]);
    expect(fitted.kept.every((one) => one.text.length === 20_000)).toBe(true);
    expect(fitted.leftOut).toBe(1);
  });

  test("M4f-7, K-03: an empty list answers nothing kept and nothing left out", () => {
    expect(fitSources([])).toEqual({ kept: [], leftOut: 0 });
    expect(fitSources([[], []])).toEqual({ kept: [], leftOut: 0 });
  });

  test("M4f-7, K-03: another limit can be given", () => {
    const fitted = fitSources([[source("a", 5), source("b", 6)]], 10);
    expect(names(fitted.kept)).toEqual(["a"]);
    expect(fitted.leftOut).toBe(1);
  });
});
