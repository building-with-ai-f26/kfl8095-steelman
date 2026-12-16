// Prints the mutation report as Markdown. Used by the nightly workflow
// (.github/workflows/nightly.yml). Given the reports of the run's parts
// (M3f-2), it adds them up first, and refuses if any is missing.
//
// Exits 0 when every break was caught, MISSED_EXIT_CODE (3) when some went
// unnoticed, and 1 on anything else, such as a missing report or a crash.
//
//   npx tsx scripts/mutation/survivors-cli.ts [reports/mutation/mutation.json ...]   (from app/)

import process from "node:process";
import { MISSED_EXIT_CODE, asMarkdown, mergeReports, readReport, readReports } from "./survivors.ts";

const paths = process.argv.length > 2 ? process.argv.slice(2) : ["reports/mutation/mutation.json"];
const summary = readReport(mergeReports(readReports(paths)));
process.stdout.write(asMarkdown(summary));
process.exitCode = summary.survivors.length > 0 ? MISSED_EXIT_CODE : 0;
