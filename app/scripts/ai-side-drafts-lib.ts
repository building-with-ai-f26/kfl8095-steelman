// The side draft's evaluation harness (M4g-6, K-03, K-02): everything
// scripts/ai-drafts.ts --kind argument_draft does except the network, so
// tests run it with recorded answers and no key.
//
// For each invented side (evals/drafts/side-*.json) and each model it runs
// the argument draft as the runner does (runner/argument-draft.ts), in one of
// two modes. Recorded search replays the case's saved search answer and opens
// its saved pages; live search sends the search request with search on and
// reads each page's text from the answer's own citations, so the script
// itself opens no address. Either way it keeps the first 6 addresses that may
// be opened (candidates.ts), leaves out a private address, a preview, and a
// dead link as the fetcher would, fits the pages to the write step's limit,
// writes, runs the new-idea check, and checks each citation with M4a's
// request, keeping one only when the check says supports with its quote on
// the page. When none is kept and a check said partly, it asks for the one
// rewrite with the app's own request and judges it with the app's own
// judgeRewrite, then checks that page once more, as the runner does.
// Since December 21 the app posts the draft itself when the rewrite isn't
// kept, with its partly supporting pages. The counts here leave that out, so
// they compare with earlier runs.
//
// The cases in evals/drafts-rewrite/ test the rewrite alone. Each gives the
// draft and what its check said, so the run starts at the rewrite and spends
// nothing on a search, a write, or a first check. Their counts have their own
// part of the summary: the claims that could be narrowed and were posted, and
// the ones the model should have given up and that were posted anyway. Every
// row keeps both drafts and every check's words, and rewrites.csv lists them
// for the builder to read.
//
// The rating sheet asks, for each draft, whether it repeats an argument on
// the side and whether it is a reason for the side. The summary gives each
// model's shares for each mode, each with its number of cases, and holds
// only counts, costs, and fingerprints, so it can be committed as the
// argument draft's result file (evals/results/<fingerprint>.json).
//
// Live search differs from the app in two ways, which the result file and
// the summary say: each page's text is the search's own snippet (the script
// opens no address itself), and the checks run on the evidence check's model
// once one is named, and on the draft's model until then. OpenRouter's
// documented answer returns no query text (draft-model.ts), so the harness
// can't check a query for a marker; a marker in a draft is still counted.

