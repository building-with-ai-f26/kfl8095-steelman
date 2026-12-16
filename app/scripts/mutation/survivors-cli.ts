// Prints the mutation report as Markdown. Used by the nightly workflow
// (.github/workflows/nightly.yml). Given the reports of the run's parts
// (M3f-2), it adds them up first, and refuses if any is missing.
//
// Exits 0 when every break was caught, MISSED_EXIT_CODE (3) when some went
// unnoticed, and 1 on anything else, such as a missing report or a crash.
//
// With --parts, it reads every mutation-report-<part>-of-<count> folder in
// <dir> and refuses, with exit 1, parts that don't fit together
// (shards.ts, checkParts): a missing part, a break in two parts, or parts
// split for a different count.
//
//   npx tsx scripts/mutation/survivors-cli.ts [reports/mutation/mutation.json ...]   (from app/)
//   npx tsx scripts/mutation/survivors-cli.ts --parts <dir>

import process from "node:process";
import { checkParts, partsIn, sourcesToMutate } from "./shards.ts";
import { MISSED_EXIT_CODE, type Report, asMarkdown, mergeReports, readReport, readReports } from "./survivors.ts";

function reports(): Report[] {
  const args = process.argv.slice(2);
  if (args[0] !== "--parts") return readReports(args.length > 0 ? args : ["reports/mutation/mutation.json"]);
  if (!args[1]) throw new Error("Usage: survivors-cli.ts --parts <dir>");
  const parts = partsIn(args[1]);
  if (parts.length === 0) throw new Error(`No parts' reports in ${args[1]}.`);
  const problems = checkParts(parts, sourcesToMutate(process.cwd()));
  if (problems.length > 0) throw new Error(`The parts don't add up to one run, so there is no score:\n${problems.join("\n")}`);
  return parts.map((one) => one.report as Report);
}

const summary = readReport(mergeReports(reports()));
process.stdout.write(asMarkdown(summary));
process.exitCode = summary.survivors.length > 0 ? MISSED_EXIT_CODE : 0;
