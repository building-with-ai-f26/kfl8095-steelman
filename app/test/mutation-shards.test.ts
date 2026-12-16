import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { describe, expect, test } from "vitest";
import { filesToMutate, planShards, shardConfig, staticRecord, topLevelBlocks } from "../scripts/mutation/shards.ts";
import { MISSED_EXIT_CODE, mergeReports, readReport, readReports } from "../scripts/mutation/survivors.ts";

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
    const { mutate } = JSON.parse(readFileSync(join(APP, "stryker.config.json"), "utf8")) as { mutate: string[] };
    const files = filesToMutate(APP, mutate);

    expect(files).toContain("shared/src/api.ts");
    expect(files).toContain("server/src/votes.ts");
    expect(files).not.toContain("shared/src/testing.ts");
    expect(files.filter((file) => file.startsWith("server/"))).toEqual(mutate.filter((pattern) => pattern.startsWith("server/")).sort());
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

  test("M3f-2: code that runs as a module loads, the slow kind to break, is spread evenly too", () => {
    const loads = ["export const A = { a: 1, b: 2, c: 3, d: 4 };", "export const B = [1, 2, 3, 4, 5, 6, 7, 8];", "export const C = 'a long string that runs at load';"].join("\n");
    const functions = Array.from({ length: 6 }, (_, n) => `export function f${n}(x: number) {\n  return x > ${n} ? x * ${n} : x - ${n};\n}`).join("\n");
    const sources = { "loads.ts": loads, "functions.ts": functions };
    const parts = planShards(sources, 3);

    const loadRanges = topLevelBlocks(loads).map(({ start, end }) => `loads.ts:${start}-${end}`);
    // Each part gets one of the three load-time statements, not two in one part and none in another.
    expect(parts.map((part) => part.mutate.filter((range) => loadRanges.includes(range)).length)).toEqual([1, 1, 1]);
    expect(topLevelBlocks(loads).every((block) => block.loads)).toBe(true);
    expect(topLevelBlocks(functions).some((block) => block.loads)).toBe(false);
  });

  test("M3f-2: the same files always split the same way, so a part means the same code each night", () => {
    const sources = { "a.ts": SOURCE, "b.ts": SOURCE.repeat(3) };

    expect(planShards(sources, 4)).toEqual(planShards(sources, 4));
  });

  // The first trial (run 49914160612, December 16) took 50, 27, 54, 22, 17, and 36 minutes. A part's time
  // follows its static breaks, and two thirds of those sit in functions the tests' setup calls, such as
  // setAssessment, which no reading of the source can tell apart. Stryker's own report says which they were.
  test("M3f-2: a statement keeps its name when lines move, so last night's record still finds it", () => {
    const moved = ["// Two new lines above.", "", SOURCE].join("\n");

    expect(topLevelBlocks(SOURCE).map((block) => block.key)).toEqual(["LIMIT", "under", "a+b", "Kind"]);
    expect(topLevelBlocks(moved).map((block) => block.key)).toEqual(topLevelBlocks(SOURCE).map((block) => block.key));
  });

  test("M3f-2: last night's record counts, for each statement, the breaks Stryker judged by running every test", () => {
    const at = (line: number, isStatic: boolean) => ({ id: String(line), mutatorName: "X", replacement: "y", status: "Killed", static: isStatic, location: { start: { line, column: 1 }, end: { line, column: 2 } } });
    const report = { schemaVersion: "2", files: { "a.ts": { source: SOURCE, mutants: [at(2, true), at(5, true), at(5, true), at(5, false), at(7, false)] } } };

    expect(staticRecord([report])).toEqual({ "a.ts": { LIMIT: 1, under: 2 } });
  });

  test("M3f-2: with last night's record, the statements whose breaks run every test are spread evenly, functions included", () => {
    const functions = Array.from({ length: 6 }, (_, n) => `export function f${n}(x: number) {\n  return x > ${n} ? x * ${n} : x - ${n};\n}`).join("\n");
    const sources = { "functions.ts": functions, "loads.ts": "export const A = { a: 1, b: 2, c: 3, d: 4, e: 5, f: 6 };\n" };
    const record = { "functions.ts": { f0: 10, f1: 10, f2: 10 }, "loads.ts": { A: 1 } };
    const parts = planShards(sources, 3, record);

    const slow = ["functions.ts:1-3", "functions.ts:4-6", "functions.ts:7-9"];
    expect(parts.map((part) => part.mutate.filter((range) => slow.includes(range)).length)).toEqual([1, 1, 1]);
    expect(parts.map((part) => part.slow).sort()).toEqual([10, 10, 11]);
    // Still every statement exactly once.
    const all = Object.entries(sources).flatMap(([file, source]) => topLevelBlocks(source).map(({ start, end }) => `${file}:${start}-${end}`));
    expect(parts.flatMap((part) => part.mutate).sort()).toEqual(all.sort());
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

describe("the report step's answers", () => {
  const SRC = "export const x = 1;\n";
  const one = (status: string) => ({ schemaVersion: "2", files: { "a.ts": { source: SRC, mutants: [{ id: "1", mutatorName: "X", replacement: "2", status, location: { start: { line: 1, column: 18 }, end: { line: 1, column: 19 } } }] } } });
  const run = promisify(execFile);
  const CLI = join(APP, "scripts", "mutation", "survivors-cli.ts");
  const TSX = join(APP, "node_modules", "tsx", "dist", "cli.mjs");
  let dir = "";
  const write = (name: string, report: unknown) => {
    const path = join(dir, name);
    writeFileSync(path, JSON.stringify(report));
    return path;
  };
  const exitOf = async (...args: string[]) => {
    try {
      await run(process.execPath, [TSX, CLI, ...args], { cwd: APP });
      return { code: 0, stderr: "" };
    } catch (error) {
      const failed = error as { code: number; stderr: string };
      return { code: failed.code, stderr: failed.stderr };
    }
  };

  test("M3f-2: a report that is missing is named, rather than added up as if it were empty", () => {
    dir = mkdtempSync(join(tmpdir(), "steelman-parts-"));
    try {
      const first = write("part-1.json", one("Killed"));
      expect(() => readReports([first, join(dir, "part-2.json")])).toThrow(/part-2\.json/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("M3f-2: missed breaks have an exit code of their own, apart from a crash or a missing report", async () => {
    dir = mkdtempSync(join(tmpdir(), "steelman-parts-"));
    try {
      expect((await exitOf(write("caught.json", one("Killed")))).code).toBe(0);
      expect((await exitOf(write("missed.json", one("Survived")))).code).toBe(MISSED_EXIT_CODE);
      const missing = await exitOf(write("caught2.json", one("Killed")), join(dir, "part-6.json"));
      expect(missing.code).not.toBe(0);
      expect(missing.code).not.toBe(MISSED_EXIT_CODE);
      expect(missing.stderr).toContain("part-6.json");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);
});
