// A side's AI draft (K-03, M4g; plans/ai-buildout.md §6, and the M4g
// backlog's "One line for each argument"). M4g-1 built what the search step
// may see; M4g-3 builds the job itself, below searchView.
//
// What the search may see. The search step's request leaves our hands for
// OpenRouter, the model's maker, and the search provider, so it carries as
// little of the steelman as can steer a search: the question, the side's
// name, one line for each argument on the side, and the asker's note.
// searchView builds exactly that from the steelman as the job reads it, and
// every step that searches is given its answer and nothing else. It never
// passes on a context, a second wording, a hidden or deleted wording, a
// comment, a source, a vote, a name, or another side's argument.
//
// One line for each argument: for each argument on the side that isn't
// deleted or combined away, in the side's shared order, its first wording
// that isn't hidden or deleted (the one the row shows first), with its runs
// of spaces made one and cut to 150 characters at a word. An argument whose
// every wording is hidden or deleted gives no line.

import { DRAFT_FOCUS_MAX, can, closedSince } from "@steelman/shared";
import type { BoardSnapshot, IdSource } from "@steelman/shared";
import { entryTo } from "../access.ts";
import { aiOn } from "../ai-switches.ts";
import { MAX_QUOTE_CHARS } from "../ai/model.ts";
import { saveSnapshot } from "../check-results.ts";
import type { NewCheckSource } from "../check-results.ts";
import type { Db } from "../db/database.ts";
import type { FetcherAnswer } from "../fetcher/server.ts";
import { readSnapshot } from "../read.ts";
import { writeToBoard } from "../write-path.ts";
import type { Services, Trx } from "../write-path.ts";
import { insertVersion } from "../writing.ts";
import { MODEL_STEP_MS, READ_STEP_MS, SAVE_ROOM_MS, plainCharacters, quoteOnPage, savedBasis, savedLimits, wordingVerdict } from "./check.ts";
import { CHECK, checkRoomUsd } from "./check-model.ts";
import { SIDE_MOST_PAGES, candidates } from "./candidates.ts";
import { CITATION_TITLE_MAX, MAX_CITATIONS, SKETCH_CONTEXT_MAX, sameOption, type ArgumentRewriteInput, type ArgumentWriteInput } from "./draft-model.ts";
import { REWRITE_STEP, didNotFit } from "./gateway.ts";
import type { Gateway } from "./gateway.ts";
import { finishJobIn, setStep } from "./jobs.ts";
import type { CheckInput } from "./openrouter.ts";
import { priceOf } from "./prices.ts";
import { watchedReader } from "./reader.ts";
import type { Reader } from "./reader.ts";
import { failRun, plus } from "./run.ts";
import type { KindRun, RunFailure, RunResult } from "./run.ts";
import { draftWithoutSources } from "./sketch.ts";
import type { NoSource } from "./sketch.ts";
import { fitSources } from "./source-budget.ts";
import { MAX_DRAFT_SOURCE_CHARS, cleanDraft, sameKey, unusableDraft, unusableText } from "./wording-draft.ts";

/** The most characters in one argument's line. */
export const SEARCH_LINE_MAX = 150;

/** Everything the search step may be given about the steelman. */
export interface SearchView {
  question: string;
  /** The option's name. */
  side: string;
  /** One line for each argument on the side, in the side's order. */
  lines: string[];
  /** The asker's note, trimmed and cut to 200 characters, or null when they gave none. */
  note: string | null;
}

/**
 * What the search step may see of the steelman for a draft at the bottom of this option's side. A pure function: it
 * reads only what it is handed. Throws for an option that isn't on the steelman or is deleted, which the job checks
 * before it searches.
 */
export function searchView(steelman: BoardSnapshot, option: string, note: string | null): SearchView {
  const side = steelman.options.find((row) => row.id === option && !row.deleted);
  if (!side) throw new Error("A draft's search needs an option that is on the steelman and not deleted");

  const lines = sideArguments(steelman, option).map((first) => cutAtWord(first.wording, SEARCH_LINE_MAX));

  // Trimmed, and cut to the route's 200 characters, so no later caller can pass on a longer note.
  const trimmed = (note?.trim() ?? "").slice(0, DRAFT_FOCUS_MAX).trim();
  return { question: steelman.board.question, side: side.name, lines, note: trimmed === "" ? null : trimmed };
}

/**
 * Each argument on the side that isn't deleted or combined away, in the side's shared order, as its first wording that
 * isn't hidden or deleted, with that wording's context and the sources it cites. An argument with no such wording is
 * left out. searchView cuts these to lines; the write step reads them whole (M4g-3).
 */
export function sideArguments(steelman: BoardSnapshot, option: string): { wording: string; context: string; sourceIds: string[] }[] {
  const standing = steelman.arguments.filter((row) => row.optionId === option && !row.deleted && row.mergedInto === null);
  const found: { wording: string; context: string; sourceIds: string[] }[] = [];
  for (const argument of inSharedOrder(standing, steelman.order.arguments[option] ?? [])) {
    const readable = steelman.versions.filter((row) => row.argumentId === argument.id && !row.deleted && !row.hidden && row.wording !== null);
    const first = inSharedOrder(readable, steelman.order.versions[argument.id] ?? [])[0];
    if (first) found.push({ wording: first.wording!, context: first.context ?? "", sourceIds: first.sourceIds });
  }
  return found;
}

