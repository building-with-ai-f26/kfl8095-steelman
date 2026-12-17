// The drafts' evaluation (M4f-3, K-03), run by hand by the builder:
//
//   npm run ai:drafts -- --limit 2.00
//   npm run ai:drafts -- --ratings reports/ai-drafts/<run>
//   npm run ai:drafts -- --kind wording_sketch --limit 0.50
//   npm run ai:drafts -- --kind argument_sketch --cases evals/drafts-against --limit 0.50
//
// The first form runs the row draft's request on each designed case in
// evals/drafts/ (or --cases, such as evals/private/) and each model in
// --models, through OpenRouter with a plain HTTPS request, replaying each
// case's saved search answer rather than searching. It runs M4a's check
// request on each draft against each source the case cites, and writes a
// rating sheet (sheet.csv), every row (run.json), and a summary to a new
// folder under reports/ai-drafts/. The key comes from OPENROUTER_API_KEY and
// nothing else; the script stops before its first request when the key is
// missing, and it stops sending once its own spending would pass --limit.
//
// The second form reads the filled sheet in that folder back, with its
// run.json, and writes the summary again with the builder's ratings. It
// sends nothing and needs no key.
//
// With --kind wording_sketch or argument_sketch it runs a draft without
// sources on the designed cases of that kind (M4g-9) instead, and writes each
// draft with its count of invented facts (drafts.csv) and a summary of the
// share of drafts that state none.
// The fourth form runs the argument sketch on the cases against
// (evals/drafts-against/, Dec 16): ten invented sides whose requested option
// is to stop something, refuse it, or leave things as they are, where small
// models most often argued for the other option. They have a folder of their
// own, so evals/drafts/ keeps its counts, and the summary counts each draft
// that names the wrong option.
//
// With --kind argument_draft it runs the side's argument draft on the
// invented sides (M4g-6) in one of two modes, chosen with --search: recorded
// (the default) replays each case's saved search answer, and live searches
// the web, which costs searches. Its sheet asks whether each draft repeats an
// argument on the side and whether it is a reason for the side, and --ratings
// reads it back as for the row draft. Without --cases it runs evals/drafts/
// and then evals/drafts-rewrite/, whose cases start at the draft's one rewrite
// (Dec 17), so one summary covers the whole of the side draft's prompts. It
// lists every rewrite beside its first draft in rewrites.csv.
//
// It sends invented rows and pages to OpenRouter and each model's maker. Real
// rows go in evals/private/, which git leaves out, and only the builder runs
// it on them.

import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import process from "node:process";
import { parseArgs } from "node:util";
import { MODELS, OPENROUTER_URL, type ModelPrice } from "../server/src/ai/model.ts";
import { loadSideCases, readSideRatings, runSideDrafts, writeSideRun, type SearchMode, type SideRun } from "./ai-side-drafts-lib.ts";
import { loadCases, loadSketchCases, readRatings, runDrafts, runSketches, summarizeDrafts, writeDraftsRun, writeDraftsSummary, writeSketchRun, type DraftSend, type DraftsRun, type SketchKind } from "./ai-drafts-lib.ts";

const APP = resolve(import.meta.dirname, "..");
const MODEL_TIME_LIMIT_MS = 180_000;

function fail(message: string): never {
  process.stderr.write(`${message}\n`);
  process.exit(1);
}

const OPTIONS = {
  limit: { type: "string" },
  models: { type: "string" },
  cases: { type: "string" },
  out: { type: "string" },
  ratings: { type: "string" },
  kind: { type: "string" },
  search: { type: "string" },
} as const;

function readOptions() {
  try {
    return parseArgs({ options: OPTIONS, strict: true }).values;
  } catch {
    return fail(`The script couldn't read its options, so it sent nothing. It takes ${Object.keys(OPTIONS).map((name) => `--${name}`).join(", ").replace(/, (--\w+)$/, ", and $1")}, each followed by its value.`);
  }
}
const values = readOptions();

if (values.ratings !== undefined) {
  // Reading the builder's ratings back sends nothing.
  const folder = resolve(values.ratings);
  let run: DraftsRun;
  let sheet: string;
  try {
    run = JSON.parse(readFileSync(join(folder, "run.json"), "utf8")) as DraftsRun;
    sheet = readFileSync(join(folder, "sheet.csv"), "utf8");
  } catch {
    fail(`The folder ${values.ratings} doesn't hold a run.json and a sheet.csv from this script.`);
  }
  try {
    // A side draft's run has a mode on each row (M4g-6).
    if (run.rows.some((row) => "mode" in row)) writeSideRun(folder, run as unknown as SideRun, readSideRatings(sheet));
    else writeDraftsSummary(folder, summarizeDrafts(run.rows, readRatings(sheet)));
  } catch (error) {
    fail(error instanceof Error ? error.message : String(error));
  }
  process.stdout.write(`The script wrote the summary with the ratings to ${folder}.\n`);
  process.exit(0);
}

