// Prints the mutation report as Markdown and exits 1 when any break went
// unnoticed. Used by the nightly workflow (.github/workflows/nightly.yml).
// Given the reports of the run's parts (M3f-2), it adds them up first.
//
//   npx tsx scripts/mutation/survivors-cli.ts [reports/mutation/mutation.json ...]   (from app/)

import { readFileSync } from "node:fs";
import process from "node:process";
import { asMarkdown, mergeReports, readReport } from "./survivors.ts";

const paths = process.argv.length > 2 ? process.argv.slice(2) : ["reports/mutation/mutation.json"];
const summary = readReport(mergeReports(paths.map((path) => JSON.parse(readFileSync(path, "utf8")))));
process.stdout.write(asMarkdown(summary));
process.exitCode = summary.survivors.length > 0 ? 1 : 0;