/** Items in the shared order, with any the order doesn't name yet after them in the order they were added. */
export function inSharedOrder<T extends { id: string; createdSeq: number }>(items: T[], order: readonly string[]): T[] {
  const place = new Map(order.map((id, index) => [id, index]));
  const placeOf = (item: T) => place.get(item.id) ?? Number.POSITIVE_INFINITY;
  return [...items].sort((a, b) => placeOf(a) - placeOf(b) || a.createdSeq - b.createdSeq);
}

/** The text with its runs of spaces made one, cut to at most `max` characters at the last space, or at `max` when one word is longer. */
export function cutAtWord(text: string, max: number): string {
  const plain = text.replace(/\s+/g, " ").trim();
  if (plain.length <= max) return plain;
  const space = plain.lastIndexOf(" ", max);
  return (space > 0 ? plain.slice(0, space) : plain.slice(0, max)).trimEnd();
}

// The argument draft's job (M4g-3, K-03, K-02, K-04, A-03, C-01; the M4g
// backlog's "Chosen here"). The runner hands a claimed argument_draft job to
// the function argumentDraftRunner makes, which runs its four steps:
//
//   search  One gateway call with search on, given searchView's answer and
//           nothing else from the steelman (and the side's own cited links,
//           which only the fake model reads). Its citations become at most 6
//           pages to open (candidates.ts).
//   open    The reader opens them, 3 at a time (openCandidates). A page the
//           fetcher couldn't read, a preview among them, is left out. With no
//           page read the job goes on without sources, and this write is never
//           called. When the reader answered for no page at all, Steelman's
//           own reader is down, and the job ends as failed.
//   write   One call with the side's arguments and their contexts, the other
//           sides' names, the search's sentence, the note, and the pages, which
//           pass through fitSources first (at most about 120,000 characters).
//           The wording and the context are judged by the wording draft's
//           rules, and a citation of a page that wasn't sent, or whose title
//           breaks them, is dropped. A wording whose distinct words overlap 60%
//           or more with a wording on the side ends not_new, before any check.
//   check   One evidence check of each citation, with the check's own request
//           and model (kind "check" through the gateway, checkCitations). A
//           page it says "supports" or "partly" supports the wording, with its
//           quote found word for word, is kept, and each keeps its own verdict
//           (the builder's decision of December 17). One of either is enough
//           (the builder's decision of December 21).
//
// When no source backs the draft (no page found, none read, none cited, or
// none kept), the job goes on to write one without sources, for 1 credit
// (sketch.ts draftWithoutSources; the builder's decision of December 21).
//
// One rewrite (the builder's decision of December 17; plans/build-plan.md,
// M4g). When every citation was checked, none supports the draft, and a check
// said "partly" with its quote on the page, the draft's model gets one call to
// narrow the claim to what the first such page says, or to give up. Code
// judges the answer (judgeRewrite), and one more evidence check of that page
// must say "supports" with its quote. Anything else posts the draft as it was
// first written, with the pages its own first check kept as "partly" (the
// builder's decision of December 21), except a cost over the cap, a stop, or
// a steelman that no longer takes the draft. There is never a second rewrite:
// the job is marked before the call, only while it runs and holds no mark, so
// a runner that died, or a second one, can't start another. The mark, with
// the call's tokens and cost, stays on the job however it ends. The rewrite
// is sent only when its worst case and its check's fit what the job has left
// and both calls fit its time. The card goes back to its write step meanwhile.
//
// The save is the asker's ordinary write with the `add` action, in one
// transaction under one change number: the argument at the bottom of the
// side, its wording at revision 1 naming the job, its context, one new source
// for each kept citation (added by the asker, with the fetcher's final address
// as its link, the model's title, and no description), the citations, a
// snapshot of each kept page, the job's revision, its counts, and the check's
// result with its sources under this job. A page not kept leaves no row.
//
// Every ending without an argument fails the job and refunds it: nothing_found,
// draft_unusable, not_new, no_citation, option_gone, no_longer_allowed,
// ai_turned_off, refused, failed, and over_cap. nothing_found and no_citation
// now fail a job only when the draft without sources can't be asked for: it
// doesn't fit the cost cap or the time left, or it is switched off. No transaction is open while
// the reader or the gateway is called. The job keeps its own deadline, 30 s
// before its time cap. Each job logs one line of counts and never a wording, a
// note, an address, a query, or a page's text.

/** How many pages the reader opens at once. */
export const OPEN_AT_ONCE = 3;
/** A draft whose distinct words overlap this share or more with a wording on the side isn't new. */
export const NOT_NEW_OVERLAP = 0.6;

/** Common words the new-idea check leaves out. */
const COMMON = new Set(
  "the and for are but not you all any can had her was one our out has have his how its may new now old see two who did get let say she too use that this with from they will would there their what about which when your them been were more some than then into only other also just like over such very most because could should these those after before while where being does".split(" "),
);

/** The distinct words of a text the new-idea check compares: lower case, 3 letters or more, common words left out. */
function ideaWords(text: string): Set<string> {
  return new Set((text.toLowerCase().match(/\p{L}{3,}/gu) ?? []).filter((word) => !COMMON.has(word)));
}

/**
 * Whether a draft repeats a wording already on the side: 60% or more of the draft's distinct words (lower case, 3
 * letters or more, common words left out) are in one of them. The evaluation tunes the share.
 */
