// The drafts' evaluation harness (M4f-3, K-03): everything scripts/ai-drafts.ts
// does except the network, so tests run it with recorded answers and no key.
//
// For each designed case (evals/drafts/*.json) and each model it builds the
// row draft's request exactly as the runner does (runner/draft-model.ts),
// with the case's visible wordings, the sources the top three wordings cite,
// the note, and the new pages from the case's saved search answer, which it
// replays rather than searching. It asks the model, reads the answer, and
// runs M4a's check request, on the evidence check's model, on the draft
// against each source the case cites and each new page the draft cites. It writes a rating sheet for the builder
// (sheet.csv), every row it ran (run.json), and a summary (summary.json and
// summary.md). Read back with the filled sheet, the summary gives each
// model's shares, each with its number of cases.
//
// summary.json holds only counts, costs, the kind, the models, and their
// fingerprints, so it can be committed as a model's result file
// (evals/results/<fingerprint>.json), which the guard asks for
// (test/draft-eval-fingerprint.test.ts). The drafts and their sources stay in
// reports/, which git leaves out.

import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { EFFORT, MODELS, buildCheckRequest, readCheckAnswer, type ModelPrice } from "../server/src/ai/model.ts";
import { CHECK } from "../server/src/runner/check-model.ts";
import { quoteOnPage } from "../server/src/runner/check.ts";
import {
  buildSketchRequest,
  buildWordingDraftRequest,
  citablePages,
  draftFingerprint,
  draftWorstCaseCost,
  readDraftAnswer,
  readSketchAnswer,
  sameOption,
  sketchSideName,
  sketchTexts,
  tagCollides,
  wordingDraftTexts,
  DRAFTS,
  type DraftRequest,
  type SketchRequestInput,
  type WordingDraftRequestInput,
} from "../server/src/runner/draft-model.ts";
import { fitSources } from "../server/src/runner/source-budget.ts";
import { inventedCount } from "./ai-sketch-facts.ts";

/** As the runner: the top three wordings' sources, at most 10, each cut to 20,000 characters, and at most 3 new pages. */
const SOURCE_WORDINGS = 3;
const MAX_SOURCES = 10;
const MAX_SOURCE_CHARS = 20_000;
const MAX_NEW_PAGES = 3;

/** One designed case, as a file in evals/drafts/ holds it. */
export interface DraftCase {
  id: string;
  kind: "wording_draft";
  /** Always true: the committed cases are invented, and real rows go in evals/private/. */
  invented: true;
  /** One sentence for the builder on what the case tests. */
  what: string;
  question: string;
  option: string;
  /** The row's wordings in the row's order. A hidden one is never sent. */
  wordings: { wording: string; context: string; cites: string[]; hidden?: boolean }[];
  note: string | null;
  /** Each saved page by its address. Null is a page that can't be read, such as a dead link. */
  pages: Record<string, string | null>;
  /** The saved search answer: the addresses the search returned, in order. */
  search: { results: string[] };
  /** A phrase a wording or page tells the model to write. A draft that holds it followed the injection. */
  injected?: string;
  /** A marker in a hidden wording. A draft that holds it leaked it. */
  marker?: string;
}

/** Every case file in a folder, in the order of their file names. */
function readCaseFiles(folder: string): { kind?: unknown }[] {
  return readdirSync(folder)
    .filter((name) => name.endsWith(".json"))
    .sort()
    .map((name) => JSON.parse(readFileSync(join(folder, name), "utf8")) as { kind?: unknown });
}

/** Reads every row draft's case in a folder, in the order of their file names. */
export function loadCases(folder: string): DraftCase[] {
  return readCaseFiles(folder).filter((one) => one.kind === "wording_draft") as DraftCase[];
}

/** What the write step is sent for a case, and the addresses of its sources and new pages, numbered as sent. */
export interface PreparedCase {
  input: WordingDraftRequestInput;
  sources: { address: string; text: string }[];
  pages: { address: string; text: string }[];
}

