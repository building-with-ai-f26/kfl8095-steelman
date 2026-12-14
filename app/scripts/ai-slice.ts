// The AI slice (M4a-2, K-02), run by hand by the builder:
//
//   npm run ai:slice -- --pairs eval/private/pairs.csv --limit 10
//
// It reads each file of pairs, opens each source under M4a-1's rules, asks
// each model for a verdict through OpenRouter with a plain HTTPS request, and
// writes table.csv, table.md, run.json, each saved text, and the summary of
// the four numbers (summary.md and summary.json, M4a-3) to a new folder
// under reports/ai-slice/. summary.json also lists each model's fingerprint,
// so it can be committed as that model's result file (M4e-4). The key comes from OPENROUTER_API_KEY and nothing
// else; the script stops before its first request when the key is missing,
// and it stops sending once its own spending would pass --limit.
//
// A file of pairs needs the columns pair_id, wording, and source, and may
// have label, label_by, kind, hard_kind, question, and side. The question and
// side are the wording's context (M4e-5): the board's question and the side
// the wording argues for, sent between their own tags. The label is one of supports,
// partly, doesn't support, or not enough to judge. A label_by left empty on
// the builder's pairs counts as the builder's. The kind column says preview,
// paywall, or sign_in for a source the builder knows is one, so the summary
// counts it in number 3 even when the reader misses it, and "sign-in" or
// "Paywall" count the same.
//
// It sends real wordings and source text to OpenRouter and each model's
// maker, so only the builder runs it, with pairs the builder chose
// (plans/build-plan.md, M4a-2).

import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import process from "node:process";
import { parseArgs } from "node:util";
import { systemClock } from "../server/src/system.ts";
import { FETCH_LIMITS, MAX_QUOTE_WORDS, MAX_TEXT_BYTES, MAX_TRIES, MIN_QUOTE_WORDS, MIN_TEXT_CHARS, MAX_HTML_CHARS, USER_AGENT } from "../server/src/ai/limits.ts";
import {
  ANSWER_SCHEMA,
  CHECK_PROMPT,
  EFFORT,
  EFFORTS,
  MAX_OUTPUT_TOKENS,
  MODELS,
  OPENROUTER_MODELS_URL,
  OPENROUTER_URL,
  PROVIDER_ROUTING,
  buildCheckRequest,
  checkPrices,
  sha256,
  withKeyHidden,
  type Effort,
  type ModelPrice,
  type Send,
} from "../server/src/ai/model.ts";
import { nodeConnect, nodeLocalAddresses, nodeResolve } from "../server/src/ai/node-network.ts";
import { contextCounts, parsePairs, runSlice, withSavedPages, writeRun, type Pair } from "../server/src/ai/slice.ts";
import { checkFingerprint } from "../server/src/runner/check-model.ts";
import { summarize, writeSummary } from "../server/src/ai/summary.ts";
import { pdfToText } from "./ai-pdf.ts";

const APP = resolve(import.meta.dirname, "..");
const MODEL_TIME_LIMIT_MS = 180_000;

/** The real send: one POST to OpenRouter that follows no redirect, stops at a time limit, and sends no attribution headers. */
function openRouterSend(key: string): Send {
  return async (request) => {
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
}

function fail(message: string): never {
  process.stderr.write(`${message}\n`);
  process.exit(1);
}

function say(message: string): void {
  process.stderr.write(`${message}\n`);
}

const OPTIONS = {
  pairs: { type: "string", multiple: true },
  limit: { type: "string" },
  models: { type: "string" },
  effort: { type: "string" },
  pages: { type: "string" },
  out: { type: "string" },
} as const;
const takes = `It takes ${Object.keys(OPTIONS).map((name) => `--${name}`).join(", ").replace(/, (--\w+)$/, ", and $1")}.`;

/** Reads the options, and refuses with a sentence rather than a stack trace when one is mistyped. */
function readOptions() {
  try {
    return parseArgs({ options: OPTIONS, strict: true }).values;
  } catch (error) {
    const unknown = /option '([^']+)'/i.exec(error instanceof Error ? error.message : "")?.[1];
    return fail(
      (error as { code?: string }).code === "ERR_PARSE_ARGS_UNKNOWN_OPTION" && unknown
        ? `The option ${unknown} isn't one the script knows, so the script sent nothing. ${takes}`
        : `The script couldn't read its options, so it sent nothing. ${takes} Each option is followed by its value.`,
    );
  }
}
const values = readOptions();

// Every check that can refuse comes before any file is read or anything is sent.
const key = (process.env.OPENROUTER_API_KEY ?? "").trim();
if (key === "") fail("OPENROUTER_API_KEY is not set, so the script sent nothing.");
// Only printable characters with no spaces can go in a header. Anything else would make fetch
// refuse the header and put the whole key in its error message.
if (!/^[\x21-\x7e]+$/.test(key)) fail("OPENROUTER_API_KEY holds a character that can't go in a request header, so the script sent nothing.");

const limitUsd = Number(values.limit);
if (values.limit === undefined || !Number.isFinite(limitUsd) || limitUsd <= 0) fail("Give a spending limit in dollars with --limit, for example --limit 0.50.");

const effort = (values.effort ?? EFFORT) as Effort;
if (!(EFFORTS as readonly string[]).includes(effort)) fail(`The effort ${effort} isn't one of ${EFFORTS.join(", ")}.`);