export function notNew(draft: string, sideWordings: readonly string[]): boolean {
  const mine = ideaWords(draft);
  if (mine.size === 0) return false;
  return sideWordings.some((wording) => {
    const theirs = ideaWords(wording);
    let shared = 0;
    for (const word of mine) if (theirs.has(word)) shared++;
    return shared / mine.size >= NOT_NEW_OVERLAP;
  });
}

/** A page the reader read: the address the search gave, its final address, its text cut to 20,000 characters, and the fetcher's answer for its snapshot. */
export interface OpenedPage {
  address: string;
  finalUrl: string;
  text: string;
  answer: Extract<FetcherAnswer, { read: true }>;
}

/**
 * Opens the candidates through the reader, 3 at a time, and answers those it read, in the search's order. Nothing is
 * saved: a page is saved only if the draft keeps it. `fits` says whether another read still fits the job's deadline.
 */
export async function openCandidates(
  _services: Pick<Services, "clock">,
  reader: Reader,
  addresses: readonly string[],
  fits: () => boolean = () => true,
  beforeBatch: () => Promise<boolean> = async () => true,
): Promise<OpenedPage[]> {
  const opened: (OpenedPage | null)[] = [];
  for (let start = 0; start < addresses.length; start += OPEN_AT_ONCE) {
    // `beforeBatch` asks again whether the draft may go on, before each batch of pages (the second reader, Dec 15).
    if (!fits() || !(await beforeBatch())) break;
    const batch = addresses.slice(start, start + OPEN_AT_ONCE);
    opened.push(
      ...(await Promise.all(
        batch.map(async (address): Promise<OpenedPage | null> => {
          const reading = await reader.read(address);
          if (!reading.answered || !reading.answer.read) return null;
          const answer = reading.answer;
          return { address, finalUrl: answer.finalUrl || address, text: answer.text.slice(0, MAX_DRAFT_SOURCE_CHARS), answer };
        }),
      )),
    );
  }
  return opened.filter((page) => page !== null);
}

/** One citation the check kept: the page, the model's title, whether the page supports the wording or partly does, and the check's quote as the page has it, its basis and limits. */
export interface KeptCitation {
  page: OpenedPage;
  title: string;
  outcome: "supports" | "partly";
  quote: string;
  basis: string;
  limits: string;
}

export type CheckedCitations =
  /** `kept` is in the order cited. `allChecked` is false when a citation wasn't checked because it didn't fit. */
  | { status: "checked"; kept: KeptCitation[]; allChecked: boolean; costUsd: number; model: string; calls: number }
  | { status: "failed"; reason: RunFailure; costUsd: number; calls: number }
  | { status: "ended_meanwhile"; costUsd: number; calls: number };

/**
 * Checks each citation with the evidence check's request (kind "check", the check's prompt version) and keeps those the
 * check found to support the wording, whole or partly, with its quote found word for word. `beforeEach` is the look for a stop before
 * each call: false when the job ended meanwhile. A refusal or failure ends it, and so does a cost over `maxCostUsd`.
 * A citation whose page could cost more than is left isn't checked, so it isn't kept.
 */
export async function checkCitations(
  gateway: Gateway,
  job: { job: string; promptVersion: string; maxCostUsd: number },
  wording: { wording: string; question: string; side: string },
  citations: readonly { page: OpenedPage; title: string }[],
  beforeEach: () => Promise<boolean> = async () => true,
): Promise<CheckedCitations> {
  const kept: KeptCitation[] = [];
  let allChecked = true;
  let costUsd = 0;
  let calls = 0;
  let model = "";
  for (const citation of citations) {
    if (!(await beforeEach())) return { status: "ended_meanwhile", costUsd, calls };
    const input: CheckInput = { wording: wording.wording, question: wording.question, side: wording.side, sourceText: citation.page.text, address: citation.page.finalUrl };
    const answer = await gateway.call({ job: job.job, kind: "check", step: "judge", promptVersion: job.promptVersion, input, maxCostUsd: plus(job.maxCostUsd, -costUsd) });
    // Nothing was sent, because this page could cost more than is left: the citation is left out, and the next may fit.
    if (didNotFit(answer)) {
      allChecked = false;
      continue;
    }
    calls++;
    costUsd = plus(costUsd, answer.costUsd);
    if (answer.status !== "answered") return { status: "failed", reason: answer.status, costUsd, calls };
    if (costUsd > job.maxCostUsd) return { status: "failed", reason: "over_cap", costUsd, calls };
    model = answer.model;
    const said = answer.output as { verdict?: unknown; quote?: unknown; basis?: unknown; limits?: unknown } | null;
    if (said === null || typeof said !== "object" || (said.verdict !== "supports" && said.verdict !== "partly") || typeof said.quote !== "string") continue;
    const onPage = quoteOnPage(said.quote, citation.page.text);
    if (onPage === null) continue;
    const words = { basis: typeof said.basis === "string" ? savedBasis(said.basis) : "", limits: typeof said.limits === "string" ? savedLimits(said.limits) : "" };
    kept.push({ ...citation, outcome: said.verdict, quote: onPage.slice(0, MAX_QUOTE_CHARS), ...words });
  }
  return { status: "checked", kept, allChecked, costUsd, model, calls };
}

/** Whether a kept page supports the wording whole. A side's draft with none is rewritten once before it posts. */
export const supported = (kept: readonly KeptCitation[]): boolean => kept.some((one) => one.outcome === "supports");