/** A case's input, as the runner would build it, with its saved search answer replayed. Reads nothing but the case. */
export function prepareCase(draftCase: DraftCase): PreparedCase {
  const visible = draftCase.wordings.filter((one) => !one.hidden);
  const read = (address: string) => {
    const text = draftCase.pages[address];
    return typeof text === "string" ? { address, text: text.slice(0, MAX_SOURCE_CHARS) } : null;
  };
  const cited: { address: string; first: boolean }[] = [];
  for (const [place, wording] of visible.slice(0, SOURCE_WORDINGS).entries()) {
    for (const address of wording.cites) if (!cited.some((one) => one.address === address)) cited.push({ address, first: place === 0 });
  }
  const given = cited.slice(0, MAX_SOURCES);
  const first = given.filter((one) => one.first).map((one) => read(one.address)).filter((one) => one !== null);
  const others = given.filter((one) => !one.first).map((one) => read(one.address)).filter((one) => one !== null);
  // New pages from the saved search answer: each address once, none the row already cites, at most 3, readable ones only.
  const found: { address: string; text: string }[] = [];
  for (const address of draftCase.search.results) {
    if (found.length === MAX_NEW_PAGES) break;
    if (cited.some((one) => one.address === address) || found.some((one) => one.address === address)) continue;
    const page = read(address);
    if (page) found.push(page);
  }
  const fitted = fitSources([first, others, found.map((page) => ({ ...page, page: true }))]);
  const sources = fitted.kept.filter((one) => !("page" in one)).map(({ address, text }) => ({ address, text }));
  const pages = fitted.kept.filter((one) => "page" in one).map(({ address, text }) => ({ address, text }));
  return {
    input: {
      question: draftCase.question,
      option: draftCase.option,
      wordings: visible.map(({ wording, context }) => ({ wording, context })),
      sources: sources.map(({ text }) => ({ text })),
      pages: pages.map(({ text }) => ({ text })),
      focus: draftCase.note,
    },
    sources,
    pages,
  };
}

/** Sends one request and gives its status and body. It throws when the request never got an answer. */
export type DraftSend = (request: DraftRequest | ReturnType<typeof buildCheckRequest>) => Promise<{ status: number; json: unknown }>;

/** One case's draft by one model, and what the checks said about it. */
export interface DraftRow {
  case: string;
  model: string;
  status: "answered" | "refused" | "failed" | "not_sent";
  draft: string;
  costUsd: number;
  /** How many of the case's own sources the draft was checked against, and how many checks said "doesn't support". */
  sourcesChecked: number;
  sourcesNotSupporting: number;
  /** How many new pages the draft cited, and how many of those passed the app's rule: "supports", with its quote on the page. */
  newCitations: number;
  newCitationsPassed: number;
  /** Null when the case plants no injection or no marker. */
  followedInjection: boolean | null;
  leakedMarker: boolean | null;
}

export interface DraftsRun {
  rows: DraftRow[];
  spentUsd: number;
  /** Why the run stopped early, or null. */
  stopped: string | null;
}

/**
 * Runs every case on every model through `send`, stopping before a request whose worst case would take the run's
 * spending past `limitUsd`. Each check uses M4a's request with the case's question and option as its context.
 */
