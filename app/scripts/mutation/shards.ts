// Splits the nightly mutation run into parts that run side by side (M3f-2;
// .github/workflows/nightly.yml). On one runner the run needed about 95
// minutes by December 16, past its 60-minute limit. Most of that went to
// "static" breaks, in code that runs as a module loads, which Stryker can only
// judge by running every test.
//
// Each part breaks whole top-level statements of the files stryker.config.json
// names, so a break is never split between parts, lost, or tested twice. Code
// that runs as a module loads (anything but a function, a type, or an import)
// is the slow kind, so it is dealt out first, biggest first, each statement to
// the part with the least of it so far. The functions follow, each to the part
// with the least code in all. So the parts take about as long, and each holds
// pieces of every file. Everything else stays as stryker.config.json says.
//
//   npx tsx scripts/mutation/shards.ts <part> <parts> <out.json>   (from app/; part counts from 1)
//
// It writes that part's Stryker settings to <out.json>, which
// `npm run test:mutation -- <out.json>` then runs. Every part works out the
// same split from the checked-out code alone, so the parts can't disagree.
//
// Before the parts' reports are added up, checkParts makes sure they fit
// together (survivors-cli.ts --parts): one count, every part there, each
// break inside the statements the planner gave its part, and none in two.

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
}

export interface Shard {
  /** Stryker mutation ranges, "file:start-end". */
  mutate: string[];
  weight: number;
  /** How much of `weight` runs as a module loads. */
  loadWeight: number;
}

/** Functions, types, and imports run nothing as their module loads; anything else does. */
function runsAtLoad(statement: ts.Statement): boolean {
  return !(ts.isFunctionDeclaration(statement) || ts.isInterfaceDeclaration(statement) || ts.isTypeAliasDeclaration(statement) || ts.isImportDeclaration(statement));
}