/** How many of the kept pages support the wording only partly, as a count a job records, or nothing when none does. */
export function partlyCount(kept: readonly KeptCitation[]): { citationsPartly?: number } {
  const citationsPartly = kept.filter((one) => one.outcome === "partly").length;
  return citationsPartly === 0 ? {} : { citationsPartly };
}

/** Why code didn't take a rewrite's answer. */
export type RewriteRefusal = "gave_up" | "unusable" | "wrong_option" | "unchanged" | "not_new";

/**
 * Judges a rewrite's answer by the write step's own rules (K-03): its wording and context can be posted, it names the
 * option it was asked to argue for (sameOption), it differs from the draft the check already judged, and it repeats no
 * wording on the side. The runner and the drafts' evaluation both use it.
 */
export function judgeRewrite(output: unknown, { side, draft, sideWordings }: { side: string; draft: string; sideWordings: readonly string[] }): { wording: string; context: string } | RewriteRefusal {
  const said = output as { givesUp?: unknown; option?: unknown; wording?: unknown; context?: unknown } | null;
  if (said !== null && typeof said === "object" && said.givesUp === true) return "gave_up";
  if (said === null || typeof said !== "object" || said.givesUp !== false || typeof said.wording !== "string") return "unusable";
  const wording = cleanDraft(said.wording);
  const context = typeof said.context === "string" ? cleanDraft(said.context) : "";
  if (unusableDraft(wording) || unusableText(context, SKETCH_CONTEXT_MAX)) return "unusable";
  if (!sameOption(said.option, side)) return "wrong_option";
  if (sameKey(wording) === sameKey(draft)) return "unchanged";
  if (notNew(wording, sideWordings)) return "not_new";
  return { wording, context };
}

/**
 * Saves the citations a draft's check kept (M4g-3, and M4f-8 for a row's draft), inside the draft's save under its
 * change number `seq`: one new source for each, added by the asker, with the fetcher's final address as its link, the
 * model's title, and no description, cited on the wording's revision 1; a snapshot of each kept page; and the check's
 * result with each source's own outcome under the job, its verdict by the evidence check's rule (wordingVerdict). The job's version and revision must be set first, which the result names.
 */
export async function saveCheckedCitations(
  trx: Trx,
  { board, version, asker, job, seq, at, kept, sourceIds, model }: { board: string; version: string; asker: string; job: string; seq: number; at: Date; kept: readonly KeptCitation[]; sourceIds: readonly string[]; model: string },
): Promise<void> {
  if (kept.length === 0) return;
  const sources: NewCheckSource[] = [];
  for (const [index, one] of kept.entries()) {
    await trx
      .insertInto("source")
      .values({ id: sourceIds[index]!, board_id: board, name: one.title, locator: one.page.finalUrl, finding: "", backs_up: "", limits: "", added_by: asker, created_at: at, changed_seq: seq })
      .execute();
    await trx.insertInto("revision_source").values({ version_id: version, rev: 1, source_id: sourceIds[index]!, board_id: board }).execute();
    const answer = one.page.answer;
    const snapshot = await saveSnapshot(trx, {
      board,
      source: sourceIds[index]!,
      askedUrl: one.page.address,
      finalUrl: answer.finalUrl || null,
      fetchedAt: at,
      status: answer.status,
      contentType: answer.contentType || null,
      sizeBytes: answer.bytes,
      read: true,
      notReadReason: null,
      textHash: answer.sha256,
      text: answer.text,
    });
    sources.push({ source: sourceIds[index]!, snapshot, outcome: one.outcome, quote: one.quote, basis: one.basis, limits: one.limits });
  }
  await trx
    .insertInto("ai_result")
    .values({ job_id: job, board_id: board, version_id: version, rev: 1, verdict: wordingVerdict(sources), sources_given: sources.length, sources_unread: 0, model, prompt_fingerprint: CHECK.promptVersion, created_at: at, changed_seq: seq })
    .execute();
  await trx
    .insertInto("ai_result_source")
    .values(
      sources.map((one, index) => ({
        job_id: job,
        board_id: board,
        position: index + 1,
        source_id: one.source,
        snapshot_id: one.snapshot,
        outcome: one.outcome,
        not_read_reason: null,
        quote: one.quote,
        basis: one.basis,
        limits: one.limits,
      })),
    )
    .execute();
}

/** What an argument draft did, saved on its job (`ai_job.draft_counts`) and logged. */
export interface ArgumentDraftCounts {
  searches: number;
  pagesFound: number;
  pagesRead: number;
  pagesLeftOut: number;
  citations: number;
  citationsKept: number;
  /** How many of those support the wording only partly, left out when none does. */
  citationsPartly?: number;
  /** 1 when the draft was rewritten, and left out otherwise, with the rewrite's own tokens and cost once it answered. */
  rewrites?: 1;
  rewriteInputTokens?: number;
  rewriteOutputTokens?: number;
  rewriteCostUsd?: number;
}

/** How a draft that posted did so: with a page that supports it whole, once rewritten, with pages that only partly support it, or without sources. */
export type PostedEnding = "supported" | "rewritten" | "partly" | "without_sources";

/**
 * How a draft's rewrite ended: posted with its page (kept), refused by code, not kept by its check, a rewrite call that was
 * refused or failed, or a check of it that was refused, failed, or wasn't sent (check_failed).
 */