let models: ModelPrice[] = [...MODELS];
if (values.models !== undefined) {
  const ids = values.models.split(",").map((id) => id.trim()).filter((id) => id !== "");
  for (const id of ids) {
    if (!MODELS.some((model) => model.id === id)) fail(`The model ${id} has no price in the script, so it can't be checked against the limit.`);
  }
  models = MODELS.filter((model) => ids.includes(model.id));
}

const pairFiles = values.pairs ?? [];
if (pairFiles.length === 0) fail("Give at least one file of pairs with --pairs, for example --pairs eval/private/pairs.csv.");

const pairs: Pair[] = [];
for (const file of pairFiles) {
  let text: string;
  try {
    text = readFileSync(resolve(file), "utf8");
  } catch {
    fail(`The file of pairs ${file} can't be read, so the script sent nothing.`);
  }
  try {
    pairs.push(...parsePairs(text, file));
  } catch (error) {
    fail(error instanceof Error ? error.message : String(error));
  }
}
const ids = new Set<string>();
for (const pair of pairs) {
  if (ids.has(pair.pairId)) fail(`The pair_id ${pair.pairId} is in more than one file of pairs.`);
  ids.add(pair.pairId);
}

// Names and prices, checked on the day against OpenRouter's public list, which needs no key and costs nothing.
let priceNote = "The prices are the table's, because OpenRouter's list couldn't be read.";
try {
  const response = await fetch(OPENROUTER_MODELS_URL, { redirect: "error", signal: AbortSignal.timeout(30_000) });
  if (!response.ok) throw new Error(`OpenRouter's list answered ${response.status}.`);
  const checked = checkPrices(models, await response.json());
  if (checked.missing.length > 0) fail(`OpenRouter doesn't list ${checked.missing.join(", ")} today, so the script sent nothing. Choose other models with --models.`);
  checked.notes.forEach(say);
  models = checked.models;
  priceNote = "The prices were checked against OpenRouter's list today.";
} catch (error) {
  say(`OpenRouter's list of models couldn't be read (${error instanceof Error ? error.message : String(error)}), so the table's prices are used.`);
}
say(priceNote);

const clock = systemClock;
const started = clock.now();
const runId = started.toISOString().replace(/[:.]/g, "-");
const outDir = resolve(values.out ?? join(APP, "reports", "ai-slice", runId));

const realNetwork = { resolve: nodeResolve, connect: nodeConnect, localAddresses: nodeLocalAddresses() };
const net = values.pages ? withSavedPages(resolve(values.pages), realNetwork) : realNetwork;

// On the laptop the address rule is the only guard (plans/ai-buildout.md §6, the review of December 10).
say("This run opens every source from this machine, so run it on a home or tethered connection, off any VPN and off campus or company networks, and read every address in the file of pairs before it starts.");
say(`Reading ${new Set(pairs.map((pair) => pair.source)).size} sources for ${pairs.length} pairs, then asking ${models.length} models, with a limit of $${limitUsd}.`);
const result = await runSlice({
  pairs,
  models,
  effort,
  limitUsd,
  net,
  clock,
  newTag: () => randomBytes(9).toString("hex"),
  send: withKeyHidden(openRouterSend(key), key),
  pdfToText: (bytes) => pdfToText(bytes),
  onProgress: say,
});

function gitCommit(): string {
  try {
    return execFileSync("git", ["rev-parse", "HEAD"], { cwd: APP, encoding: "utf8" }).trim();
  } catch {
    return "unknown";
  }
}
const commit = gitCommit();
// The template the fingerprint hashes: the runner always sends a context, so its frame is in it (check-model.ts).
const template = buildCheckRequest({ model: "", wording: "", sourceText: "", finalUrl: "", effort, tag: "", context: { question: "", side: "" } });
writeRun(outDir, result, {
  date: started.toISOString(),
  commit,
  pairFiles,
  promptSha256: sha256(CHECK_PROMPT),
  schemaSha256: sha256(JSON.stringify(ANSWER_SCHEMA)),
  requestTemplateSha256: sha256(JSON.stringify(template)),
  models: models.map((model) => ({ id: model.id, price: model.price, priceFrom: model.priceFrom })),
  effort,
  maxOutputTokens: MAX_OUTPUT_TOKENS,
  routing: PROVIDER_ROUTING,
  reading: { fetchLimits: FETCH_LIMITS, maxTries: MAX_TRIES, maxHtmlChars: MAX_HTML_CHARS, minTextChars: MIN_TEXT_CHARS, maxTextBytes: MAX_TEXT_BYTES, minQuoteWords: MIN_QUOTE_WORDS, maxQuoteWords: MAX_QUOTE_WORDS, userAgent: USER_AGENT },
  limitUsd,
});
// Each model's fingerprint goes in summary.json, so the summary can be committed as that model's result file
// (evals/results/<fingerprint>.json), which the guard in test/eval-fingerprint.test.ts asks for (M4e-4).
// How many checks carried the wording's context: summary.md offers a result file only when every one did (M4e-4).
writeSummary(outDir, { ...summarize(result.rows), context: contextCounts(pairs, result.rows), fingerprints: Object.fromEntries(models.map((model) => [model.id, checkFingerprint(model.id, effort)])) });

const spent = `$${result.spentUsd.toFixed(4)}`;
process.stdout.write(
  result.stopped === null
    ? `The script wrote ${result.rows.length} rows to ${outDir} and spent ${spent}.\n`
    : `The script stopped early and wrote ${result.rows.length} rows to ${outDir} after spending ${spent}. ${result.stopped}\n`,
);
