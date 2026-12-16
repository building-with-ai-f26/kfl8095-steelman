// Splits the nightly mutation run into parts that run side by side (M3f-2;
// .github/workflows/nightly.yml). On one runner the run needed about 95
// minutes by December 16, past its 60-minute limit. Most of that went to
// "static" breaks, in code that runs as a module loads, which Stryker can only
// judge by running every test.
//
// Each part breaks whole top-level statements of the files stryker.config.json
// names, so a break is never split between parts, lost, or tested twice. The
// statements are dealt out by size, biggest first, each to the part with the
// least code so far, so the parts take about as long and each holds pieces of
// every file. Everything else about the run stays as stryker.config.json says.
//
//   npx tsx scripts/mutation/shards.ts <part> <parts> <out.json>   (from app/; part counts from 1)
//
// It writes that part's Stryker settings to <out.json>, which
// `npm run test:mutation -- <out.json>` then runs.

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
}

export interface Shard {
  /** Stryker mutation ranges, "file:start-end". */
  mutate: string[];
  weight: number;
}

/** A file's top-level statements, as whole lines; statements that share a line are one block. */
export function topLevelBlocks(source: string): Block[] {
  const file = ts.createSourceFile("part.ts", source, ts.ScriptTarget.Latest, true);
  const blocks: Block[] = [];
  for (const statement of file.statements) {
    const start = file.getLineAndCharacterOfPosition(statement.getStart(file)).line + 1;
    const end = file.getLineAndCharacterOfPosition(statement.getEnd()).line + 1;
    const weight = statement.getText(file).replace(/\/\/.*$|\/\*[\s\S]*?\*\//gm, "").replace(/\s+/g, "").length;
    const last = blocks.at(-1);
    if (last && start <= last.end) {
      last.end = Math.max(last.end, end);
      last.weight += weight;
    } else blocks.push({ start, end, weight });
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

/** Deals every file's blocks out to `count` parts, biggest first, each to the lightest part. */
export function planShards(sources: Record<string, string>, count: number): Shard[] {
  const blocks = Object.keys(sources)
    .sort()
    .flatMap((file) => topLevelBlocks(sources[file]!).map((block) => ({ file, ...block })))
    .sort((a, b) => b.weight - a.weight || a.file.localeCompare(b.file) || a.start - b.start);
  const shards: Shard[] = Array.from({ length: count }, () => ({ mutate: [], weight: 0 }));
  for (const block of blocks) {
    const lightest = shards.reduce((best, shard) => (shard.weight < best.weight ? shard : best));
    lightest.mutate.push(`${block.file}:${block.start}-${block.end}`);
    lightest.weight += block.weight;
  }
  return shards;
}

/** One part's Stryker settings: the run's own, with `mutate` narrowed to the part. */
export function shardConfig<T extends object>(base: T, mutate: readonly string[]): T & { mutate: string[] } {
  return { ...base, mutate: [...mutate] };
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
  const sources = Object.fromEntries(filesToMutate(root, base.mutate).map((file) => [file, readFileSync(join(root, file), "utf8")]));
  const shard = planShards(sources, count)[index - 1]!;
  writeFileSync(out, `${JSON.stringify(shardConfig(base, shard.mutate), null, 2)}\n`);
  console.log(`Part ${index} of ${count}: ${shard.mutate.length} statements from ${new Set(shard.mutate.map((range) => range.split(":")[0])).size} files, ${shard.weight} characters of code, written to ${out}.`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