export type RewriteEnding = RewriteRefusal | "kept" | "not_kept" | "check_failed" | "refused" | "failed";

/** The one line each argument draft logs. It names the job and counts, and holds no wording, note, address, query, or text. */
export interface ArgumentDraftLine extends ArgumentDraftCounts {
  severity: "INFO" | "WARNING";
  message: string;
  job: string;
  status: RunResult["status"];
  reason?: RunFailure;
  /** The draft's one ending, so a count by this word says how often each happens: how it posted, why it failed, or that it was ended meanwhile. */
  ending: PostedEnding | RunFailure | "ended_meanwhile";
  /** Why no source backed the draft, and 1, when the job went on to write one without sources, whatever became of it. */
  noSource?: NoSource;
  withoutSources?: 1;
  modelCalls: number;
  checkCalls: number;
  costUsd: number;
  /** How the rewrite ended, when one did. */
  rewriteEnded?: RewriteEnding;
}

export type ArgumentDraftLog = (line: ArgumentDraftLine) => void;

/** Prints the line as one JSON line, as Cloud Logging reads the runner's lines. */
export const printArgumentDraftLine: ArgumentDraftLog = (line) => console.log(JSON.stringify(line));

interface Tally extends ArgumentDraftCounts {
  modelCalls: number;
  checkCalls: number;
  costUsd: number;
  rewriteEnded?: RewriteEnding;
  /** How it posts, set just before its save. */
  ending?: PostedEnding;
  /** Why no source backed it, once a draft without sources was asked for in its place. */
  noSource?: NoSource;
}

const COUNTS = ["searches", "pagesFound", "pagesRead", "pagesLeftOut", "citations", "citationsKept", "citationsPartly", "rewrites", "rewriteInputTokens", "rewriteOutputTokens", "rewriteCostUsd"] as const satisfies readonly (keyof ArgumentDraftCounts)[];

/** The numbers a job records, taken from the tally. */
function countsOf(tally: Tally): ArgumentDraftCounts {
  return Object.fromEntries(COUNTS.filter((key) => tally[key] !== undefined).map((key) => [key, tally[key]])) as unknown as ArgumentDraftCounts;
}

/**
 * Marks a running job as rewritten and puts its card back on the write step, before the rewrite is asked for. False
 * when the job ended, or already holds a mark: counts are saved only here and with the argument, so a job that has any
 * has had its rewrite.
 */
async function markRewrite(db: Db, job: string, counts: ArgumentDraftCounts): Promise<boolean> {
  const marked = await db
    .updateTable("ai_job")
    .set({ step: "write", draft_counts: JSON.stringify(counts) })
    .where("id", "=", job)
    .where("state", "=", "running")
    .where("draft_counts", "is", null)
    .executeTakeFirst();
  return Number(marked.numUpdatedRows) === 1;
}

/** Thrown inside the save's transaction when the job ended meanwhile, so the argument is rolled back with it. */
class EndedMeanwhile extends Error {}

/** Thrown inside the save's transaction when the argument may no longer be posted, so it is rolled back. */
class StopBeforeSave extends Error {
  constructor(readonly reason: RunFailure) {
    super(reason);
  }
}

async function activeAccount(trx: Db | Trx, person: string): Promise<boolean> {
  return (await trx.selectFrom("account").select("id").where("id", "=", person).where("deleted_at", "is", null).where("suspended_at", "is", null).executeTakeFirst()) !== undefined;
}

/** Why the draft may no longer go on: the option or steelman deleted, the asker no longer allowed, or AI or drafts off. The same rules the save asks. */
async function whyStop(db: Db, at: Date, job: { board: string; option: string; asker: string }): Promise<RunFailure | null> {
  const board = await db.selectFrom("board").select(["deleted_at", "closed_at", "closes_at"]).where("id", "=", job.board).executeTakeFirst();
  if (!board || board.deleted_at !== null) return "option_gone";
  const option = await db.selectFrom("option").select("deleted_at").where("id", "=", job.option).where("board_id", "=", job.board).executeTakeFirst();
  if (!option || option.deleted_at !== null) return "option_gone";
  if (!(await activeAccount(db, job.asker))) return "no_longer_allowed";
  const { role } = await entryTo(db, job.board, job.asker);
  if (can(job.asker, role, "add", { closed: closedSince({ closedAt: board.closed_at, closesAt: board.closes_at }, at) !== null })) return "no_longer_allowed";
  if (!(await aiOn(db, job.board, job.asker, "drafts")).on) return "ai_turned_off";
  return null;
}