// Every check that can refuse comes before any file is read or anything is sent.
const key = (process.env.OPENROUTER_API_KEY ?? "").trim();
if (key === "") fail("OPENROUTER_API_KEY is not set, so the script sent nothing.");
if (!/^[\x21-\x7e]+$/.test(key)) fail("OPENROUTER_API_KEY holds a character that can't go in a request header, so the script sent nothing.");

const limitUsd = Number(values.limit);
if (values.limit === undefined || !Number.isFinite(limitUsd) || limitUsd <= 0) fail("Give a spending limit in dollars with --limit, for example --limit 2.00.");

let models: ModelPrice[] = [...MODELS];
if (values.models !== undefined) {
  const ids = values.models.split(",").map((id) => id.trim()).filter((id) => id !== "");
  for (const id of ids) if (!MODELS.some((model) => model.id === id)) fail(`The model ${id} has no price in the script, so it can't be checked against the limit.`);
  models = MODELS.filter((model) => ids.includes(model.id));
}

const kind = values.kind ?? "wording_draft";
if (!["wording_draft", "argument_draft", "wording_sketch", "argument_sketch"].includes(kind)) fail(`The kind ${kind} isn't one of wording_draft, argument_draft, wording_sketch, and argument_sketch, so the script sent nothing.`);
const mode = (values.search ?? "recorded") as SearchMode;
if (mode !== "recorded" && mode !== "live") fail(`The search mode ${values.search} isn't recorded or live, so the script sent nothing.`);
const side = kind === "argument_draft";
const sketch = kind === "wording_draft" || side ? null : (kind as SketchKind);

const casesFolder = resolve(values.cases ?? join(APP, "evals", "drafts"));
const sideCases = () => [...loadSideCases(casesFolder), ...(values.cases === undefined && mode === "recorded" ? loadSideCases(join(APP, "evals", "drafts-rewrite")) : [])];
const cases = (() => {
  try {
    return side ? sideCases() : sketch === null ? loadCases(casesFolder) : loadSketchCases(casesFolder, sketch);
  } catch {
    return fail(`The folder of cases ${casesFolder} can't be read, so the script sent nothing.`);
  }
})();
if (cases.length === 0) fail(`The folder of cases ${casesFolder} holds no case of the kind ${kind}, so the script sent nothing.`);

/**
 * The real send: one POST to OpenRouter that follows no redirect and stops at a time limit. An error it throws can hold
 * the key, so runDrafts never reads or prints one: it counts the request's worst case and goes on.
 */
const send: DraftSend = async (request) => {
  const response = await fetch(OPENROUTER_URL, {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(MODEL_TIME_LIMIT_MS),
    headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
    body: JSON.stringify(request),
  });
  const text = await response.text();
  try {
    return { status: response.status, json: JSON.parse(text) as unknown };
  } catch {
    return { status: response.status, json: { error: { message: "OpenRouter's answer wasn't JSON." } } };
  }
};

const runId = new Date().toISOString().replace(/[:.]/g, "-");
const outDir = resolve(values.out ?? join(APP, "reports", "ai-drafts", runId));
process.stderr.write(`Drafting ${cases.length} cases on ${models.length} models, with a limit of $${limitUsd}.\n`);
const newTag = () => randomBytes(9).toString("hex");
if (side) {
  const run = await runSideDrafts({ cases: sideCases(), models, mode, send, newTag, limitUsd, onProgress: (line) => process.stderr.write(`${line}\n`) });
  writeSideRun(outDir, run);
  const spent = `$${run.spentUsd.toFixed(4)}`;
  process.stdout.write(
    run.stopped === null
      ? `The script wrote ${run.rows.length} rows to ${outDir} and spent ${spent}. Fill in sheet.csv, then run it again with --ratings ${outDir}.\n`
      : `The script stopped early and wrote ${run.rows.length} rows to ${outDir} after spending ${spent}. ${run.stopped}\n`,
  );
  process.exit(0);
}
const result =
  sketch === null
    ? await runDrafts({ cases: loadCases(casesFolder), models, send, newTag, limitUsd, onProgress: (line) => process.stderr.write(`${line}\n`) })
    : await runSketches({ kind: sketch, cases: loadSketchCases(casesFolder, sketch), models, send, newTag, limitUsd });
if (sketch === null) writeDraftsRun(outDir, result as DraftsRun);
else writeSketchRun(outDir, sketch, result as Parameters<typeof writeSketchRun>[2]);
const spent = `$${result.spentUsd.toFixed(4)}`;
process.stdout.write(
  result.stopped === null
    ? sketch === null
      ? `The script wrote ${result.rows.length} rows to ${outDir} and spent ${spent}. Fill in sheet.csv, then run it again with --ratings ${outDir}.\n`
      : `The script wrote ${result.rows.length} rows to ${outDir} and spent ${spent}. Read a sample of drafts.csv for strength.\n`
    : `The script stopped early and wrote ${result.rows.length} rows to ${outDir} after spending ${spent}. ${result.stopped}\n`,
);
