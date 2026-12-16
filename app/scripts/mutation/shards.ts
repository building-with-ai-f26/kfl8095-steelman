// Splits the nightly mutation run into parts that run side by side (M3f-2;
// .github/workflows/nightly.yml). On one runner the run needed about 95
// minutes by December 16, past its 60-minute limit. Most of that went to
// "static" breaks, in code that runs outside any one test, which Stryker can
// only judge by running every test.
//
// Each part breaks whole top-level statements of the files stryker.config.json
// names, so a break is never split between parts, lost, or tested twice. The
// slow statements are dealt out first, slowest first, each to the part with the
// least slow work so far. The rest follow, each to the part with the least code
// in all. So the parts take about as long, and each holds pieces of every file.
// Everything else stays as stryker.config.json says.
//
// Which statements are slow comes from the last full run, when there is one:
// its reports say which breaks were static, and a statement's slow work is how
// many it held. Its name finds it again after lines move. The first trial
// (December 16) showed why: a part's time followed its static breaks, and two
// thirds of them were in functions the tests' setup calls, such as
// setAssessment, which nothing in the source marks out. With no record, every
// statement that runs as its module loads counts as slow, by its size.
//
//   npx tsx scripts/mutation/shards.ts <part> <parts> <out.json> [record.json]   (from app/; part counts from 1)
//   npx tsx scripts/mutation/shards.ts record <record.json> <mutation.json>...
//
// The first writes that part's Stryker settings to <out.json>, which
// `npm run test:mutation -- <out.json>` then runs. The second writes the record
// the next night uses, from the parts' reports.

import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, sep } from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";
import ts from "typescript";

export interface Block {
  /** First and last line, counted from 1, as Stryker's mutation ranges count them. */
  start: number;
  end: number;
  /** How much code it holds: its characters, less spaces and comments. */
  weight: number;
  /** Whether it runs as its module loads, which Stryker can only judge by running every test. */
  loads: boolean;
  /** Its declared names, joined by "+", or its code when it declares none: the same however its lines move. */
  key: string;
}

/** For each file, how many static breaks each statement held, by its key. */
export type StaticRecord = Record<string, Record<string, number>>;

export interface Shard {
  /** Stryker mutation ranges, "file:start-end". */
  mutate: string[];
  weight: number;
  /** Its slow work: the static breaks the record gives it, or with no record, its code that runs as a module loads. */
  slow: number;
}

/** Functions, types, and imports run nothing as their module loads; anything else does. */
function runsAtLoad(statement: ts.Statement): boolean {
  return !(ts.isFunctionDeclaration(statement) || ts.isInterfaceDeclaration(statement) || ts.isTypeAliasDeclaration(statement) || ts.isImportDeclaration(statement));
}

/** What a statement declares, or failing that, its code. */
function keyOf(statement: ts.Statement, file: ts.SourceFile, code: string): string {
  if (ts.isVariableStatement(statement)) return statement.declarationList.declarations.map((one) => one.name.getText(file)).join("+");
  const name = (statement as { name?: ts.Node }).name;
  return name ? name.getText(file) : code;
}