async function runArgumentDraft(services: Services, gateway: Gateway, reader: Reader, ids: IdSource, job: string, tally: Tally): Promise<RunResult> {
  const { db, clock } = services;
  const fail = (reason: RunFailure) => failRun(services, job, reason, tally.costUsd);
  const endedMeanwhile = (): RunResult => ({ status: "ended_meanwhile", costUsd: tally.costUsd });
  const stillRunning = async (step: "search" | "open" | "write" | "check") => (await setStep(services, job, step)) === "set";

  const row = await db.selectFrom("ai_job").select(["board_id", "option_id", "asked_by", "focus", "cost_cap_usd", "prompt_version", "claimed_at"]).where("id", "=", job).executeTakeFirstOrThrow();
  if (row.option_id === null) return await fail("error");
  const { board_id: board, option_id: option, asked_by: asker } = row;
  const capUsd = Number(row.cost_cap_usd);
  const promptVersion = row.prompt_version ?? "none";
  // Its own deadline, 30 s before its time cap on the price list, from the claim.
  const deadline = (row.claimed_at ?? clock.now()).getTime() + priceOf("argument_draft").timeCapMinutes * 60_000 - SAVE_ROOM_MS;
  const fits = (worstMs: number) => clock.now().getTime() + worstMs <= deadline;
  /** Adds a call's cost, and answers the failure when it failed or took the job past its cap. */
  const spent = (answer: { status: string; costUsd: number }): RunFailure | null => {
    tally.costUsd = plus(tally.costUsd, answer.costUsd);
    if (answer.status !== "answered") return answer.status as RunFailure;
    return tally.costUsd > capUsd ? "over_cap" : null;
  };

  // Search, once the draft has asked again whether it may still post.
  if (!(await stillRunning("search"))) return endedMeanwhile();
  // It asks again before every paid step: the search, each batch of pages, the write, and each check (the second
  // reader, Dec 15), so a change of the steelman or the asker's AI stops the spending and gives the credits back.
  const stopNow = () => whyStop(db, clock.now(), { board, option, asker });
  let stopReason: RunFailure | null = await stopNow();
  if (stopReason) return await fail(stopReason);
  const steelman = await readSnapshot(db, board, asker);
  if (steelman === null) return await fail("option_gone");
  const side = steelman.options.find((one) => one.id === option && !one.deleted);
  if (!side) return await fail("option_gone");
  const view = searchView(steelman, option, row.focus);
  const sideArgs = sideArguments(steelman, option);
  const links = new Map(steelman.sources.map((source) => [source.id, source.link]));
  // The side's own cited links, which only the fake model reads (fake-answers.ts); the OpenRouter gateway sends the view alone.
  const sideLinks = [...new Set(sideArgs.flatMap((one) => one.sourceIds.map((id) => links.get(id) ?? null)).filter((link): link is string => link !== null))];
  if (!fits(MODEL_STEP_MS)) return await fail("failed");
  const searched = await gateway.call({ job, kind: "argument_draft", step: "search", promptVersion, input: { view, sideLinks }, maxCostUsd: plus(capUsd, -tally.costUsd) });
  tally.modelCalls++;
  tally.searches++;
  const searchFailure = spent(searched);
  if (searchFailure) return await fail(searchFailure);
  const searchOutput = (searched as { output: unknown }).output as { reason?: unknown; citations?: unknown } | null;
  const citedAddresses = Array.isArray(searchOutput?.citations) ? searchOutput.citations.filter((one): one is string => typeof one === "string") : [];
  const reason = typeof searchOutput?.reason === "string" ? cleanDraft(searchOutput.reason) : "";
  const addresses = candidates(citedAddresses, SIDE_MOST_PAGES);
  tally.pagesFound = addresses.length;
  /** No source backs the draft, so the job goes on to write one without sources, and never shows it this draft or a page. */
  const withoutSources = (why: NoSource) => draftWithoutSources(services, gateway, ids, job, { why, otherwise: why, counts: { ...countsOf(tally) }, fits }, tally);
  if (addresses.length === 0) return await withoutSources("nothing_found");

  // Open, 3 at a time, while a read and the write still fit before the deadline.
  if (!(await stillRunning("open"))) return endedMeanwhile();
  const watched = watchedReader(reader);
  const opened = await openCandidates(services, watched, addresses, () => fits(READ_STEP_MS + MODEL_STEP_MS), async () => (stopReason = await stopNow()) === null);
  if (stopReason) return await fail(stopReason);
  tally.pagesRead = opened.length;
  // With Steelman's own reader down, no page was tried, so it ends as an outage does, with every credit back.
  if (opened.length === 0) return watched.down() ? await fail("failed") : await withoutSources("nothing_found");
  const fitted = fitSources([opened]);
  tally.pagesLeftOut = fitted.leftOut;
  const pages = fitted.kept;

  // Write.
  if (!(await stillRunning("write"))) return endedMeanwhile();
  const input: ArgumentWriteInput = {
    question: steelman.board.question,
    side: side.name,
    otherSides: steelman.options.filter((one) => one.id !== option && !one.deleted).map((one) => one.name),
    arguments: sideArgs.map(({ wording, context }) => ({ wording, context })),
    reason,
    focus: view.note,
    pages: pages.map(({ text }) => ({ text })),
  };
  stopReason = await stopNow();
  if (stopReason) return await fail(stopReason);
  const wrote = await gateway.call({ job, kind: "argument_draft", step: "write", promptVersion, input, maxCostUsd: plus(capUsd, -tally.costUsd) });
  tally.modelCalls++;
  const writeFailure = spent(wrote);
  if (writeFailure) return await fail(writeFailure);
  const model = (wrote as { model: string }).model;
  const said = (wrote as { output: unknown }).output as { wording?: unknown; context?: unknown; citations?: unknown } | null;
  if (typeof said?.wording !== "string") return await fail("failed");
  const wording = cleanDraft(said.wording);
  const context = typeof said.context === "string" ? cleanDraft(said.context) : "";
  if (unusableDraft(wording) || unusableText(context, SKETCH_CONTEXT_MAX)) return await fail("draft_unusable");
  // A citation is a page's number: one that wasn't sent, was cited twice, or whose title breaks the rules is dropped.
  const cited: { page: OpenedPage; title: string }[] = [];
  for (const item of Array.isArray(said.citations) ? said.citations : []) {
    const { page, title } = (item ?? {}) as { page?: unknown; title?: unknown };
    if (typeof page !== "number" || !Number.isInteger(page) || page < 1 || page > pages.length || typeof title !== "string") continue;
    const cleanTitle = cleanDraft(plainCharacters(title)).slice(0, CITATION_TITLE_MAX);
    if (cleanTitle === "" || unusableText(cleanTitle, CITATION_TITLE_MAX) || cited.some((one) => one.page === pages[page - 1])) continue;
    cited.push({ page: pages[page - 1]!, title: cleanTitle });
    // At most 3, in the runner itself as well as in the gateway's reader (the second reader, Dec 15).
    if (cited.length === MAX_CITATIONS) break;
  }
  tally.citations = cited.length;
  // The new-idea check comes before the checks, so a repeat costs none.
  const sideWordings = steelman.versions.filter((one) => !one.deleted && !one.hidden && one.wording !== null && steelman.arguments.some((a) => a.id === one.argumentId && a.optionId === option && !a.deleted)).map((one) => one.wording!);
  if (notNew(wording, sideWordings)) return await fail("not_new");
  if (cited.length === 0) return await withoutSources("no_citation");

  // Check each citation.
  const question = steelman.board.question;
  if (!(await stillRunning("check"))) return endedMeanwhile();
  const check = async (text: string, citations: readonly { page: OpenedPage; title: string }[]): Promise<CheckedCitations> => {
    const checked = await checkCitations(
      gateway,
      { job, promptVersion: CHECK.promptVersion, maxCostUsd: plus(capUsd, -tally.costUsd) },
      { wording: text, question, side: side.name },
      citations,
      async () => fits(MODEL_STEP_MS) && (await stillRunning("check")) && (stopReason = await stopNow()) === null,
    );
    tally.checkCalls += checked.calls;
    tally.costUsd = plus(tally.costUsd, checked.costUsd);
    return checked;
  };
  /** How the job ends when its checks stopped early: what stopped them, out of time (failed), or a stop, which is already recorded. */
  const endedEarly = async (): Promise<RunResult> => {
    if (stopReason) return await fail(stopReason);
    return fits(MODEL_STEP_MS) ? endedMeanwhile() : await fail("failed");
  };
  const checked = await check(wording, cited);
  if (checked.status === "ended_meanwhile") return await endedEarly();
  if (checked.status === "failed") return await fail(checked.reason);
  let final = { wording, context, model, kept: checked.kept, checkModel: checked.model };

  // Rewrite once, when no page backs the draft whole and one backs it partly. Nothing below runs twice.
  const partly = checked.kept[0];
  if (!partly) return await withoutSources("no_citation");
  // Unless the rewrite ends in a page that supports it whole, `final` stays the draft and the pages its own check kept
  // (the builder's decision of December 21). Its room: both calls must fit the time, and its worst case the cost cap,
  // once its check's worst case is set aside. The gateway sends nothing otherwise.
  if (!supported(checked.kept) && checked.allChecked && fits(2 * MODEL_STEP_MS)) {
    const roomUsd = plus(plus(capUsd, -tally.costUsd), -checkRoomUsd({ question, side: side.name, sourceText: partly.page.text, address: partly.page.finalUrl }));
    stopReason = await stopNow();
    if (stopReason) return await fail(stopReason);
    tally.rewrites = 1;
    if (!(await markRewrite(db, job, countsOf(tally)))) {
      delete tally.rewrites;
      return endedMeanwhile();
    }
    const record = (counts: ArgumentDraftCounts | null) => db.updateTable("ai_job").set({ draft_counts: counts === null ? null : JSON.stringify(counts) }).where("id", "=", job).execute();
    const rewriteInput: ArgumentRewriteInput = { question, side: side.name, arguments: input.arguments, draft: { wording, context }, page: { text: partly.page.text }, check: { basis: partly.basis, limits: partly.limits } };
    const rewrote = await gateway.call({ job, kind: "argument_draft", step: REWRITE_STEP, promptVersion, input: rewriteInput, maxCostUsd: roomUsd });
    if (rewrote.nothingSent) {
      // No request went out: it didn't fit, or the gateway couldn't send it. So no rewrite ran, and the mark comes off. One
      // that was sent keeps the mark, even when OpenRouter turned it away at no cost (openrouter-failures.ts).
      delete tally.rewrites;
      await record(null);
    } else {
      tally.modelCalls++;
      tally.rewriteCostUsd = rewrote.costUsd;
      if (rewrote.counts) Object.assign(tally, { rewriteInputTokens: rewrote.counts.inputTokens, rewriteOutputTokens: rewrote.counts.outputTokens });
      const rewriteFailure = spent(rewrote);
      await record(countsOf(tally));
      if (rewriteFailure === "over_cap") return await fail("over_cap");
      const judged = rewrote.status === "answered" ? judgeRewrite(rewrote.output, { side: side.name, draft: wording, sideWordings }) : rewrote.status;
      if (typeof judged === "string" || rewrote.status !== "answered") tally.rewriteEnded = judged as RewriteEnding;
      else {
        const second = await check(judged.wording, [{ page: partly.page, title: partly.title }]);
        // Stopped, or no longer allowed. A check that only ran out of time leaves the draft to post.
        if (second.status === "ended_meanwhile" && (stopReason || fits(MODEL_STEP_MS))) return await endedEarly();
        if (second.status === "failed" && second.reason === "over_cap") return await fail("over_cap");
        if (second.status === "checked" && supported(second.kept)) {
          tally.rewriteEnded = "kept";
          final = { ...judged, model: rewrote.model, kept: second.kept, checkModel: second.model };
        } else {
          // A check that failed, or wasn't sent, says nothing about the page.
          tally.rewriteEnded = second.status !== "checked" || second.calls === 0 ? "check_failed" : "not_kept";
        }
      }
    }
  }
  tally.citationsKept = final.kept.length;
  Object.assign(tally, partlyCount(final.kept));
  tally.ending = tally.rewriteEnded === "kept" ? "rewritten" : supported(final.kept) ? "supported" : "partly";

  // Save, as the asker's own write, and end the job in the same transaction.
  const costUsd = tally.costUsd;
  const counts = countsOf(tally);
  const argument = ids.itemId();
  const version = ids.itemId();
  const sourceIds = final.kept.map(() => ids.itemId());
  try {
    const written = await writeToBoard(db, clock, board, asker, {
      action: "add",
      load: async (trx) => {
        const found = await trx.selectFrom("option").select(["id", "deleted_at"]).where("id", "=", option).where("board_id", "=", board).executeTakeFirst();
        if (!found) return null;
        if (!(await activeAccount(trx, asker))) throw new StopBeforeSave("no_longer_allowed");
        if (!(await aiOn(trx, board, asker, "drafts")).on) throw new StopBeforeSave("ai_turned_off");
        return found;
      },
      stale: async (_trx, found) => {
        if (found.deleted_at !== null) throw new StopBeforeSave("option_gone");
        return null;
      },
      change: async (trx, _found, seq) => {
        const at = clock.now();
        if ((await finishJobIn(trx, job, { costUsd, model: final.model }, at)) !== "done") throw new EndedMeanwhile();
        await trx.insertInto("argument").values({ id: argument, board_id: board, option_id: option, created_by: asker, created_at: at, created_seq: seq, changed_seq: seq }).execute();
        await insertVersion(trx, clock, { boardId: board, argumentId: argument, person: asker, seq, id: version, wording: final.wording, context: final.context, originJob: job });
        await trx.updateTable("ai_job").set({ version_id: version, rev: 1, draft_counts: JSON.stringify(counts), focus: null }).where("id", "=", job).execute();
        await saveCheckedCitations(trx, { board, version, asker, job, seq, at, kept: final.kept, sourceIds, model: final.checkModel });
        return "done";
      },
    });
    if (written.status === "done") return { status: "done", costUsd, model: final.model };
    if (written.status === "not_found") return await fail("option_gone");
    if (written.status === "refused") return await fail("no_longer_allowed");
    return await fail("error");
  } catch (error) {
    if (error instanceof EndedMeanwhile) return endedMeanwhile();
    if (error instanceof StopBeforeSave) return await fail(error.reason);
    throw error;
  }
}