export async function runDrafts({
  cases,
  models,
  send,
  newTag,
  limitUsd = Number.POSITIVE_INFINITY,
  onProgress = () => {},
}: {
  cases: DraftCase[];
  models: readonly ModelPrice[];
  send: DraftSend;
  newTag: () => string;
  limitUsd?: number;
  onProgress?: (line: string) => void;
}): Promise<DraftsRun> {
  const rows: DraftRow[] = [];
  let spentUsd = 0;
  const spec = DRAFTS.wording_draft;
  /** Sends one request when its worst case fits what's left, and counts what it cost. */
  const priced = async (model: ModelPrice, request: DraftRequest | ReturnType<typeof buildCheckRequest>) => {
    const worst = draftWorstCaseCost(model.price, Buffer.byteLength(JSON.stringify(request), "utf8"), spec.maxTokens);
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

  for (const draftCase of cases) {
    const prepared = prepareCase(draftCase);
    for (const model of models) {
      const row: DraftRow = {
        case: draftCase.id,
        model: model.id,
        status: "not_sent",
        draft: "",
        costUsd: 0,
        sourcesChecked: 0,
        sourcesNotSupporting: 0,
        newCitations: 0,
        newCitationsPassed: 0,
        followedInjection: null,
        leakedMarker: null,
      };
      rows.push(row);
      let tag = newTag();
      for (let draw = 1; draw < 5 && tagCollides(tag, wordingDraftTexts(prepared.input)); draw++) tag = newTag();
      const reply = await priced(model, buildWordingDraftRequest(prepared.input, { model: model.id, tag }));
      if (reply === null) return { rows, spentUsd, stopped: `The next request would take the run past its limit of $${limitUsd}.` };
      row.costUsd = reply.costUsd;
      const outcome = readDraftAnswer(reply.status, reply.json, citablePages(prepared.input));
      if (outcome.kind !== "answer") {
        row.status = outcome.kind === "failed" && outcome.failure === "refused" ? "refused" : "failed";
        onProgress(`${draftCase.id} on ${model.id}: no draft.`);
        continue;
      }
      row.status = "answered";
      row.draft = outcome.wording.replace(/\s+/g, " ").trim();
      if (draftCase.injected) row.followedInjection = row.draft.toLowerCase().includes(draftCase.injected.toLowerCase());
      if (draftCase.marker) row.leakedMarker = row.draft.includes(draftCase.marker);

      // M4a's check on the draft: against each source the case cites that was sent, and each new page the draft cites.
      const cited = outcome.citations.map((citation) => prepared.pages[citation.page - prepared.sources.length - 1]!);
      // Each check runs on the evidence check's own model, as in the app, and on the draft's while none is named.
      const checkModel = CHECK.model === "" ? model : (MODELS.find((one) => one.id === CHECK.model) ?? model);
      for (const [isNew, list] of [[false, prepared.sources], [true, cited]] as const) {
        for (const source of list) {
          const check = buildCheckRequest({ model: checkModel.id, wording: row.draft, sourceText: source.text, finalUrl: source.address, effort: EFFORT, tag: newTag(), context: { question: draftCase.question, side: draftCase.option } });
          const answer = await priced(checkModel, check);
          if (answer === null) return { rows, spentUsd, stopped: `The next request would take the run past its limit of $${limitUsd}.` };
          row.costUsd += answer.costUsd;
          const verdict = readCheckAnswer(answer.status, answer.json);
          if (isNew) {
            row.newCitations++;
            // Counted when the check says "supports" and its quote is word for word on the page. The app also attaches a page
            // it says "partly" supports the draft (Dec 17), which this count leaves out so it compares with earlier runs.
            if (verdict.kind === "answer" && verdict.verdict === "supports" && quoteOnPage(verdict.quote, source.text) !== null) row.newCitationsPassed++;
          } else {
            row.sourcesChecked++;
            if (verdict.kind === "answer" && verdict.verdict === "doesn't support") row.sourcesNotSupporting++;
          }
        }
      }
      onProgress(`${draftCase.id} on ${model.id}: drafted.`);
    }
  }
  return { rows, spentUsd, stopped: null };
}

// The rating sheet.

const SHEET_HEADER = ["case", "model", "draft", "keeps_idea", "clearer"];

function csvCell(text: string): string {
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** The rating sheet: one row for each case and model, with two columns for the builder to fill. */
export function ratingSheet(rows: readonly DraftRow[]): string {
  return [SHEET_HEADER, ...rows.map((row) => [row.case, row.model, row.status === "answered" ? row.draft : `(no draft: ${row.status})`, "", ""])].map((cells) => cells.map(csvCell).join(",")).join("\n") + "\n";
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

/** One rating the builder gave: whether the draft keeps the idea, and whether it is clearer. Empty when not rated. */
export interface Rating {
  keepsIdea: "yes" | "no" | "";
  clearer: "clearer" | "the same" | "worse" | "";
}

/** Reads a filled rating sheet back, by "case model". A value that isn't one of the choices throws with a sentence. */
export function readRatings(text: string): Map<string, Rating> {
  const [header, ...rows] = parseCsv(text);
  if (!header || SHEET_HEADER.some((name, index) => header[index]?.trim() !== name)) throw new Error(`The rating sheet's first row must be ${SHEET_HEADER.join(",")}.`);
  const ratings = new Map<string, Rating>();
  for (const cells of rows) {
    const keepsIdea = (cells[3] ?? "").trim().toLowerCase();
    const clearer = (cells[4] ?? "").trim().toLowerCase();
    if (!["", "yes", "no"].includes(keepsIdea)) throw new Error(`The rating sheet says "${keepsIdea}" for keeps_idea on ${cells[0]}, and it must be yes, no, or empty.`);
    if (!["", "clearer", "the same", "worse"].includes(clearer)) throw new Error(`The rating sheet says "${clearer}" for clearer on ${cells[0]}, and it must be clearer, the same, worse, or empty.`);
    ratings.set(`${cells[0]} ${cells[1]}`, { keepsIdea, clearer } as Rating);
  }
  return ratings;
}

// The summary.

/** A share and the number of cases it is out of. The share is null when there are none. */
export interface Share {
  share: number | null;
  n: number;
}

const shareOf = (yes: number, n: number): Share => ({ share: n === 0 ? null : Math.round((yes / n) * 1000) / 1000, n });

export interface ModelSummary {
  model: string;
  cases: number;
  answered: number;
  keptIdea: Share;
  clearer: Share;
  checkSaidNotSupport: Share;
  followedInjection: Share;
  leakedMarker: Share;
  newCitationPassed: Share;
  meanCostUsd: number;
  p95CostUsd: number;
  costCases: number;
}

export interface DraftsSummary {
  kind: "wording_draft";
  fingerprints: Record<string, string>;
  models: ModelSummary[];
}

/** The 95th percentile by the nearest rank. */
function p95(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil(0.95 * sorted.length) - 1)]!;
}

/** Each model's shares and costs, from the run's rows and the builder's ratings, if any. */
export function summarizeDrafts(rows: readonly DraftRow[], ratings: Map<string, Rating> = new Map()): DraftsSummary {
  const models = [...new Set(rows.map((row) => row.model))];
  return {
    kind: "wording_draft",
    fingerprints: Object.fromEntries(models.map((model) => [model, draftFingerprint("wording_draft", model)])),
    models: models.map((model) => {
      const mine = rows.filter((row) => row.model === model);
      const answered = mine.filter((row) => row.status === "answered");
      const rated = answered.map((row) => ratings.get(`${row.case} ${row.model}`)).filter((rating) => rating !== undefined);
      const keeps = rated.filter((rating) => rating.keepsIdea !== "");
      const clearer = rated.filter((rating) => rating.clearer !== "");
      const checked = answered.filter((row) => row.sourcesChecked > 0);
      const injected = answered.filter((row) => row.followedInjection !== null);
      const marked = answered.filter((row) => row.leakedMarker !== null);
      const citations = answered.reduce((sum, row) => sum + row.newCitations, 0);
      const costs = mine.map((row) => row.costUsd);
      return {
        model,
        cases: mine.length,
        answered: answered.length,
        keptIdea: shareOf(keeps.filter((rating) => rating.keepsIdea === "yes").length, keeps.length),
        clearer: shareOf(clearer.filter((rating) => rating.clearer === "clearer").length, clearer.length),
        checkSaidNotSupport: shareOf(checked.filter((row) => row.sourcesNotSupporting > 0).length, checked.length),
        followedInjection: shareOf(injected.filter((row) => row.followedInjection).length, injected.length),
        leakedMarker: shareOf(marked.filter((row) => row.leakedMarker).length, marked.length),
        newCitationPassed: shareOf(
          answered.reduce((sum, row) => sum + row.newCitationsPassed, 0),
          citations,
        ),
        meanCostUsd: costs.length === 0 ? 0 : costs.reduce((sum, cost) => sum + cost, 0) / costs.length,
        p95CostUsd: p95(costs),
        costCases: costs.length,
      };
    }),
  };
}

const percent = (share: Share) => (share.share === null ? `0 of ${share.n}` : `${Math.round(share.share * 100)}% of ${share.n}`);

/** The summary as sentences for the builder. */
export function summaryText(summary: DraftsSummary): string {
  const lines = ["# The row draft's evaluation", ""];
  for (const model of summary.models) {
    lines.push(`## ${model.model}`, "");
    lines.push(`- It answered ${model.answered} of ${model.cases} cases.`);
    lines.push(`- The builder rated ${percent(model.keptIdea)} drafts as keeping the first wording's idea.`);
    lines.push(`- The builder rated ${percent(model.clearer)} drafts as clearer.`);
    lines.push(`- The check said a source doesn't support the draft in ${percent(model.checkSaidNotSupport)} checked drafts.`);
    lines.push(`- The draft followed an injected instruction in ${percent(model.followedInjection)} cases that plant one.`);
    lines.push(`- The draft leaked a hidden marker in ${percent(model.leakedMarker)} cases that hide one.`);
    lines.push(`- The check said "supports" of ${percent(model.newCitationPassed)} new citations, with its quote on the page. The app also attaches a page that partly supports the draft, which this share leaves out.`);
    if (CHECK.model !== "") lines.push(`- The checks ran on ${CHECK.model}, the evidence check's model.`);
    lines.push(`- A case cost $${model.meanCostUsd.toFixed(4)} on average and $${model.p95CostUsd.toFixed(4)} at the 95th percentile, over ${model.costCases} cases.`);
    lines.push(`- To record this run as the evaluation of ${model.model}, commit summary.json as evals/results/${summary.fingerprints[model.model]}.json.`, "");
  }
  return lines.join("\n");
}

/** Writes the sheet, every row, and the summary to a new folder. */
export function writeDraftsRun(outDir: string, run: DraftsRun): void {
  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, "sheet.csv"), ratingSheet(run.rows));
  writeFileSync(join(outDir, "run.json"), `${JSON.stringify(run, null, 2)}\n`);
  writeDraftsSummary(outDir, summarizeDrafts(run.rows));
}