/** A file's top-level statements, as whole lines; statements that share a line are one block. */
export function topLevelBlocks(source: string): Block[] {
  const file = ts.createSourceFile("part.ts", source, ts.ScriptTarget.Latest, true);
  const blocks: Block[] = [];
  for (const statement of file.statements) {
    const start = file.getLineAndCharacterOfPosition(statement.getStart(file)).line + 1;
    const end = file.getLineAndCharacterOfPosition(statement.getEnd()).line + 1;
    const code = statement.getText(file).replace(/\/\/.*$|\/\*[\s\S]*?\*\//gm, "").replace(/\s+/g, "");
    const weight = code.length;
    const loads = runsAtLoad(statement);
    const key = keyOf(statement, file, code);
    const last = blocks.at(-1);
    if (last && start <= last.end) {
      last.end = Math.max(last.end, end);
      last.weight += weight;
      last.loads ||= loads;
      last.key += `+${key}`;
    } else blocks.push({ start, end, weight, loads, key });
  }
  return blocks;
}

/** The files Stryker's `mutate` patterns name: plain paths, `dir/**\/*.ts` globs, and `!path` exclusions. Sorted. */
export function filesToMutate(root: string, patterns: readonly string[]): string[] {
  const chosen = new Set<string>();
  for (const pattern of patterns) {
    const excluded = pattern.startsWith("!");
    const path = excluded ? pattern.slice(1) : pattern;
    const glob = /^(.*)\/\*\*\/\*(\.\w+)$/.exec(path);
    const found = glob
      ? (readdirSync(join(root, glob[1]!), { recursive: true }) as string[]).map((file) => `${glob[1]}/${file.split(sep).join("/")}`).filter((file) => file.endsWith(glob[2]!))
      : existsSync(join(root, path))
        ? [path]
        : [];
    for (const file of found) {
      if (excluded) chosen.delete(file);
      else chosen.add(file);
    }
  }
  return [...chosen].sort();
}

/** Deals every file's blocks out to `count` parts: first the slow ones, slowest first, each to the part with the least slow work; then the rest, biggest first, each to the lightest part. */
export function planShards(sources: Record<string, string>, count: number, record?: StaticRecord): Shard[] {
  const blocks = Object.keys(sources)
    .sort()
    .flatMap((file) =>
      topLevelBlocks(sources[file]!).map((block) => ({ file, ...block, slow: record ? (record[file]?.[block.key] ?? 0) : block.loads ? block.weight : 0 })),
    )
    .sort((a, b) => b.slow - a.slow || b.weight - a.weight || a.file.localeCompare(b.file) || a.start - b.start);
  const shards: Shard[] = Array.from({ length: count }, () => ({ mutate: [], weight: 0, slow: 0 }));
  const deal = (block: (typeof blocks)[number], by: (shard: Shard) => number) => {
    const lightest = shards.reduce((best, shard) => (by(shard) < by(best) ? shard : best));
    lightest.mutate.push(`${block.file}:${block.start}-${block.end}`);
    lightest.weight += block.weight;
    lightest.slow += block.slow;
  };
  for (const block of blocks.filter((one) => one.slow > 0)) deal(block, (shard) => shard.slow);
  for (const block of blocks.filter((one) => one.slow === 0)) deal(block, (shard) => shard.weight);
  return shards;
}

/** The record for the next night, from Stryker's reports: each file's static breaks, counted by the statement that holds them. */
export function staticRecord(reports: readonly { files: Record<string, { source: string; mutants: { static?: boolean; location: { start: { line: number } } }[] }> }[]): StaticRecord {
  const record: StaticRecord = {};
  for (const report of reports) {
    for (const [file, { source, mutants }] of Object.entries(report.files)) {
      const blocks = topLevelBlocks(source);
      for (const mutant of mutants) {
        if (!mutant.static) continue;
        const line = mutant.location.start.line;
        const block = blocks.find((one) => one.start <= line && line <= one.end);
        if (!block) continue;
        const counts = (record[file] ??= {});
        counts[block.key] = (counts[block.key] ?? 0) + 1;
      }
    }
  }
  return record;
}

/** One part's Stryker settings: the run's own, with `mutate` narrowed to the part. */
export function shardConfig<T extends object>(base: T, mutate: readonly string[]): T & { mutate: string[] } {
  return { ...base, mutate: [...mutate] };
}

function main(): void {
  const args = process.argv.slice(2);
  if (args[0] === "record") {
    const [, out, ...reports] = args;
    if (!out || reports.length === 0) throw new Error("Usage: shards.ts record <record.json> <mutation.json>...");
    const record = staticRecord(reports.map((path) => JSON.parse(readFileSync(path, "utf8"))));
    writeFileSync(out, `${JSON.stringify(record, null, 2)}\n`);
    const breaks = Object.values(record).flatMap((counts) => Object.values(counts)).reduce((sum, n) => sum + n, 0);
    console.log(`Recorded ${breaks} static breaks in ${Object.keys(record).length} files, written to ${out}.`);
    return;
  }
  const [part, parts, out, recordPath] = args;
  const index = Number(part);
  const count = Number(parts);
  if (!out || !Number.isInteger(index) || !Number.isInteger(count) || index < 1 || index > count) {
    throw new Error("Usage: shards.ts <part> <parts> <out.json> [record.json], with 1 ≤ part ≤ parts");
  }
  const root = process.cwd();
  const base = JSON.parse(readFileSync(join(root, "stryker.config.json"), "utf8")) as { mutate: string[] };
  const sources = Object.fromEntries(filesToMutate(root, base.mutate).map((file) => [file, readFileSync(join(root, file), "utf8")]));
  const record = recordPath && existsSync(recordPath) ? (JSON.parse(readFileSync(recordPath, "utf8")) as StaticRecord) : undefined;
  const shard = planShards(sources, count, record)[index - 1]!;
  writeFileSync(out, `${JSON.stringify(shardConfig(base, shard.mutate), null, 2)}\n`);
  const files = new Set(shard.mutate.map((range) => range.split(":")[0])).size;
  const slow = record ? `${shard.slow} static breaks last time, by ${recordPath}` : `${shard.slow} characters that run as a module loads (no record of a last run)`;
  console.log(`Part ${index} of ${count}: ${shard.mutate.length} statements from ${files} files, ${shard.weight} characters of code, ${slow}, written to ${out}.`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