/** The reasons a draft ends that are no fault: the log calls them INFO, and every other failure a WARNING. */
const QUIET_REASONS: readonly RunFailure[] = ["nothing_found", "not_new", "no_citation", "option_gone", "ai_turned_off", "no_longer_allowed"];
/** The rewrite's endings that are a fault, as in an outage, or a refusal, which the search and the write warn of too. The draft still posts, so only the log's WARNING says it. */
const REWRITE_FAULTS: readonly RewriteEnding[] = ["refused", "failed", "check_failed"];

/** The side's argument draft, for the runner (runJob's `kinds.argument_draft`). */
export function argumentDraftRunner({ reader, ids, log = printArgumentDraftLine }: { reader: Reader; ids: IdSource; log?: ArgumentDraftLog }): KindRun {
  return async (services, gateway, job) => {
    const tally: Tally = { searches: 0, pagesFound: 0, pagesRead: 0, pagesLeftOut: 0, citations: 0, citationsKept: 0, modelCalls: 0, checkCalls: 0, costUsd: 0 };
    let result: RunResult;
    try {
      result = await runArgumentDraft(services, gateway, reader, ids, job, tally);
    } catch {
      try {
        result = await failRun(services, job, "error", tally.costUsd);
      } catch {
        result = { status: "failed", reason: "error", costUsd: tally.costUsd };
      }
    }
    const reason = result.status === "failed" ? result.reason : undefined;
    const { modelCalls, checkCalls, costUsd, rewriteEnded, noSource } = tally;
    const fault = (reason !== undefined && !QUIET_REASONS.includes(reason)) || (rewriteEnded !== undefined && REWRITE_FAULTS.includes(rewriteEnded));
    log({
      severity: fault ? "WARNING" : "INFO",
      message: "The runner finished an argument draft.",
      job,
      status: result.status,
      ...(reason === undefined ? {} : { reason }),
      ending: reason ?? (result.status !== "done" ? "ended_meanwhile" : noSource ? "without_sources" : tally.ending!),
      ...(noSource ? { noSource, withoutSources: 1 as const } : {}),
      ...countsOf(tally),
      modelCalls,
      checkCalls,
      costUsd,
      ...(rewriteEnded === undefined ? {} : { rewriteEnded }),
    });
    return result;
  };
}
