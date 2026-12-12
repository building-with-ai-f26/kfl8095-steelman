// The slice (M4a-2, K-02): for each pair of a wording and its source, read the
// source under M4a-1's rules, ask each model for a verdict, check its quote,
// and write one row for each pair and model. Everything outside is passed in:
// the network, the clock, the random tag, the send, and the PDF converter.
// scripts/ai-slice.ts is the command line that passes in the real ones, and
// the tests pass in saved pages and written answers.
//
// Spending stays under the limit: before each request, the script checks
// that the money spent so far plus this request's worst case fits, and after
// each answer it adds what OpenRouter says it cost, or the worst case when it
// doesn't say.

import { mkdirSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { Clock } from "@steelman/shared";
import type { Resolved } from "./address.ts";
import { cell, toCsvText, toMarkdownText, type CellValue } from "./cells.ts";
import { fetchSource, type Network, type RawResponse } from "./fetch-source.ts";
import { FETCH_LIMITS, type FetchLimits, type NotReadReason } from "./limits.ts";
import {
  buildCheckRequest,
  computedCost,
  type CheckContext,
  readCheckAnswer,
  tagCollides,
  toVerdict,
  worstCaseCost,
  type CheckOutcome,
  type Effort,
  type ModelPrice,
  type Send,
  type Verdict,
} from "./model.ts";
import { checkQuote } from "./quote.ts";
import { readSource, type ReadResult } from "./reading.ts";

export type Pair = {
  pairId: string;
  wording: string;
  source: string;
  /** The person's verdict, or null when the pair isn't labeled yet. */
  label: Verdict | null;
  labelBy: string;
  /** What kind of source the builder says it is, or empty. */
  kind: string;
  /** Filled for a pair built to be hard (M4a-3), such as a preview or a sign-in page. */
  hardKind: string;
  /** The board's question and the wording's side, from the optional question and side columns, or none when both are empty. */
  context?: CheckContext;
};

const PAIR_COLUMNS = ["pair_id", "wording", "source", "label", "label_by", "kind", "hard_kind"] as const;
const REQUIRED_COLUMNS = ["pair_id", "wording", "source"] as const;
/**
 * The wording's context (M4e-5), read when the file has these columns. The sentence about a missing column still names
 * only PAIR_COLUMNS, which a test from M4a pins; eval/README.md names these two.
 */
const CONTEXT_COLUMNS = ["question", "side"] as const;

/** Reads CSV per RFC 4180: quoted fields may hold commas, quote marks, and line breaks. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  let k = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  for (; k < text.length; k += 1) {
    const char = text[k]!;
    if (quoted) {
      if (char === '"' && text[k + 1] === '"') {
        field += '"';
        k += 1;
      } else if (char === '"') quoted = false;
      else field += char;
    } else if (char === '"' && field === "") quoted = true;
    else if (char === ",") {
      row.push(field);
      field = "";
    } else if (char === "\n" || char === "\r") {
      if (char === "\r" && text[k + 1] === "\n") k += 1;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else field += char;
  }
  if (quoted) throw new Error("The file of pairs ends inside a quoted field, so a closing quote mark is missing.");
  if (field !== "" || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((cells) => !(cells.length === 1 && cells[0] === ""));
}

/** Reads a file of pairs. A bad label or a repeated id stops the run before anything is fetched, and the error names the line. */
export function parsePairs(text: string, fileName = "the file of pairs"): Pair[] {
  const [header, ...rows] = parseCsv(text);
  if (!header) throw new Error(`${fileName} is empty.`);
  const names = header.map((name) => name.trim().toLowerCase());
  for (const required of REQUIRED_COLUMNS) {
    if (!names.includes(required)) throw new Error(`${fileName} has no ${required} column. It needs ${REQUIRED_COLUMNS.join(", ")}, and may have ${PAIR_COLUMNS.slice(3).join(", ")}.`);
  }
  const at = (cells: string[], name: string) => {
    const index = names.indexOf(name);
    return index === -1 ? "" : (cells[index] ?? "").trim();
  };
  const seen = new Set<string>();
  return rows.map((cells, index) => {
    const line = `row ${index + 2} of ${fileName}`;
    const pairId = at(cells, "pair_id");
    if (pairId === "") throw new Error(`The pair on ${line} has no pair_id.`);
    if (seen.has(pairId)) throw new Error(`The pair_id ${pairId} on ${line} is used twice.`);
    seen.add(pairId);
    const rawLabel = at(cells, "label");
    const label = rawLabel === "" ? null : toVerdict(rawLabel);
    if (rawLabel !== "" && label === null) {
      throw new Error(`The label "${rawLabel}" on ${line} isn't one of: supports, partly, doesn't support, not enough to judge.`);
    }
    const [question, side] = CONTEXT_COLUMNS.map((name) => at(cells, name)) as [string, string];
    return {
      pairId,
      wording: at(cells, "wording"),
      source: at(cells, "source"),
      label,
      labelBy: at(cells, "label_by"),
      kind: at(cells, "kind"),
      hardKind: at(cells, "hard_kind"),
      ...(question !== "" || side !== "" ? { context: { question, side } } : {}),
    };
  });
}

/** Saved pages answer for names ending in .test, so a test or a hard pair needs no network. */
export const SAVED_PAGES_SUFFIX = ".test";
/** A public address the saved names resolve to, so the address rule still runs on every saved address. */
export const SAVED_PAGES_ADDRESS = "8.8.8.8";

const SAVED_TYPES: Record<string, string> = { ".html": "text/html; charset=utf-8", ".htm": "text/html; charset=utf-8", ".txt": "text/plain; charset=utf-8", ".pdf": "application/pdf" };

function savedReply(status: number, contentType: string, body: Uint8Array): RawResponse {
  return {
    status,
    headers: { "content-type": contentType, "content-length": String(body.length) },
    body: {
      async *[Symbol.asyncIterator]() {
        if (body.length > 0) yield body;
      },
    },
    cancel() {},
  };
}

/**
 * A network where a name ending in .test is served from a folder of saved pages: the page
 * http://any.test/preview.html is the file preview.html. A file that isn't there answers 404.
 * Every other name goes to the network given, which is the real one when the builder runs it.
 */
export function withSavedPages(dir: string, other: Network): Network {
  const saved = (host: string) => host.endsWith(SAVED_PAGES_SUFFIX);
  return {
    localAddresses: other.localAddresses,
    resolve: (host, signal) => (saved(host) ? Promise.resolve([{ address: SAVED_PAGES_ADDRESS, family: 4 }] as Resolved[]) : other.resolve(host, signal)),
    connect: async (url, pinned, signal) => {
      if (!saved(url.hostname)) return other.connect(url, pinned, signal);
      const name = decodeURIComponent(url.pathname.replace(/^\//, ""));
      // Only a plain file name in the folder itself, so an address can't reach anything else.
      if (!/^[\w][\w.-]*$/.test(name) || name.includes("..")) return savedReply(404, "text/html", new Uint8Array());
      const type = SAVED_TYPES[name.slice(name.lastIndexOf(".")).toLowerCase()] ?? "application/octet-stream";
      try {
        return savedReply(200, type, new Uint8Array(await readFile(join(dir, name))));
      } catch {
        return savedReply(404, "text/html", new Uint8Array());
      }
    },
  };
}

export const TABLE_COLUMNS = [
  "pair_id",
  "set",
  "hard_kind",
  "label_by",
  "model",
  "provider",
  "response_model",
  "generation_id",
  "effort",
  "source",
  "final_url",
  "kind",
  "read",
  "not_read_reason",
  "detail",
  "bytes",
  "text_chars",
  "text_cut",
  "html_cut",
  "text_sha256",
  "fetch_ms",
  "model_ms",
  "verdict",
  "quote_found",
  "final_verdict",
  "label",
  "agrees",
  "status",
  "failure_kind",
  "answer_cut",
  "input_tokens",
  "output_tokens",
  "reasoning_tokens",
  "cost_reported_usd",
  "cost_computed_usd",
  "cost_unknown",
  "cost_usd",
  "basis",
] as const;
export type Column = (typeof TABLE_COLUMNS)[number];

export type RowStatus = "answered" | "dropped" | "not_read" | "failed" | "not_run";

/** One row of the table, with its raw values. The summary in M4a-3 reads these. */
export type SliceRow = {
  pair_id: string;
  set: "real" | "hard";
  hard_kind: string;
  label_by: string;
  model: string;
  provider: string;
  response_model: string;
  generation_id: string;
  effort: Effort;
  source: string;
  final_url: string;
  kind: string;
  read: boolean;
  not_read_reason: NotReadReason | "";
  detail: string;
  bytes: number;
  text_chars: number;
  text_cut: boolean;
  html_cut: boolean;
  text_sha256: string;
  fetch_ms: number;
  model_ms: number | null;
  verdict: Verdict | "";
  /** "yes", or why the quote was dropped, or empty when the verdict needs no quote. */
  quote_found: string;
  final_verdict: Verdict | "";
  label: Verdict | "";
  agrees: "yes" | "no" | "n/a";
  status: RowStatus;
  failure_kind: string;
  answer_cut: boolean;
  /** The token counts, or null when the request never got an answer. */
  input_tokens: number | null;
  output_tokens: number | null;
  reasoning_tokens: number | null;
  cost_reported_usd: number | null;
  cost_computed_usd: number | null;
  cost_unknown: boolean;
  /**
   * What a person would be charged: the reported cost for an answered row, and
   * 0 for any other row, since a person is charged nothing for those. It is
   * null, an empty cell, for an answered row whose cost OpenRouter didn't
   * report; that row has cost_unknown set and the spending counts its worst case.
   */
  cost_usd: number | null;
  basis: string;
};

const USD_COLUMNS: ReadonlySet<Column> = new Set(["cost_reported_usd", "cost_computed_usd", "cost_usd"]);
const COUNT_COLUMNS: ReadonlySet<Column> = new Set(["bytes", "text_chars", "fetch_ms", "model_ms", "input_tokens", "output_tokens", "reasoning_tokens"]);

export function rowCells(row: SliceRow): string[] {
  return TABLE_COLUMNS.map((column) => cell(row[column] as CellValue, USD_COLUMNS.has(column) ? "usd" : COUNT_COLUMNS.has(column) ? "count" : "text"));
}

export function toCsv(rows: readonly SliceRow[]): string {
  return toCsvText(TABLE_COLUMNS, rows.map(rowCells));
}

export function toMarkdown(rows: readonly SliceRow[]): string {
  return toMarkdownText(TABLE_COLUMNS, rows.map(rowCells));
}

/** How a source came out, once for each address. */
type Reading = ReadResult & { bytes: number; fetchMs: number };

function sourceKind(pair: Pair, reading: Reading): string {
  if (pair.kind !== "") return pair.kind;
  const type = reading.contentType.toLowerCase();
  if (type.startsWith("application/pdf")) return "pdf";
  if (type.startsWith("text/plain")) return "text";
  if (type.includes("html")) return "html";
  return "";
}

export type SliceInput = {
  pairs: readonly Pair[];
  models: readonly ModelPrice[];
  effort: Effort;
  limitUsd: number;
  net: Network;
  clock: Clock;
  /** A new random tag for each request, such as 18 hex characters. */
  newTag: () => string;
  send: Send;
  pdfToText?: (body: Uint8Array) => Promise<string>;
  limits?: FetchLimits;
  /** Called as each source is read and each row is written, so a long run shows progress. */
  onProgress?: (message: string) => void;
};

export type SliceResult = {
  rows: SliceRow[];
  /** Each saved text by its sha256, for texts/<sha256>.txt. */
  texts: Map<string, string>;
  /** Each pair's saved text, by its sha256. */
  textByPair: Record<string, string>;
  /** The sum of every request's worst case, said before anything is sent. */
  worstCaseUsd: number;
  spentUsd: number;
  /** Why the run stopped early, or null when every row ran. */
  stopped: string | null;
};

const TAG_DRAWS = 5;

/** Reads every distinct source once, before any model is asked, so whether a source was read never depends on spending. */
async function readAll(input: SliceInput): Promise<Map<string, Reading>> {
  const readings = new Map<string, Reading>();
  for (const pair of input.pairs) {
    if (readings.has(pair.source)) continue;
    const fetched = await fetchSource(pair.source, input.net, input.clock, input.limits ?? FETCH_LIMITS);
    let result: ReadResult;
    try {
      result = await readSource(fetched, { pdfToText: input.pdfToText });
    } catch (error) {
      // The PDF converter failed or was stopped at its time limit.
      const reason = (error as { reason?: unknown }).reason === "timeout" ? "timeout" : "unsupported_kind";
      const detail = error instanceof Error ? error.message : "The source couldn't be turned into text.";
      result = { read: false, reason, detail, finalUrl: fetched.finalUrl, contentType: fetched.contentType, textChars: 0, text: "", sha256: null, textBytes: 0, cut: false };
    }
    readings.set(pair.source, { ...result, bytes: fetched.bytes, fetchMs: fetched.fetchMs });
    input.onProgress?.(result.read ? `Read ${pair.source}.` : `Couldn't read ${pair.source}: ${result.detail}`);
  }
  return readings;
}

function baseRow(pair: Pair, model: ModelPrice, effort: Effort, reading: Reading): SliceRow {
  return {
    pair_id: pair.pairId,
    set: pair.hardKind === "" ? "real" : "hard",
    hard_kind: pair.hardKind,
    label_by: pair.labelBy,
    model: model.id,
    provider: "",
    response_model: "",
    generation_id: "",
    effort,
    source: pair.source,
    final_url: reading.finalUrl,
    kind: sourceKind(pair, reading),
    read: reading.read,
    not_read_reason: reading.read ? "" : reading.reason,
    detail: reading.read ? "" : reading.detail,
    bytes: reading.bytes,
    text_chars: reading.textChars,
    text_cut: reading.cut,
    html_cut: reading.read ? reading.htmlCut : false,
    text_sha256: reading.sha256 ?? "",
    fetch_ms: reading.fetchMs,
    model_ms: null,
    verdict: "",
    quote_found: "",
    final_verdict: "",
    label: pair.label ?? "",
    agrees: "n/a",
    status: reading.read ? "not_run" : "not_read",
    failure_kind: "",
    answer_cut: false,
    input_tokens: 0,
    output_tokens: 0,
    reasoning_tokens: 0,
    cost_reported_usd: null,
    cost_computed_usd: null,
    cost_unknown: false,
    cost_usd: 0,
    basis: "",
  };
}

/**
 * How many of the run's checks reached a model, and how many of those carried both a question and a side (M4e-4). A run
 * is an evaluation of the check's prompt only when every one did (summary.ts contextGap).
 */
export function contextCounts(pairs: readonly Pair[], rows: readonly SliceRow[]): { sentToModel: number; withContext: number } {
  const hasContext = new Map(pairs.map((pair) => [pair.pairId, pair.context !== undefined && pair.context.question !== "" && pair.context.side !== ""]));
  const sent = rows.filter((row) => row.model_ms !== null);
  return { sentToModel: sent.length, withContext: sent.filter((row) => hasContext.get(row.pair_id) === true).length };
}

/** The pair's context as buildCheckRequest takes it, or nothing when the pair has none. */
function contextOf(pair: Pair): { context?: CheckContext } {
  return pair.context ? { context: pair.context } : {};
}

function promptBytes(pair: Pair, model: ModelPrice, effort: Effort, reading: Reading): number {
  // The tag's length is fixed, so a stand-in of the same length gives the same size.
  const request = buildCheckRequest({ model: model.id, wording: pair.wording, sourceText: reading.text, finalUrl: reading.finalUrl, effort, tag: "0".repeat(18), ...contextOf(pair) });
  return Buffer.byteLength(JSON.stringify(request), "utf8");
}

export async function runSlice(input: SliceInput): Promise<SliceResult> {
  const readings = await readAll(input);
  const texts = new Map<string, string>();
  const textByPair: Record<string, string> = {};
  for (const pair of input.pairs) {
    const reading = readings.get(pair.source)!;
    if (reading.sha256) {
      texts.set(reading.sha256, reading.text);
      textByPair[pair.pairId] = reading.sha256;
    }
  }

  let worstCaseUsd = 0;
  for (const pair of input.pairs) {
    const reading = readings.get(pair.source)!;
    if (!reading.read) continue;
    for (const model of input.models) worstCaseUsd += worstCaseCost(model.price, promptBytes(pair, model, input.effort, reading));
  }

  input.onProgress?.(`The worst case for every check together is $${worstCaseUsd.toPrecision(4)}, against a limit of $${input.limitUsd}. A check is sent only while its own worst case still fits under the limit.`);

  const rows: SliceRow[] = [];
  let spent = 0;
  let stopped: string | null = null;
  for (const pair of input.pairs) {
    const reading = readings.get(pair.source)!;
    for (const model of input.models) {
      const row = baseRow(pair, model, input.effort, reading);
      rows.push(row);
      if (!reading.read) continue;
      if (stopped !== null) {
        row.detail = stopped;
        continue;
      }
      const worst = worstCaseCost(model.price, promptBytes(pair, model, input.effort, reading));
      if (spent + worst > input.limitUsd) {
        stopped = `The spending limit of $${input.limitUsd} was reached, so this check wasn't sent.`;
        row.detail = stopped;
        continue;
      }

      const texts = [pair.wording, reading.text, pair.context?.question ?? "", pair.context?.side ?? ""];
      let tag = input.newTag();
      for (let draw = 1; draw < TAG_DRAWS && tagCollides(tag, ...texts); draw += 1) tag = input.newTag();
      if (tagCollides(tag, ...texts)) {
        row.status = "failed";
        row.failure_kind = "tag";
        row.detail = `The wording or the source held each of ${TAG_DRAWS} random tags, so nothing was sent.`;
        continue;
      }

      const request = buildCheckRequest({ model: model.id, wording: pair.wording, sourceText: reading.text, finalUrl: reading.finalUrl, effort: input.effort, tag, ...contextOf(pair) });
      const started = input.clock.now().getTime();
      let outcome: CheckOutcome;
      // True when the send threw, so there is no answer and no token count to write.
      let unanswered = false;
      try {
        const { status, json } = await input.send(request);
        outcome = readCheckAnswer(status, json);
      } catch (error) {
        unanswered = true;
        const aborted = error instanceof Error && (error.name === "AbortError" || error.name === "TimeoutError");
        outcome = {
          kind: "failed",
          failureKind: aborted ? "aborted" : "error",
          detail: aborted ? "The request passed its time limit and was stopped." : `The request failed: ${error instanceof Error ? error.message : String(error)}.`,
          usage: { inputTokens: 0, outputTokens: 0, reasoningTokens: 0, reportedUsd: null },
          endpoint: { provider: "", responseModel: "", generationId: "" },
        };
      }
      row.model_ms = input.clock.now().getTime() - started;

      if (outcome.kind === "stop") {
        stopped = `${outcome.detail} The rest of the checks weren't sent.`;
        row.detail = stopped;
        continue;
      }

      row.provider = outcome.endpoint.provider;
      row.response_model = outcome.endpoint.responseModel;
      row.generation_id = outcome.endpoint.generationId;
      if (!unanswered) {
        row.input_tokens = outcome.usage.inputTokens;
        row.output_tokens = outcome.usage.outputTokens;
        row.reasoning_tokens = outcome.usage.reasoningTokens;
        row.cost_computed_usd = computedCost(model.price, outcome.usage);
      } else {
        row.input_tokens = null;
        row.output_tokens = null;
        row.reasoning_tokens = null;
      }
      row.cost_reported_usd = outcome.usage.reportedUsd;
      // Said after the row's own detail, so a dropped or failed row keeps it too.
      let costNote = "";
      if (outcome.usage.reportedUsd === null) {
        // Not knowing isn't the same as free, so the worst case is counted.
        row.cost_unknown = true;
        spent += worst;
      } else {
        spent += outcome.usage.reportedUsd;
        const computed = row.cost_computed_usd ?? 0;
        if (Math.abs(outcome.usage.reportedUsd - computed) > computed * 0.1 && outcome.usage.reportedUsd > 0) {
          costNote = `OpenRouter's cost of $${outcome.usage.reportedUsd} is more than a tenth away from the $${computed.toPrecision(6)} its tokens cost at the price used.`;
        }
        if (outcome.usage.reportedUsd > worst) {
          stopped = `A check cost $${outcome.usage.reportedUsd}, which is more than its worst case of $${worst.toPrecision(6)}, so the run stopped.`;
        }
      }

      if (outcome.kind === "failed") {
        row.status = "failed";
        row.failure_kind = outcome.failureKind;
        row.detail = outcome.detail;
      } else {
        row.verdict = outcome.verdict;
        row.basis = outcome.basis;
        row.answer_cut = outcome.answerCut;
        const needsQuote = outcome.verdict === "supports" || outcome.verdict === "partly";
        const quote = needsQuote ? checkQuote(outcome.quote, reading.text) : null;
        if (quote !== null && quote !== "found") {
          row.status = "dropped";
          row.quote_found = quote;
          row.detail = "The verdict was dropped because its quote isn't in the saved text as the rule requires.";
        } else {
          row.status = "answered";
          row.quote_found = quote === "found" ? "yes" : "";
          row.final_verdict = outcome.verdict;
          row.cost_usd = outcome.usage.reportedUsd;
          if (pair.label !== null) row.agrees = outcome.verdict === pair.label ? "yes" : "no";
        }
      }
      row.detail = [row.detail, costNote].filter((text) => text !== "").join(" ");
      const ended = row.status === "answered" ? "was answered" : row.status === "dropped" ? "was answered, and its verdict was dropped" : "failed";
      input.onProgress?.(`The check of ${pair.pairId} with ${model.id} ${ended}.`);
      if (stopped === null && spent >= input.limitUsd) stopped = `The spending limit of $${input.limitUsd} was reached, so the rest of the checks weren't sent.`;
    }
  }
  return { rows, texts, textByPair, worstCaseUsd, spentUsd: spent, stopped };
}

/**
 * Writes a run to its folder: table.csv and table.md with every row, a run that stopped early
 * included, each saved text as texts/<sha256>.txt, and run.json, which is the facts given
 * about the run with the spending, why it stopped, and which text each pair had.
 */
export function writeRun(outDir: string, result: SliceResult, facts: Record<string, unknown>): void {
  mkdirSync(join(outDir, "texts"), { recursive: true });
  writeFileSync(join(outDir, "table.csv"), toCsv(result.rows));
  writeFileSync(join(outDir, "table.md"), toMarkdown(result.rows));
  for (const [hash, text] of result.texts) writeFileSync(join(outDir, "texts", `${hash}.txt`), text);
  const run = { ...facts, worstCaseUsd: result.worstCaseUsd, spentUsd: result.spentUsd, stopped: result.stopped, textByPair: result.textByPair };
  writeFileSync(join(outDir, "run.json"), `${JSON.stringify(run, null, 2)}\n`);
}