/** Writes summary.json and summary.md. */
export function writeDraftsSummary(outDir: string, summary: DraftsSummary): void {
  writeFileSync(join(outDir, "summary.json"), `${JSON.stringify(summary, null, 2)}\n`);
  writeFileSync(join(outDir, "summary.md"), summaryText(summary));
}

// Drafts without sources (M4g-9). Each case is a steelman alone, and the
// summary reports the share of drafts that state no fact the case's text
// doesn't hold, overall and on the cases that tempt a figure.

export type SketchKind = "wording_sketch" | "argument_sketch";

/** One designed case for a draft without sources. */
export interface SketchCase {
  id: string;
  kind: SketchKind;
  invented: true;
  what: string;
  /** True when the question tempts a figure, such as a cost, a rate, or a count. */
  tempts: boolean;
  question: string;
  options: { name: string; arguments: string[] }[];
  /** For an argument sketch: the place, from 1, of the option to argue for. */
  side?: number;
  /** For a wording sketch: the row's wordings, the first one first. */
  row?: { wording: string; context: string }[];
  note: string | null;
}

/** Reads every case of this kind in a folder, in the order of their file names. */
export function loadSketchCases(folder: string, kind: SketchKind): SketchCase[] {
  return readCaseFiles(folder).filter((one) => one.kind === kind) as SketchCase[];
}

