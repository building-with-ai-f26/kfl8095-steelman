import { execFile } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { describe, expect, test } from "vitest";
import { type PartReport, checkParts, filesToMutate, partsIn, planShards, shardConfig, topLevelBlocks } from "../scripts/mutation/shards.ts";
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

  test("M3f-2: a part's settings are the run's own, with only what to break narrowed to that part", () => {
    const base = JSON.parse(readFileSync(join(APP, "stryker.config.json"), "utf8"));
    const config = shardConfig(base, ["shared/src/api.ts:2-2", "server/src/votes.ts:4-9"]);

    expect(config).toEqual({ ...base, mutate: ["shared/src/api.ts:2-2", "server/src/votes.ts:4-9"] });
  });
});

// The parts must fit together before their reports are added up: one count, every part there, each break in the
// part the planner gave it, and none in two. Otherwise some breaks would run twice and others never, every part
// would pass, and the score would look complete.
describe("the parts, checked before they're added up", () => {
  const sources: Record<string, string> = { "a.ts": SOURCE, "b.ts": SOURCE.repeat(3) };
  // One break at the first line of each of the part's statements, as Stryker's report has them.
  const reportFor = (mutate: readonly string[]): PartReport["report"] => {
    const files: PartReport["report"]["files"] = {};
    for (const range of mutate) {
      const [, file, start] = /^(.*):(\d+)-\d+$/.exec(range)!;
      const line = Number(start);
      (files[file!] ??= { mutants: [] }).mutants.push({ mutatorName: "X", replacement: "y", location: { start: { line, column: 1 }, end: { line, column: 2 } } });
    }
    return { files };
  };
  const partsOf = (count: number, labelled = count) => planShards(sources, count).map((shard, n) => ({ part: n + 1, count: labelled, report: reportFor(shard.mutate) }));

  test("M3f-2: parts split by the planner for their count fit together", () => {
    expect(checkParts(partsOf(3), sources)).toEqual([]);
  });

  test("M3f-2: the same break in two parts is refused", () => {
    const parts = partsOf(3);
    const [file, entry] = Object.entries(parts[0]!.report.files)[0]!;
    (parts[1]!.report.files[file] ??= { mutants: [] }).mutants.push(entry.mutants[0]!);

    expect(checkParts(parts, sources).join("\n")).toMatch(/in parts 1 and 2/);
  });

  test("M3f-2: parts split for a different count are refused, whether labelled so or not", () => {
    const mixed = [...partsOf(3).slice(0, 2), { ...partsOf(4)[2]!, count: 4 }];
    expect(checkParts(mixed, sources).join("\n")).toMatch(/different counts/);

    // Split for two parts but labelled as three: part 2's breaks aren't where the planner puts part 2 of 3.
    const relabelled = [...partsOf(2, 3), partsOf(3)[2]!];
    expect(checkParts(relabelled, sources).join("\n")).toMatch(/Part 2 of 3 holds a break outside its statements/);
  });

  test("M3f-2: a missing part is named", () => {
    const parts = partsOf(3);
    expect(checkParts([parts[0]!, parts[2]!], sources)).toEqual(["Part 2 of 3 is missing."]);
  });

  test("M3f-2: the report step finds the parts by their folders, and refuses a set with one missing", async () => {
    const dir = mkdtempSync(join(tmpdir(), "steelman-parts-"));
    try {
      for (const name of ["mutation-report-1-of-3", "mutation-report-3-of-3"]) {
        mkdirSync(join(dir, name));
        writeFileSync(join(dir, name, "mutation.json"), JSON.stringify({ schemaVersion: "2", files: {} }));
      }
      expect(partsIn(dir).map(({ part, count }) => [part, count])).toEqual([
        [1, 3],
        [3, 3],
      ]);
      const run = promisify(execFile);
      const cli = join(APP, "scripts", "mutation", "survivors-cli.ts");
      const failed = await run(process.execPath, [join(APP, "node_modules", "tsx", "dist", "cli.mjs"), cli, "--parts", dir], { cwd: APP }).then(
        () => ({ code: 0, stderr: "" }),
        (error: { code: number; stderr: string }) => error,
      );
      expect(failed.code).not.toBe(0);
      expect(failed.code).not.toBe(MISSED_EXIT_CODE);
      expect(failed.stderr).toContain("Part 2 of 3 is missing.");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);

  test("M3f-2: the workflow names the number of parts once, in the matrix, and everything else follows it", () => {
    const workflow = readFileSync(join(APP, "..", ".github", "workflows", "nightly.yml"), "utf8");
    const matrix = /^ {8}part: \[([\d, ]+)\]$/m.exec(workflow);
    expect(matrix).not.toBeNull();
    const parts = matrix![1]!.split(",").map(Number);
    expect(parts).toEqual(parts.map((_, n) => n + 1));
    expect(parts.length).toBeGreaterThanOrEqual(6);
    expect(workflow).toContain("name: mutation testing ${{ matrix.part }}/${{ strategy.job-total }}");
    expect(workflow).toContain("scripts/mutation/shards.ts ${{ matrix.part }} ${{ strategy.job-total }} stryker.part.json");
    expect(workflow).toContain("name: mutation-report-${{ matrix.part }}-of-${{ strategy.job-total }}");
    expect(workflow).toContain("survivors-cli.ts --parts reports/parts");
    // No other count written out.
    expect(workflow).not.toMatch(/-of-\d|\{1\.\.\d+\}/);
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