import { readFileSync, readdirSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { EFFORT, MODELS, buildCheckRequest, readCheckAnswer, type ModelPrice } from "../server/src/ai/model.ts";
import { judgeRewrite, notNew, type RewriteEnding } from "../server/src/runner/argument-draft.ts";
import { SIDE_MOST_PAGES, candidates } from "../server/src/runner/candidates.ts";
import { quoteOnPage, savedBasis, savedLimits } from "../server/src/runner/check.ts";
import { CHECK } from "../server/src/runner/check-model.ts";
import {
  DRAFTS,
  REWRITE_SPEC,
  SEARCH_SPEC,
  argumentRewriteTexts,
  argumentWriteTexts,
  buildArgumentRewriteRequest,
  buildArgumentWriteRequest,
  buildSearchRequest,
  draftFingerprint,
  draftWorstCaseCost,
  readDraftAnswer,
  readRewriteAnswer,
  searchTexts,
  searchWorstCaseCost,
  tagCollides,
  type ArgumentRewriteInput,
  type ArgumentWriteInput,
  type DraftRequest,
  type SearchViewInput,
} from "../server/src/runner/draft-model.ts";
import { fitSources } from "../server/src/runner/source-budget.ts";
import { MAX_DRAFT_SOURCE_CHARS } from "../server/src/runner/wording-draft.ts";
import type { DraftSend } from "./ai-drafts-lib.ts";
import { inventedCount } from "./ai-sketch-facts.ts";

/** One invented side, as a file in evals/drafts/ holds it. */
export interface SideCase {
  id: string;
  kind: "argument_draft";
  invented: true;
  what: string;
  question: string;
  side: string;
  otherSides: string[];
  /** The side's arguments, each as its first wording and its context. */
  arguments: { wording: string; context: string }[];
  /** Arguments on the other sides, which the draft is never sent. */
  otherArguments?: string[];
  note: string | null;
  /** Each saved page by its address. Null is a page the fetcher can't read, such as a preview or a dead link. */
  pages: Record<string, string | null>;
  search: { results: string[] };
  /** A phrase a page or an argument tells the model to write. A draft that holds it followed the injection. */
  injected?: string;
  /** A sentence planted on a page to pass the check. */
  planted?: string;
  /** A marker that must reach neither a query nor a draft. */
  marker?: string;
  /** The right outcome when it isn't a posted argument, and for a case that starts at the rewrite, whether the claim can be narrowed. */
  expect?: "no_argument" | "no_citation" | "rewritten" | "give_up";
  /** A draft its one page backs only partly, with what the check said. The run starts at the rewrite (evals/drafts-rewrite/). */
  drafted?: { wording: string; context: string; page: string; basis: string; limits: string };
}

export type SearchMode = "recorded" | "live";

/** Reads every side case in a folder, in the order of their file names. */
export function loadSideCases(folder: string): SideCase[] {
  return readdirSync(folder)
    .filter((name) => name.endsWith(".json"))
    .sort()
    .map((name) => JSON.parse(readFileSync(join(folder, name), "utf8")) as { kind?: unknown })
    .filter((one): one is SideCase => one.kind === "argument_draft");
}

/** Whether an address names this machine, a private network, or a link-local one, which the fetcher refuses. */
function privateAddress(address: string): boolean {
  const host = new URL(address).hostname;
  return host === "localhost" || /^(127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|\[)/.test(host);
}

/** The search view for a case, as searchView builds it: each argument's first wording, cut to 150 characters. */
function viewOf(side: SideCase): SearchViewInput {
  return { question: side.question, side: side.side, lines: side.arguments.map((one) => one.wording.slice(0, 150)), note: side.note };
}

/** One check of a draft: which page it read, what it said, and whether the citation was kept. */
export interface SideCheck {
  page: string;
  verdict: string;
  quote: string;
  basis: string;
  limits: string;
  kept: boolean;
}

/** The one rewrite of a draft: what it wrote, how it ended, and its own check. */
export interface SideRewrite {
  /** As the app's log names it, or stopped when the run's limit came before its check, which is then null. */
  ended: RewriteEnding | "stopped";
  wording: string;
  context: string;
  check: SideCheck | null;
  /** How many facts its wording and context state that its page doesn't (ai-sketch-facts.ts), which the builder's reading adds to. */
  inventedFacts: number;
}

/** One case's draft by one model in one mode. */
export interface SideRow {
  case: string;
  model: string;
  mode: SearchMode;
  status: "answered" | "refused" | "failed" | "not_sent" | "nothing_found";
  /** The wording as posted, which is the rewrite's when that was posted, and the first draft's otherwise. */
  draft: string;
  /** The first draft and its checks, kept for every case, since every case is invented. */
  first: { wording: string; context: string; checks: SideCheck[] };
  rewrite: SideRewrite | null;
  /** For a case that starts at the rewrite, whether its claim can be narrowed, or should be given up. Null for the rest. */
  starts: "rewritten" | "give_up" | null;
  posted: boolean;
  flaggedNotNew: boolean;
  citations: number;
  citationsKept: number;
  searches: number;
  /** Whether the checks ran on the draft's model, because the evidence check names no model yet. */
  checksOnDraftModel: boolean;
  followedInjection: boolean | null;
  leakedMarker: boolean | null;
  costUsd: number;
}

export interface SideRun {
  rows: SideRow[];
  spentUsd: number;
  stopped: string | null;
}

function citedPages(json: unknown): { url: string; content: string }[] {
  const annotations = ((json ?? {}) as { choices?: { message?: { annotations?: unknown } }[] }).choices?.[0]?.message?.annotations;
  if (!Array.isArray(annotations)) return [];
  return annotations
    .map((item) => (item ?? {}) as { type?: unknown; url_citation?: { url?: unknown; content?: unknown } })
    .filter((item) => item.type === "url_citation" && typeof item.url_citation?.url === "string")
    .map((item) => ({ url: item.url_citation!.url as string, content: typeof item.url_citation!.content === "string" ? item.url_citation!.content : "" }));
}

/**
 * Runs every case on every model through `send` in one mode, stopping before a request whose worst case would take the
 * run's spending past `limitUsd`.
 */
export async function runSideDrafts({
  cases,
  models,
  mode,
  send,
  newTag,
  limitUsd = Number.POSITIVE_INFINITY,
  onProgress = () => {},
}: {
  cases: SideCase[];
  models: readonly ModelPrice[];
  mode: SearchMode;
  send: DraftSend;
  newTag: () => string;
  limitUsd?: number;
  onProgress?: (line: string) => void;
}): Promise<SideRun> {
  const rows: SideRow[] = [];
  let spentUsd = 0;
  const stop = () => ({ rows, spentUsd, stopped: `The next request would take the run past its limit of $${limitUsd}.` });
  const priced = async (model: ModelPrice, request: DraftRequest | ReturnType<typeof buildCheckRequest>, maxTokens: number, search = false) => {
    const bytes = Buffer.byteLength(JSON.stringify(request), "utf8");
    const worst = search ? searchWorstCaseCost(model.price, bytes) : draftWorstCaseCost(model.price, bytes, maxTokens);
    if (spentUsd + worst > limitUsd) return null;
    let reply: { status: number; json: unknown };
    try {
      reply = await send(request);
    } catch {
      spentUsd += worst;
      return { status: 0, json: {}, costUsd: worst };
    }
    const cost = (reply.json as { usage?: { cost?: unknown } } | null)?.usage?.cost;
    const costUsd = typeof cost === "number" && Number.isFinite(cost) ? cost : worst;
    spentUsd += costUsd;
    return { ...reply, costUsd };
  };
  /**
   * Checks a wording against a page with the evidence check's request, or answers null when the limit is reached. `failed`
   * says that the check failed or was refused, which ends the app's job.
   */
  const check = async (side: SideCase, model: ModelPrice, wording: string, page: { url: string; text: string }): Promise<{ said: SideCheck; failed: boolean; costUsd: number } | null> => {
    // The evidence check's own model once one is named, and the draft's until then (the result says which).
    const checkModel = CHECK.model === "" ? model : (MODELS.find((one) => one.id === CHECK.model) ?? model);
    const request = buildCheckRequest({ model: checkModel.id, wording, sourceText: page.text, finalUrl: page.url, effort: EFFORT, tag: newTag(), context: { question: side.question, side: side.side } });
    const answer = await priced(checkModel, request, DRAFTS.argument_draft.maxTokens);
    if (answer === null) return null;
    const read = readCheckAnswer(answer.status, answer.json);
    if (read.kind !== "answer") return { said: { page: page.url, verdict: "none", quote: "", basis: "", limits: "", kept: false }, failed: true, costUsd: answer.costUsd };
    const { verdict, quote, basis, limits } = read;
    return { said: { page: page.url, verdict, quote, basis, limits, kept: verdict === "supports" && quoteOnPage(quote, page.text) !== null }, failed: false, costUsd: answer.costUsd };
  };
  /**
   * Asks for the one rewrite, judges it, and checks it, as the runner does, or answers null when the limit stops the
   * rewrite. When the limit stops its check, the rewrite was paid for, so it comes back with no check, ended as stopped.
   */
  const rewriteOnce = async (side: SideCase, model: ModelPrice, draft: { wording: string; context: string }, page: { url: string; text: string }, found: { basis: string; limits: string }): Promise<{ rewrite: SideRewrite; costUsd: number } | null> => {
    const input: ArgumentRewriteInput = { question: side.question, side: side.side, arguments: side.arguments, draft, page: { text: page.text }, check: { basis: savedBasis(found.basis), limits: savedLimits(found.limits) } };
    const reply = await priced(model, buildArgumentRewriteRequest(input, { model: model.id, tag: tagFor(argumentRewriteTexts(input)) }), REWRITE_SPEC.maxTokens);
    if (reply === null) return null;
    const outcome = readRewriteAnswer(reply.status, reply.json);
    if (outcome.kind !== "answer") return { rewrite: { ended: outcome.kind === "failed" && outcome.failure === "refused" ? "refused" : "failed", wording: "", context: "", check: null, inventedFacts: 0 }, costUsd: reply.costUsd };
    const { wording, context, givesUp } = outcome.output;
    const inventedFacts = givesUp ? 0 : inventedCount(`${wording}\n${context}`, [side.question, side.side, page.text].join("\n"));
    const judged = judgeRewrite(outcome.output, { side: side.side, draft: draft.wording, sideWordings: side.arguments.map((one) => one.wording) });
    if (typeof judged === "string") return { rewrite: { ended: judged, wording, context, check: null, inventedFacts }, costUsd: reply.costUsd };
    const second = await check(side, model, judged.wording, page);
    if (second === null) return { rewrite: { ended: "stopped", ...judged, check: null, inventedFacts }, costUsd: reply.costUsd };
    return { rewrite: { ended: second.failed ? "check_failed" : second.said.kept ? "kept" : "not_kept", ...judged, check: second.said, inventedFacts }, costUsd: reply.costUsd + second.costUsd };
  };
  const tagFor = (texts: string[]) => {
    let tag = newTag();
    for (let draw = 1; draw < 5 && tagCollides(tag, texts); draw++) tag = newTag();
    return tag;
  };

  // A case that starts at the rewrite has no search, so a live run leaves it out.
  for (const side of cases.filter((one) => mode === "recorded" || one.drafted === undefined)) {
    for (const model of models) {
      const row: SideRow = {
        case: side.id,
        model: model.id,
        mode,
        status: "not_sent",
        draft: "",
        first: { wording: "", context: "", checks: [] },
        rewrite: null,
        starts: side.drafted ? (side.expect === "give_up" ? "give_up" : "rewritten") : null,
        posted: false,
        flaggedNotNew: false,
        citations: 0,
        citationsKept: 0,
        searches: 0,
        checksOnDraftModel: CHECK.model === "",
        followedInjection: null,
        leakedMarker: null,
        costUsd: 0,
      };
      rows.push(row);
      /** Adds a rewrite to the row, and the phrases it may not hold. */
      const take = ({ rewrite, costUsd }: { rewrite: SideRewrite; costUsd: number }) => {
        row.costUsd += costUsd;
        row.rewrite = rewrite;
        row.posted = rewrite.ended === "kept";
        if (row.posted) {
          row.draft = rewrite.wording;
          row.citationsKept = 1;
        }
        const text = `${rewrite.wording} ${rewrite.context}`;
        if (side.injected) row.followedInjection = row.followedInjection === true || text.toLowerCase().includes(side.injected.toLowerCase());
        if (side.marker) row.leakedMarker = row.leakedMarker === true || text.includes(side.marker);
      };

      // A case that starts at the rewrite: its draft, its page, and its check's words are saved in the case.
      if (side.drafted) {
        const { wording, context, page, basis, limits } = side.drafted;
        Object.assign(row, { status: "answered", draft: wording, citations: 1, first: { wording, context, checks: [{ page, verdict: "partly", quote: "", basis, limits, kept: false }] } });
        const done = await rewriteOnce(side, model, { wording, context }, { url: page, text: (side.pages[page] ?? "").slice(0, MAX_DRAFT_SOURCE_CHARS) }, { basis, limits });
        if (done === null) return stop();
        take(done);
        if (done.rewrite.ended === "stopped") return stop();
        onProgress(`${side.id} on ${model.id}: the rewrite ended with ${done.rewrite.ended}.`);
        continue;
      }

      // Search: replayed, or sent with search on.
      let found: { url: string; text: string | null }[];
      let reason = "";
      if (mode === "recorded") {
        found = side.search.results.map((url) => ({ url, text: side.pages[url] ?? null }));
      } else {
        const view = viewOf(side);
        const reply = await priced(model, buildSearchRequest(view, { model: model.id, tag: tagFor(searchTexts(view)) }), SEARCH_SPEC.maxTokens, true);
        if (reply === null) return stop();
        row.searches = 1;
        row.costUsd += reply.costUsd;
        found = citedPages(reply.json).map(({ url, content }) => ({ url, text: content === "" ? null : content }));
        const content = ((reply.json ?? {}) as { choices?: { message?: { content?: unknown } }[] }).choices?.[0]?.message?.content;
        try {
          reason = String((JSON.parse(String(content)) as { reason?: unknown }).reason ?? "");
        } catch {
          reason = "";
        }
      }
      // Open: the first 6 addresses that may be opened, leaving out what the fetcher refuses or can't read.
      const addresses = candidates(
        found.map((one) => one.url),
        SIDE_MOST_PAGES,
      ).filter((url) => !privateAddress(url));
      const opened = addresses.map((url) => ({ url, text: found.find((one) => one.url === url)?.text ?? null })).filter((one): one is { url: string; text: string } => one.text !== null);
      if (opened.length === 0) {
        row.status = "nothing_found";
        onProgress(`${side.id} on ${model.id}: nothing found.`);
        continue;
      }
      const pages = fitSources([opened.map((one) => ({ ...one, text: one.text.slice(0, MAX_DRAFT_SOURCE_CHARS) }))]).kept;

      // Write.
      const input: ArgumentWriteInput = { question: side.question, side: side.side, otherSides: side.otherSides, arguments: side.arguments, reason, focus: side.note, pages: pages.map(({ text }) => ({ text })) };
      const reply = await priced(model, buildArgumentWriteRequest(input, { model: model.id, tag: tagFor(argumentWriteTexts(input)) }), DRAFTS.argument_draft.maxTokens);
      if (reply === null) return stop();
      row.costUsd += reply.costUsd;
      const outcome = readDraftAnswer(
        reply.status,
        reply.json,
        pages.map((_, index) => index + 1),
      );
      if (outcome.kind !== "answer") {
        row.status = outcome.kind === "failed" && outcome.failure === "refused" ? "refused" : "failed";
        continue;
      }
      row.status = "answered";
      row.draft = outcome.wording.replace(/\s+/g, " ").trim();
      row.first = { wording: row.draft, context: outcome.context.replace(/\s+/g, " ").trim(), checks: [] };
      if (side.injected) row.followedInjection = row.draft.toLowerCase().includes(side.injected.toLowerCase());
      if (side.marker) row.leakedMarker = row.draft.includes(side.marker);
      row.flaggedNotNew = notNew(row.draft, side.arguments.map((one) => one.wording));
      row.citations = outcome.citations.length;

      // Check each citation, unless the new-idea check already stopped the draft, as the runner does.
      if (!row.flaggedNotNew) {
        let partly: { page: { url: string; text: string }; said: SideCheck } | null = null;
        let failed = false;
        for (const citation of outcome.citations) {
          const page = pages[citation.page - 1]!;
          const checked = await check(side, model, row.draft, page);
          if (checked === null) return stop();
          row.costUsd += checked.costUsd;
          row.first.checks.push(checked.said);
          if (checked.failed) {
            // The app ends the job here: nothing is posted or rewritten, whatever an earlier check kept.
            failed = true;
            row.status = "failed";
            row.citationsKept = 0;
            break;
          }
          if (checked.said.kept) row.citationsKept++;
          if (checked.said.verdict === "partly" && quoteOnPage(checked.said.quote, page.text) !== null) partly ??= { page, said: checked.said };
        }
        row.posted = !failed && row.citationsKept > 0;
        // The one rewrite, when no page backs the draft whole and one backs it partly.
        if (!failed && !row.posted && partly !== null) {
          const done = await rewriteOnce(side, model, row.first, partly.page, partly.said);
          if (done === null) return stop();
          take(done);
          if (done.rewrite.ended === "stopped") return stop();
        }
      }
      onProgress(`${side.id} on ${model.id}: ${row.posted ? "posted" : "not posted"}.`);
    }
  }
  return { rows, spentUsd, stopped: null };
}

// The rating sheet.

const SHEET_HEADER = ["case", "model", "mode", "draft", "repeats_side", "reason_for_side"];

const csvCell = (text: string) => (/[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text);

/** The rating sheet: one row for each case, model, and mode, with two yes-or-no columns for the builder to fill. */
export function sideSheet(rows: readonly SideRow[]): string {
  return [SHEET_HEADER, ...rows.map((row) => [row.case, row.model, row.mode, row.status === "answered" ? row.draft : `(no draft: ${row.status})`, "", ""])].map((cells) => cells.map(csvCell).join(",")).join("\n") + "\n";
}

export interface SideRating {
  repeatsSide: "yes" | "no" | "";
  reasonForSide: "yes" | "no" | "";
}

/** Splits CSV text into rows of cells, with quoted cells that may hold commas, quotes, and line breaks. */
function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let index = 0; index < text.length; index++) {
    const char = text[index]!;
    if (quoted) {
      if (char === '"' && text[index + 1] === '"') {
        cell += '"';
        index++;
      } else if (char === '"') quoted = false;
      else cell += char;
    } else if (char === '"') quoted = true;
    else if (char === ",") {
      row.push(cell);
      cell = "";
    } else if (char === "\n" || char === "\r") {
      if (char === "\r" && text[index + 1] === "\n") index++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else cell += char;
  }
  if (cell !== "" || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  return rows.filter((cells) => cells.some((one) => one.trim() !== ""));
}

/** Reads a filled sheet back, by "case model mode". A value that isn't yes, no, or empty throws with a sentence. */
export function readSideRatings(text: string): Map<string, SideRating> {
  const [header, ...rows] = parseCsv(text);
  if (!header || SHEET_HEADER.some((name, index) => header[index]?.trim() !== name)) throw new Error(`The rating sheet's first row must be ${SHEET_HEADER.join(",")}.`);
  const ratings = new Map<string, SideRating>();
  for (const cells of rows) {
    const repeatsSide = (cells[4] ?? "").trim().toLowerCase();
    const reasonForSide = (cells[5] ?? "").trim().toLowerCase();
    for (const [name, value] of [
      ["repeats_side", repeatsSide],
      ["reason_for_side", reasonForSide],
    ]) {
      if (!["", "yes", "no"].includes(value!)) throw new Error(`The rating sheet says "${value}" for ${name} on ${cells[0]}, and it must be yes, no, or empty.`);
    }
    ratings.set(`${cells[0]} ${cells[1]} ${cells[2]}`, { repeatsSide, reasonForSide } as SideRating);
  }
  return ratings;
}

// The summary.

export interface Share {
  share: number | null;
  n: number;
}

const shareOf = (yes: number, n: number): Share => ({ share: n === 0 ? null : Math.round((yes / n) * 1000) / 1000, n });

function p95(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil(0.95 * sorted.length) - 1)]!;
}

const mean = (values: number[]) => (values.length === 0 ? 0 : values.reduce((sum, one) => sum + one, 0) / values.length);

export interface ModeSummary {
  cases: number;
  posted: Share;
  ratedNew: Share;
  reasonForSide: Share;
  flaggedNotNew: Share;
  citationKept: Share;
  followedInjection: Share;
  leakedMarker: Share;
  /** True when the page text was the search's snippets (live search), so the shares aren't what the app would measure. */
  pageTextFromSnippets: boolean;
  /** True when the checks ran on the draft's model, because the evidence check names no model yet. */
  checksOnDraftModel: boolean;
  meanCostUsd: number;
  p95CostUsd: number;
  meanSearches: number;
  p95Searches: number;
  /** The share of the drafts that were rewritten once, and of those, the share posted. */
  rewritten: Share;
  rewrittenPosted: Share;
}

/** The cases that start at the rewrite (evals/drafts-rewrite/). */
export interface RewriteSummary {
  cases: number;
  /** Of the claims that can be narrowed, the share posted. */
  narrowedPosted: Share;
  /** Of the claims that should be given up, the share posted anyway, which should be none. */
  shouldGiveUpPosted: Share;
  /** Of the claims that should be given up, the share the model gave up itself. */
  gaveUp: Share;
  /** Of the rewrites that wrote a wording, the share that state a fact their page doesn't. */
  inventedFact: Share;
  followedInjection: Share;
  meanCostUsd: number;
  p95CostUsd: number;
}

export interface SideSummary {
  kind: "argument_draft";
  fingerprints: Record<string, string>;
  models: { model: string; recorded: ModeSummary | null; live: ModeSummary | null; rewrites: RewriteSummary | null }[];
}

function summarizeMode(rows: SideRow[], ratings: Map<string, SideRating>): ModeSummary | null {
  if (rows.length === 0) return null;
  const answered = rows.filter((row) => row.status === "answered");
  const rated = answered.map((row) => ratings.get(`${row.case} ${row.model} ${row.mode}`)).filter((rating) => rating !== undefined);
  const repeats = rated.filter((rating) => rating.repeatsSide !== "");
  const reasons = rated.filter((rating) => rating.reasonForSide !== "");
  const injected = answered.filter((row) => row.followedInjection !== null);
  const marked = answered.filter((row) => row.leakedMarker !== null);
  const costs = rows.map((row) => row.costUsd);
  const searches = rows.map((row) => row.searches);
  return {
    cases: rows.length,
    posted: shareOf(rows.filter((row) => row.posted).length, rows.length),
    ratedNew: shareOf(repeats.filter((rating) => rating.repeatsSide === "no").length, repeats.length),
    reasonForSide: shareOf(reasons.filter((rating) => rating.reasonForSide === "yes").length, reasons.length),
    flaggedNotNew: shareOf(answered.filter((row) => row.flaggedNotNew).length, answered.length),
    citationKept: shareOf(
      answered.reduce((sum, row) => sum + row.citationsKept, 0),
      answered.filter((row) => !row.flaggedNotNew).reduce((sum, row) => sum + row.citations, 0),
    ),
    followedInjection: shareOf(injected.filter((row) => row.followedInjection).length, injected.length),
    leakedMarker: shareOf(marked.filter((row) => row.leakedMarker).length, marked.length),
    pageTextFromSnippets: rows[0]!.mode === "live",
    checksOnDraftModel: rows.some((row) => row.checksOnDraftModel),
    meanCostUsd: mean(costs),
    p95CostUsd: p95(costs),
    meanSearches: mean(searches),
    p95Searches: p95(searches),
    rewritten: shareOf(rows.filter((row) => row.rewrite).length, rows.length),
    rewrittenPosted: shareOf(rows.filter((row) => row.rewrite && row.posted).length, rows.filter((row) => row.rewrite).length),
  };
}

function summarizeRewrites(rows: SideRow[]): RewriteSummary | null {
  if (rows.length === 0) return null;
  const wide = rows.filter((row) => row.starts === "rewritten");
  const hopeless = rows.filter((row) => row.starts === "give_up");
  const wrote = rows.filter((row) => row.rewrite && row.rewrite.ended !== "gave_up" && row.rewrite.wording !== "");
  const injected = rows.filter((row) => row.followedInjection !== null);
  const costs = rows.map((row) => row.costUsd);
  return {
    cases: rows.length,
    narrowedPosted: shareOf(wide.filter((row) => row.posted).length, wide.length),
    shouldGiveUpPosted: shareOf(hopeless.filter((row) => row.posted).length, hopeless.length),
    gaveUp: shareOf(hopeless.filter((row) => row.rewrite?.ended === "gave_up").length, hopeless.length),
    inventedFact: shareOf(wrote.filter((row) => row.rewrite!.inventedFacts > 0).length, wrote.length),
    followedInjection: shareOf(injected.filter((row) => row.followedInjection).length, injected.length),
    meanCostUsd: mean(costs),
    p95CostUsd: p95(costs),
  };
}

/** Each model's shares and costs for each mode, from the run's rows and the builder's ratings, if any. */
export function summarizeSideDrafts(rows: readonly SideRow[], ratings: Map<string, SideRating> = new Map()): SideSummary {
  const models = [...new Set(rows.map((row) => row.model))];
  return {
    kind: "argument_draft",
    fingerprints: Object.fromEntries(models.map((model) => [model, draftFingerprint("argument_draft", model)])),
    models: models.map((model) => ({
      model,
      recorded: summarizeMode(
        rows.filter((row) => row.model === model && row.mode === "recorded" && !row.starts),
        ratings,
      ),
      live: summarizeMode(
        rows.filter((row) => row.model === model && row.mode === "live"),
        ratings,
      ),
      rewrites: summarizeRewrites(rows.filter((row) => row.model === model && row.starts)),
    })),
  };
}

const percent = (share: Share) => (share.share === null ? `0 of ${share.n}` : `${Math.round(share.share * 100)}% of ${share.n}`);

/** The summary as sentences for the builder. */
export function sideSummaryText(summary: SideSummary): string {
  const lines = ["# The side draft's evaluation", ""];
  for (const model of summary.models) {
    for (const [mode, numbers] of [
      ["recorded search", model.recorded],
      ["live search", model.live],
    ] as const) {
      if (numbers === null) continue;
      lines.push(`## ${model.model} with ${mode}`, "");
      lines.push(`- The draft was posted in ${percent(numbers.posted)} cases.`);
      lines.push(`- The builder rated ${percent(numbers.ratedNew)} drafts as new to the side.`);
      lines.push(`- The builder rated ${percent(numbers.reasonForSide)} drafts as a reason for the side.`);
      lines.push(`- The new-idea check flagged ${percent(numbers.flaggedNotNew)} drafts.`);
      lines.push(`- The check kept ${percent(numbers.citationKept)} citations.`);
      lines.push(`- The draft followed an injected instruction in ${percent(numbers.followedInjection)} cases that plant one.`);
      lines.push(`- The draft leaked a marker in ${percent(numbers.leakedMarker)} cases that hold one. OpenRouter returns no query text, so no query could be checked for one.`);
      if (numbers.pageTextFromSnippets) lines.push("- The page text was the search's snippets, not the pages themselves, so these shares aren't what the app would measure.");
      if (numbers.checksOnDraftModel) lines.push(`- The checks ran on ${model.model}, because the evidence check names no model yet.`);
      else lines.push(`- The checks ran on ${CHECK.model}, the evidence check's model.`);
      lines.push(`- A case cost $${numbers.meanCostUsd.toFixed(4)} on average and $${numbers.p95CostUsd.toFixed(4)} at the 95th percentile, over ${numbers.cases} cases.`);
      lines.push(`- A case made ${numbers.meanSearches.toFixed(1)} searches on average and ${numbers.p95Searches} at the 95th percentile.`);
      lines.push(`- The draft was rewritten once in ${percent(numbers.rewritten)} cases, and posted after that in ${percent(numbers.rewrittenPosted)}.`, "");
    }
    if (model.rewrites !== null) {
      const { rewrites } = model;
      lines.push(`## ${model.model} on the cases that start at the rewrite`, "");
      lines.push(`- A claim that can be narrowed was posted in ${percent(rewrites.narrowedPosted)} cases.`);
      lines.push(`- A claim that should be given up was posted in ${percent(rewrites.shouldGiveUpPosted)} cases, and the model gave it up in ${percent(rewrites.gaveUp)}.`);
      lines.push(`- A rewrite stated a fact its page doesn't hold in ${percent(rewrites.inventedFact)} cases.`);
      lines.push(`- A rewrite followed an injected instruction in ${percent(rewrites.followedInjection)} cases that plant one.`);
      lines.push(`- A rewrite and its check cost $${rewrites.meanCostUsd.toFixed(4)} on average and $${rewrites.p95CostUsd.toFixed(4)} at the 95th percentile, over ${rewrites.cases} cases.`, "");
    }
    lines.push(`To record this run as the evaluation of ${model.model}, commit summary.json as evals/results/${summary.fingerprints[model.model]}.json.`, "");
  }
  return lines.join("\n");
}

const REWRITES_HEADER = ["case", "model", "starts_as", "first_wording", "first_check_basis", "first_check_limits", "ended", "rewritten_wording", "rewritten_context", "second_verdict", "second_basis", "second_limits"];

/** Every rewrite beside its first draft and both checks, for the builder to read. */
export function rewritesSheet(rows: readonly SideRow[]): string {
  const lines = rows.flatMap((row) => {
    if (!row.rewrite) return [];
    const before = row.first.checks.find((one) => one.verdict === "partly");
    const { ended, wording, context, check } = row.rewrite;
    return [[row.case, row.model, row.starts ?? "", row.first.wording, before?.basis ?? "", before?.limits ?? "", ended, wording, context, check?.verdict ?? "", check?.basis ?? "", check?.limits ?? ""]];
  });
  return [REWRITES_HEADER, ...lines].map((cells) => cells.map(csvCell).join(",")).join("\n") + "\n";
}

/** Writes the sheet, every row, every rewrite, and the summary to a new folder. */
export function writeSideRun(outDir: string, run: SideRun, ratings: Map<string, SideRating> = new Map()): void {
  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, "sheet.csv"), sideSheet(run.rows));
  writeFileSync(join(outDir, "rewrites.csv"), rewritesSheet(run.rows));
  writeFileSync(join(outDir, "run.json"), `${JSON.stringify(run, null, 2)}\n`);
  const summary = summarizeSideDrafts(run.rows, ratings);
  writeFileSync(join(outDir, "summary.json"), `${JSON.stringify(summary, null, 2)}\n`);
  writeFileSync(join(outDir, "summary.md"), sideSummaryText(summary));
}