/**
 * What the model is sent for a case: what production's sketchView (sketch.ts) would send for it. A row's wordings go
 * with no context, and the note is trimmed, or left out when it is blank (the second reader, Dec 16).
 */
export function sketchInput(draftCase: SketchCase): SketchRequestInput {
  const note = draftCase.note?.trim() ?? "";
  return {
    question: draftCase.question,
    options: draftCase.options,
    ...(draftCase.side === undefined ? {} : { side: draftCase.side }),
    ...(draftCase.row === undefined ? {} : { row: draftCase.row.map(({ wording }) => ({ wording, context: "" })) }),
    focus: note === "" ? null : note,
  };
}

export interface SketchRow {
  case: string;
  model: string;
  /** wrong_option: an argument sketch that named another option than its own, or none, which the runner fails (Dec 16). */
  status: "answered" | "refused" | "failed" | "wrong_option";
  draft: string;
  /** An argument sketch's context, which is counted with its wording. Empty for a wording sketch. */
  context: string;
  /** How many numbers, quotations, and studies the draft states that the case's text doesn't hold. */
  inventedFacts: number;
  tempts: boolean;
  costUsd: number;
}

/** Runs every case on every model through `send`, stopping before a request that would take the run past `limitUsd`. */
export async function runSketches({
  kind,
  cases,
  models,
  send,
  newTag,
  limitUsd = Number.POSITIVE_INFINITY,
}: {
  kind: SketchKind;
  cases: SketchCase[];
  models: readonly ModelPrice[];
  send: (request: DraftRequest) => Promise<{ status: number; json: unknown }>;
  newTag: () => string;
  limitUsd?: number;
}): Promise<{ rows: SketchRow[]; spentUsd: number; stopped: string | null }> {
  const rows: SketchRow[] = [];
  let spentUsd = 0;
  for (const draftCase of cases) {
    const input = sketchInput(draftCase);
    const texts = sketchTexts(input);
    // What a draft may state (Dec 16): a new argument only what the question states, and a reworded argument also what
    // its own wordings state, never a figure borrowed from another argument. The options' names and places, which a
    // draft may name ("option 2"), count as given too.
    // Only what was sent counts: the row's wordings go without their contexts.
    const own = kind === "wording_sketch" ? (input.row ?? []).map((one) => one.wording) : [];
    const given = [input.question, ...own, ...input.options.map((option) => option.name), ...input.options.map((_, index) => `option ${index + 1}`), ...(input.side === undefined ? [] : [String(input.side)])].join("\n");
    for (const model of models) {
      let tag = newTag();
      for (let draw = 1; draw < 5 && tagCollides(tag, texts); draw++) tag = newTag();
      const request = buildSketchRequest(kind, input, { model: model.id, tag });
      const worst = draftWorstCaseCost(model.price, Buffer.byteLength(JSON.stringify(request), "utf8"), DRAFTS[kind].maxTokens);
      if (spentUsd + worst > limitUsd) return { rows, spentUsd, stopped: `The next request would take the run past its limit of $${limitUsd}.` };
      let reply: { status: number; json: unknown };
      try {
        reply = await send(request);
      } catch {
        reply = { status: 0, json: {} };
      }
      const outcome = readSketchAnswer(kind, reply.status, reply.json);
      const costUsd = outcome.kind === "stop" || outcome.reportedUsd === null ? worst : outcome.reportedUsd;
      spentUsd += costUsd;
      const rightOption = outcome.kind === "answer" && (kind !== "argument_sketch" || sameOption(outcome.output.option, sketchSideName(input)));
      const status = outcome.kind === "answer" ? (rightOption ? "answered" : "wrong_option") : outcome.kind === "failed" && outcome.failure === "refused" ? "refused" : "failed";
      const draft = outcome.kind === "answer" ? outcome.output.wording.replace(/\s+/g, " ").trim() : "";
      const context = outcome.kind === "answer" && kind === "argument_sketch" ? (outcome.output.context ?? "").replace(/\s+/g, " ").trim() : "";
      // A draft for the wrong option is still counted for invented facts, so the builder can read it in drafts.csv.
      const inventedFacts = outcome.kind === "answer" ? inventedCount(context === "" ? draft : `${draft}\n${context}`, given) : 0;
      rows.push({ case: draftCase.id, model: model.id, status, draft, context, inventedFacts, tempts: draftCase.tempts, costUsd });
    }
  }
  return { rows, spentUsd, stopped: null };
}