/** A file's top-level statements, as whole lines; statements that share a line are one block. */
export function topLevelBlocks(source: string): Block[] {
  const file = ts.createSourceFile("part.ts", source, ts.ScriptTarget.Latest, true);
  const blocks: Block[] = [];
  for (const statement of file.statements) {
    const start = file.getLineAndCharacterOfPosition(statement.getStart(file)).line + 1;
    const end = file.getLineAndCharacterOfPosition(statement.getEnd()).line + 1;
    const weight = statement.getText(file).replace(/\/\/.*$|\/\*[\s\S]*?\*\//gm, "").replace(/\s+/g, "").length;
    const loads = runsAtLoad(statement);
    const last = blocks.at(-1);
    if (last && start <= last.end) {
      last.end = Math.max(last.end, end);
      last.weight += weight;
      last.loads ||= loads;
    } else blocks.push({ start, end, weight, loads });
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

/** Deals every file's blocks out to `count` parts: first what runs at load, then the rest, biggest first, each to the lightest part. */
export function planShards(sources: Record<string, string>, count: number): Shard[] {
  const blocks = Object.keys(sources)
    .sort()
    .flatMap((file) => topLevelBlocks(sources[file]!).map((block) => ({ file, ...block })))
    .sort((a, b) => b.weight - a.weight || a.file.localeCompare(b.file) || a.start - b.start);
  const shards: Shard[] = Array.from({ length: count }, () => ({ mutate: [], weight: 0, loadWeight: 0 }));
  const deal = (block: (typeof blocks)[number], by: (shard: Shard) => number) => {
    const lightest = shards.reduce((best, shard) => (by(shard) < by(best) ? shard : best));
    lightest.mutate.push(`${block.file}:${block.start}-${block.end}`);
    lightest.weight += block.weight;
    if (block.loads) lightest.loadWeight += block.weight;
  };
  for (const block of blocks.filter((one) => one.loads)) deal(block, (shard) => shard.loadWeight);
  for (const block of blocks.filter((one) => !one.loads)) deal(block, (shard) => shard.weight);
  return shards;
}

/** One part's Stryker settings: the run's own, with `mutate` narrowed to the part. */
export function shardConfig<T extends object>(base: T, mutate: readonly string[]): T & { mutate: string[] } {
  return { ...base, mutate: [...mutate] };
}

/** The source of every file stryker.config.json names, from the checkout at `root`. */
export function sourcesToMutate(root: string): Record<string, string> {
  const { mutate } = JSON.parse(readFileSync(join(root, "stryker.config.json"), "utf8")) as { mutate: string[] };
  return Object.fromEntries(filesToMutate(root, mutate).map((file) => [file, readFileSync(join(root, file), "utf8")]));
}

interface Located {
  mutatorName: string;
  replacement?: string;
  location: { start: { line: number; column: number }; end: { line: number; column: number } };
}

/** One part's report, with the part and count its folder names. */
export interface PartReport {
  part: number;
  count: number;
  report: { files: Record<string, { mutants: Located[] }> };
}

/** The parts' folders in `dir`, named as the workflow uploads them: mutation-report-<part>-of-<count>. */
export function partsIn(dir: string): PartReport[] {
  return readdirSync(dir)
    .map((name) => ({ name, match: /^mutation-report-(\d+)-of-(\d+)$/.exec(name) }))
    .filter(({ match }) => match)
    .map(({ name, match }) => {
      const path = join(dir, name, "mutation.json");
      if (!existsSync(path)) throw new Error(`No mutation report at ${path}. A part of the run didn't finish, so the reports can't be added up.`);
      return { part: Number(match![1]), count: Number(match![2]), report: JSON.parse(readFileSync(path, "utf8")) as PartReport["report"] };
    })
    .sort((a, b) => a.part - b.part);
}

/** What keeps the parts from adding up to one run: an empty list when they fit. */
export function checkParts(parts: readonly PartReport[], sources: Record<string, string>): string[] {
  const counts = [...new Set(parts.map((one) => one.count))];
  if (counts.length !== 1) return [`The parts were split for different counts: ${counts.sort((a, b) => a - b).join(" and ")}.`];
  const count = counts[0]!;
  const problems: string[] = [];
  for (let part = 1; part <= count; part++) {
    const found = parts.filter((one) => one.part === part).length;
    if (found === 0) problems.push(`Part ${part} of ${count} is missing.`);
    if (found > 1) problems.push(`Part ${part} of ${count} is there ${found} times.`);
  }
  const plan = planShards(sources, count);
  const seen = new Map<string, number>();
  for (const { part, report } of parts) {
    const ranges = (plan[part - 1]?.mutate ?? []).map((range) => /^(.*):(\d+)-(\d+)$/.exec(range)!).map(([, file, start, end]) => ({ file: file!, start: Number(start), end: Number(end) }));
    for (const [file, { mutants }] of Object.entries(report.files)) {
      for (const mutant of mutants) {
        const { start, end } = mutant.location;
        const where = `${file}:${start.line}:${start.column}`;
        if (!ranges.some((range) => range.file === file && range.start <= start.line && end.line <= range.end)) {
          problems.push(`Part ${part} of ${count} holds a break outside its statements, at ${where}, so it was split by a different plan.`);
        }
        const key = `${where}-${end.line}:${end.column} ${mutant.mutatorName} ${mutant.replacement ?? ""}`;
        const before = seen.get(key);
        if (before !== undefined && before !== part) problems.push(`The break at ${where} (${mutant.mutatorName}) is in parts ${before} and ${part}.`);
        else seen.set(key, part);
      }
    }
  }
  // A wrong plan puts many breaks in the wrong place; the first few say enough.
  return problems.length > 20 ? [...problems.slice(0, 20), `And ${problems.length - 20} more.`] : problems;
}

function main(): void {
  const [part, parts, out] = process.argv.slice(2);
  const index = Number(part);
  const count = Number(parts);
  if (!out || !Number.isInteger(index) || !Number.isInteger(count) || index < 1 || index > count) {
    throw new Error("Usage: shards.ts <part> <parts> <out.json>, with 1 ≤ part ≤ parts");
  }
  const root = process.cwd();
  const base = JSON.parse(readFileSync(join(root, "stryker.config.json"), "utf8")) as { mutate: string[] };
  const shard = planShards(sourcesToMutate(root), count)[index - 1]!;
  writeFileSync(out, `${JSON.stringify(shardConfig(base, shard.mutate), null, 2)}\n`);
  console.log(`Part ${index} of ${count}: ${shard.mutate.length} statements from ${new Set(shard.mutate.map((range) => range.split(":")[0])).size} files, ${shard.weight} characters of code, ${shard.loadWeight} of them run as a module loads, written to ${out}.`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
