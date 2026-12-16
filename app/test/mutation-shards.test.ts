import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { filesToMutate, planShards, shardConfig, topLevelBlocks } from "../scripts/mutation/shards.ts";
import { mergeReports, readReport } from "../scripts/mutation/survivors.ts";

// The nightly mutation run, split into parts that run side by side (M3f-2). On one runner it needed about 95
// minutes by December 16, past its 60-minute limit, mostly for the "static" breaks: code that runs as a module
// loads, which Stryker can only judge by running every test. Each part mutates whole top-level statements, so no
// break is lost between parts or tested twice, and the parts' reports add up to the one report a single run makes.

const APP = join(import.meta.dirname, "..");
const SOURCE = [
  "// A comment.",
  "export const LIMIT = 3;",
  "",
  "export function under(n: number) {",
  "  return n < LIMIT;",
  "}",
  "export const a = 1; export const b = 2;",
  "export type Kind = 'x' | 'y';",
  "",
].join("\n");

describe("the mutation run's parts", () => {
  test("M3f-2: a file splits into its top-level statements, whole lines each, with statements that share a line kept together", () => {
    const blocks = topLevelBlocks(SOURCE);

    expect(blocks.map(({ start, end }) => [start, end])).toEqual([
      [2, 2],
      [4, 6],
      [7, 7],
      [8, 8],
    ]);
    // A block's weight is how much code it holds, so the parts get about the same amount to break.
    expect(blocks[1]!.weight).toBeGreaterThan(blocks[0]!.weight);
  });

  test("M3f-2: the files to break are exactly the ones stryker.config.json names", () => {
    const files = filesToMutate(APP, ["shared/src/**/*.ts", "!shared/src/testing.ts", "server/src/votes.ts"]);

    expect(files).toContain("shared/src/api.ts");
    expect(files).toContain("server/src/votes.ts");
    expect(files).not.toContain("shared/src/testing.ts");
    expect(files).not.toContain("server/src/writing.ts");
    expect(files).toEqual([...files].sort());
  });

  test("M3f-2: every statement of every file lands in exactly one part, and the parts are about the same size", () => {
    const sources: Record<string, string> = { "a.ts": SOURCE, "b.ts": SOURCE.repeat(5), "c.ts": "export const c = 3;\n" };
    const parts = planShards(sources, 3);

    expect(parts).toHaveLength(3);
    for (const [file, source] of Object.entries(sources)) {
      const wanted = topLevelBlocks(source).map(({ start, end }) => `${file}:${start}-${end}`);
      const got = parts.flatMap((part) => part.mutate.filter((range) => range.startsWith(`${file}:`)));
      expect([...got].sort()).toEqual([...wanted].sort());
    }
    const weights = parts.map((part) => part.weight);
    const largest = Math.max(...Object.values(sources).flatMap((source) => topLevelBlocks(source).map((block) => block.weight)));
    expect(Math.max(...weights) - Math.min(...weights)).toBeLessThanOrEqual(largest);
  });

  test("M3f-2: the same files always split the same way, so a part means the same code each night", () => {
    const sources = { "a.ts": SOURCE, "b.ts": SOURCE.repeat(3) };

    expect(planShards(sources, 4)).toEqual(planShards(sources, 4));
  });

  test("M3f-2: a part's settings are the run's own, with only what to break narrowed to that part", () => {
    const base = JSON.parse(readFileSync(join(APP, "stryker.config.json"), "utf8"));
    const config = shardConfig(base, ["shared/src/api.ts:2-2", "server/src/votes.ts:4-9"]);

    expect(config).toEqual({ ...base, mutate: ["shared/src/api.ts:2-2", "server/src/votes.ts:4-9"] });
  });
});

describe("the parts' reports, added up", () => {
  const SRC = "export function isAdult(age: number) {\n  return age >= 18;\n}\n";
  const mutant = (id: string, status: string, replacement: string) => ({ id, mutatorName: "EqualityOperator", replacement, status, location: { start: { line: 2, column: 10 }, end: { line: 2, column: 19 } } });
  const report = (files: Record<string, ReturnType<typeof mutant>[]>) => ({
    schemaVersion: "2",
    thresholds: { high: 80, low: 60 },
    files: Object.fromEntries(Object.entries(files).map(([file, mutants]) => [file, { language: "typescript", source: SRC, mutants }])),
  });

  test("M3f-2: the score and the missed breaks are those of one run over the same breaks", () => {
    const one = report({ "a.ts": [mutant("1", "Killed", "x"), mutant("2", "Survived", "age > 18")], "b.ts": [mutant("3", "Timeout", "y"), mutant("4", "NoCoverage", "z")] });
    const first = report({ "a.ts": [mutant("1", "Killed", "x")], "b.ts": [mutant("3", "Timeout", "y")] });
    const second = report({ "a.ts": [mutant("1", "Survived", "age > 18")], "b.ts": [mutant("2", "NoCoverage", "z")] });

    const merged = readReport(mergeReports([first, second]));
    const single = readReport(one);
    expect(merged.score).toBe(single.score);
    expect(merged.survivors).toEqual(single.survivors);
  });

  test("M3f-2: one report added up is itself", () => {
    const only = report({ "a.ts": [mutant("1", "Survived", "age > 18")] });

    expect(readReport(mergeReports([only]))).toEqual(readReport(only));
  });
});