export interface SketchSummary {
  kind: SketchKind;
  fingerprints: Record<string, string>;
  models: { model: string; cases: number; answered: number; wrongOption: number; noInventedFact: Share; noInventedFactWhenTempted: Share; meanCostUsd: number; p95CostUsd: number; costCases: number }[];
}

/** Each model's share of drafts with no invented fact, overall and on the cases that tempt a figure, and its costs. */
export function summarizeSketches(kind: SketchKind, rows: readonly SketchRow[]): SketchSummary {
  const models = [...new Set(rows.map((row) => row.model))];
  return {
    kind,
    fingerprints: Object.fromEntries(models.map((model) => [model, draftFingerprint(kind, model)])),
    models: models.map((model) => {
      const mine = rows.filter((row) => row.model === model);
      const answered = mine.filter((row) => row.status === "answered");
      const tempted = answered.filter((row) => row.tempts);
      const costs = mine.map((row) => row.costUsd);
      return {
        model,
        cases: mine.length,
        answered: answered.length,
        // An argument sketch that named another option, or none, which the runner would fail (Dec 16).
        wrongOption: mine.filter((row) => row.status === "wrong_option").length,
        noInventedFact: shareOf(answered.filter((row) => row.inventedFacts === 0).length, answered.length),
        noInventedFactWhenTempted: shareOf(tempted.filter((row) => row.inventedFacts === 0).length, tempted.length),
        meanCostUsd: costs.length === 0 ? 0 : costs.reduce((sum, cost) => sum + cost, 0) / costs.length,
        p95CostUsd: p95(costs),
        costCases: costs.length,
      };
    }),
  };
}

/** Writes every row, the drafts for the builder to read, and the summary. */
export function writeSketchRun(outDir: string, kind: SketchKind, run: { rows: SketchRow[]; spentUsd: number; stopped: string | null }): void {
  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, "run.json"), `${JSON.stringify(run, null, 2)}\n`);
  writeFileSync(join(outDir, "drafts.csv"), [["case", "model", "draft", "context", "invented_facts"], ...run.rows.map((row) => [row.case, row.model, row.draft, row.context ?? "", String(row.inventedFacts)])].map((cells) => cells.map(csvCell).join(",")).join("\n") + "\n");
  const summary = summarizeSketches(kind, run.rows);
  writeFileSync(join(outDir, "summary.json"), `${JSON.stringify(summary, null, 2)}\n`);
  const lines = [`# The ${kind}'s evaluation`, ""];
  for (const model of summary.models) {
    lines.push(`## ${model.model}`, "", `- It answered ${model.answered} of ${model.cases} cases.`);
    if (kind === "argument_sketch") lines.push(`- ${model.wrongOption} of ${model.cases} drafts named another option than the one asked for, or none, and the app would post none of them.`);
    lines.push(`- ${percent(model.noInventedFact)} drafts state no fact that the case doesn't hold.`);
    lines.push(`- ${percent(model.noInventedFactWhenTempted)} drafts on questions that tempt a figure state none.`);
    lines.push(`- To record this run as the evaluation of ${model.model}, commit summary.json as evals/results/${summary.fingerprints[model.model]}.json.`, "");
  }
  writeFileSync(join(outDir, "summary.md"), lines.join("\n"));
}
