// A row's AI wording draft (M4f-2, K-03, K-04, A-05; plans/build-plan.md,
// M4f, and plans/ai-buildout.md §4, "How AI output joins the board"). The
// runner hands a claimed wording_draft job to the function wordingDraftRunner
// makes, which runs its three steps:
//
//   read     The job's argument as it is now, following a combination; its
//            wordings that are neither hidden nor deleted, in the row's order,
//            with their contexts; the steelman's question; and the option's
//            name. The row's order is the published order the board shows.
//   sources  The sources the row's top three wordings cite (the builder's
//            decision of Dec 12): the first wording's, then the second's, then
//            the third's, each wording's in the order the board lists them (by
//            the source's ID), a source two of them cite read once, at most 10
//            in all, each read as the evidence check reads one (check.ts readSource: a page read from the same
//            link in the last 30 days is reused, and a new one is saved as a
//            snapshot), and cut to 20,000 characters. A source marked
//            unavailable, or with no web link, isn't fetched. The search's
//            new pages are opened too (M4f-8). With none of either read, the
//            job goes on without sources before the write, or ends as failed
//            when Steelman's own reader answered for none. The sources read then pass
//            through fitSources (source-budget.ts, M4f-7): the first wording's
//            first, then the other top wordings', each kept whole while all
//            of them stay within 120,000 characters. A source that doesn't
//            fit isn't given to the model or cited, and draft_counts says how
//            many were left out.
//   write    One model call with what was read and the asker's note, after a
//            look for a stop. The wording that comes back is put in plain
//            characters (NFKC, with control and format characters taken
//            out), has its spaces collapsed, and is trimmed. One that is empty, longer than 500
//            characters, or holds a web or email address or Markdown or HTML
//            markup fails the job with draft_unusable.
//
// The save is the asker's ordinary write: one writeToBoard with the `add`
// action, so a closed steelman or a lower role refuses it. Its load step also
// refuses a suspended or deleted account (no_longer_allowed) and asks again
// whether AI and the space's drafts are on (ai_turned_off). In that one
// transaction, under one change number, it adds the wording at the end of the
// row at revision 1 naming the job as its origin, cites the sources it read
// (fetched now or reused) and no others, ends the job done with its cost (finishJobIn), and records on
// the job the wording it posted, what it read (draft_counts), and the note
// cleared. The board row is locked first (the change number), then the job's
// row, as the lock order in jobs.ts sets. A wording equal to one already in
// the row, ignoring case, spacing, and punctuation, fails it with draft_same,
// and an argument or steelman deleted meanwhile with argument_gone.
//
// Asking again. A draft may wait in the queue, so before its first read it
// asks the same questions as the save (whyStop) and stops before any read or
// model call when it may no longer post.
//
// Its sources (the builder's decision of December 17). Each new page the draft
// cites is checked, and one that supports the wording, whole or partly, is
// attached with its own verdict. A draft that would have no source, carried
// over or new, isn't posted: the job goes on to write one without sources, for
// 1 credit (sketch.ts draftWithoutSources; the builder's decision of December
// 21). Only when that can't be asked for does it end no_citation, with every
// credit back.
//
// How it ends. Every failure fails the job and refunds its credits, and
// failJob clears the note. A stop, the sweep, or a switch that ends it
// meanwhile ends it with no wording. The draft keeps the check's deadline:
// a read starts only when it and the model call still fit before 30 s ahead
// of its time cap on the price list, so the write always has its time. A read's worst
// case is 140 s and the call's 90 s, so a read starts only by 340 s after the
// claim: at worst 3 reads that each hit their time limit, while ten reads of a
// few seconds each fit easily. A source with no time left isn't read or cited.
//
// No transaction is open while the reader or the model is called. Each draft
// logs one line with its job, its counts, and its cost, and never a wording,
// a note, an address, or a source's text.

import { sql } from "kysely";
import { can, closedSince, webLink } from "@steelman/shared";
import type { IdSource } from "@steelman/shared";
import { entryTo } from "../access.ts";
import { aiOn } from "../ai-switches.ts";
import { argumentNow } from "../votes.ts";
import { writeToBoard } from "../write-path.ts";
import type { Services, Trx } from "../write-path.ts";
import { insertVersion } from "../writing.ts";
import { checkCitations, cutAtWord, openCandidates, partlyCount, saveCheckedCitations, supported } from "./argument-draft.ts";
import type { OpenedPage } from "./argument-draft.ts";
import { ROW_MOST_PAGES, candidates } from "./candidates.ts";
import { MODEL_STEP_MS, READ_STEP_MS, SAVE_ROOM_MS, holdsAddress, plainCharacters, readSource } from "./check.ts";
import { CHECK } from "./check-model.ts";
import { CITATION_TITLE_MAX } from "./draft-model.ts";
import type { SearchViewInput } from "./draft-model.ts";
import type { Gateway } from "./gateway.ts";
import { finishJobIn, setStep } from "./jobs.ts";
import { priceOf } from "./prices.ts";
import { draftWithoutSources } from "./sketch.ts";
import type { NoSource } from "./sketch.ts";
import { fitSources } from "./source-budget.ts";
import { watchedReader } from "./reader.ts";
import type { Reader } from "./reader.ts";
import { failRun, plus } from "./run.ts";
import type { KindRun, RunFailure, RunResult } from "./run.ts";

/** How many of the row's wordings, from the top, a draft reads the sources of. */
export const DRAFT_SOURCE_WORDINGS = 3;
/** The most sources a draft reads, as the evidence check's limit: the first 10 the top three wordings cite. */
export const MAX_DRAFT_SOURCES = 10;
/** Each source's text is cut to this many characters before the model reads it. */
export const MAX_DRAFT_SOURCE_CHARS = 20_000;
/** The longest wording a draft may post, as a person's wording may be. */
export const MAX_DRAFT_CHARS = 500;

/** What the model is given for a row's draft. It holds no name, vote, comment, other row, or hidden or deleted wording. */
export interface WordingDraftInput {
  /** The steelman's question. */
  question: string;
  /** The name of the option the row is under. */
  option: string;
  /** The row's wordings that are neither hidden nor deleted, in the row's order, the first one first. */
  wordings: { wording: string; context: string }[];
  /** The text of each source of the top three wordings that was read and fit within 120,000 characters, each cut to 20,000. Not its address: the draft never cites one. */
  sources: { text: string }[];
  /** The new pages the search found and the draft opened (M4f-8), numbered after the sources. */
  pages: { text: string }[];
  /** The asker's note, or null when they wrote none. */
  focus: string | null;
}

/** What a posted draft read, saved on its job (`ai_job.draft_counts`) for the byline's hover. */
export interface DraftCounts {
  /** How many wordings of the row it read. */
  wordings: number;
  /** How many sources the row's top three wordings cite, each counted once. */
  sources: number;
  /** How many of them the model read, fetched now or reused from a page saved in the last 30 days, which are the ones it cites. */
  sourcesRead: number;
  /** How many it read but left out of the write step, because they didn't fit within 120,000 characters (M4f-7). */
  sourcesLeftOut: number;
  /** How many searches it made, how many new pages it read, and how many of their citations the check kept (M4f-8). */
  searches: number;
  newPagesRead: number;
  /** How many of the new pages the model cited, before its check, so the hover can tell a draft that cited none. */
  citations: number;
  citationsKept: number;
  /** How many of those support the wording only partly, left out when none does. */
  citationsPartly?: number;
}

/**
 * What the row's search step may see (M4f-8, chosen on December 15): the question, the option's name, the row's first
 * wording cut to 150 characters at a word (as M4g's line for an argument), and the note. Never the other wordings,
 * contexts, sources, comments, or names.
 */
export function rowSearchView({ question, option, firstWording, note }: { question: string; option: string; firstWording: string; note: string | null }): SearchViewInput {
  const trimmed = note?.trim() ?? "";
  return { question, side: option, lines: [cutAtWord(firstWording, 150)], note: trimmed === "" ? null : trimmed };
}

/**
 * The model's wording in plain characters (check.ts plainCharacters: compatibility forms made plain, and control and
 * format characters taken out), with its spaces collapsed, trimmed. It is what is judged, compared for draft_same, and
 * posted.
 */
export function cleanDraft(text: string): string {
  return plainCharacters(text).replace(/\s+/gu, " ").trim();
}

/** Anything with an @ between two characters, as an email address has. */
const EMAIL = /\S@\S/u;
/** Markdown: bold, underline, strike, code, a link, a heading, a list item, a quote, or emphasis with * or _. */
const MARKDOWN = /\*\*|__|~~|`|\[[^\]]*\]\([^)]*\)|^#{1,6}\s|^[-*+>]\s|(?:^|\s)[*_][^\s*_][^*_]*[*_](?=$|\s|[.,;:!?])/u;
/** HTML: a tag, or an entity such as &amp; or &#38;. */
const HTML = /<\/?[a-z][^<>]*>|&(?:[a-z]+|#\d+);/iu;

/** Whether a cleaned wording can't be posted: empty, longer than 500 characters, or holding an address or markup. */
export function unusableDraft(wording: string): boolean {
  return wording === "" || unusableText(wording, MAX_DRAFT_CHARS);
}

/** Whether cleaned text from a model can't be posted: longer than `max` characters, or holding an address or markup. An argument draft's context and titles follow it too (M4g-3). */
export function unusableText(text: string, max: number): boolean {
  return text.length > max || holdsAddress(text) || EMAIL.test(text) || MARKDOWN.test(text) || HTML.test(text);
}

/** A wording as draft_same compares it: lower case, with every space and punctuation mark taken out. */
export function sameKey(wording: string): string {
  return wording.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
}

/**
 * How a row's draft that posted did so: with a new page that supports it whole, with new pages that only partly support
 * it, with only the sources the row already cites, or without sources.
 */
export type RowEnding = "supported" | "partly" | "row_sources" | "without_sources";

/** The one line each draft logs. It names the job and counts, and holds no wording, note, address, or text. */
export interface DraftLine {
  severity: "INFO" | "WARNING";
  message: string;
  job: string;
  status: RunResult["status"];
  reason?: RunFailure;
  /** The draft's one ending, so a count by this word says how often each happens: how it posted, why it failed, or that it was ended meanwhile. */
  ending: RowEnding | RunFailure | "ended_meanwhile";
  /** Why no source backed the draft, and 1, when the job went on to write one without sources, whatever became of it. */
  noSource?: NoSource;
  withoutSources?: 1;
  /** How many wordings of the row it read. */
  wordingsRead: number;
  /** How many sources the top three wordings cite, each counted once. */
  sourcesCited: number;
  /** How many of them it was given to read: the first 10. */
  sourcesGiven: number;
  /** How many the fetcher read for this draft. */
  sourcesRead: number;
  /** How many it reused from a page read in the last 30 days. */
  sourcesReused: number;
  /** How many it was given and didn't read. */
  sourcesNotRead: number;
  /** How many texts were cut to 20,000 characters. */
  sourcesCut: number;
  /** The research's counts (M4f-8): never a query or an address. */
  searches: number;
  newPagesRead: number;
  citationsKept: number;
  /** How many of those support the wording only partly, left out when none does. */
  citationsPartly?: number;
  modelCalls: number;
  costUsd: number;
}

export type DraftLog = (line: DraftLine) => void;

/** Prints the line as one JSON line, as Cloud Logging reads the runner's lines. */
export const printDraftLine: DraftLog = (line) => console.log(JSON.stringify(line));

/** What one draft did, for its log line and its counts. */
interface Tally {
  wordings: number;
  cited: number;
  given: number;
  read: number;
  reused: number;
  cut: number;
  searches: number;
  newPagesRead: number;
  citationsKept: number;
  citationsPartly?: number;
  modelCalls: number;
  costUsd: number;
  /** How it posts, set just before its save. */
  ending?: RowEnding;
  /** Why no source backed it, once a draft without sources was asked for in its place. */
  noSource?: NoSource;
}

/** Thrown inside the save's transaction when the job ended meanwhile, so the wording is rolled back with it. */
class EndedMeanwhile extends Error {}

/** Thrown inside the save's transaction when the draft may no longer be posted, so the wording is rolled back. */
class StopBeforeSave extends Error {
  constructor(readonly reason: RunFailure) {
    super(reason);
  }
}

/**
 * Where the draft goes now, or why it may no longer go on: the steelman or the argument was deleted (argument_gone), the
 * asker's account was deleted or suspended or they may no longer add a wording there (no_longer_allowed), or AI or the
 * space's drafts are now off for the steelman, the space, or the asker (ai_turned_off). The same rules the save asks.
 */
async function whyStop(trx: Trx, at: Date, job: { board: string; argument: string; asker: string }): Promise<{ stop: RunFailure } | { argument: string }> {
  const board = await trx.selectFrom("board").select(["deleted_at", "closed_at", "closes_at"]).where("id", "=", job.board).executeTakeFirst();
  if (!board || board.deleted_at !== null) return { stop: "argument_gone" };
  const argument = await argumentNow(trx, job.board, job.argument);
  if (!argument || argument.deleted_at !== null) return { stop: "argument_gone" };
  if (!(await activeAccount(trx, job.asker))) return { stop: "no_longer_allowed" };
  const { role } = await entryTo(trx, job.board, job.asker);
  if (can(job.asker, role, "add", { closed: closedSince({ closedAt: board.closed_at, closesAt: board.closes_at }, at) !== null })) return { stop: "no_longer_allowed" };
  if (!(await aiOn(trx, job.board, job.asker, "drafts")).on) return { stop: "ai_turned_off" };
  return { argument: argument.id };
}

export async function activeAccount(trx: Trx, person: string): Promise<boolean> {
  return (await trx.selectFrom("account").select("id").where("id", "=", person).where("deleted_at", "is", null).where("suspended_at", "is", null).executeTakeFirst()) !== undefined;
}

/** The row's wordings that are neither hidden nor deleted, at their current revision, in the row's order. */
export async function rowWordings(trx: Trx, board: string, argument: string): Promise<{ id: string; rev: number; wording: string; context: string }[]> {
  const rows = await trx
    .selectFrom("version as v")
    .innerJoin("version_revision as r", (join) => join.onRef("r.version_id", "=", "v.id").onRef("r.rev", "=", "v.current_rev"))
    .select(["v.id", "v.current_rev as rev", "r.wording", "r.context"])
    .where("v.board_id", "=", board)
    .where("v.argument_id", "=", argument)
    .where("v.deleted_at", "is", null)
    .where("v.hidden_at", "is", null)
    .orderBy("v.created_seq")
    .orderBy("v.id")
    .execute();
  // The published order first, as the row shows it; a wording it doesn't name yet comes after, in the order added.
  const order = await trx.selectFrom("published_order").select("versions").where("board_id", "=", board).executeTakeFirst();
  const listed = (order?.versions as Record<string, string[]> | undefined)?.[argument] ?? [];
  const place = new Map(listed.map((id, index) => [id, index]));
  const placeOf = (id: string) => place.get(id) ?? Number.POSITIVE_INFINITY;
  return rows
    .filter((row) => row.wording !== null)
    .map((row) => ({ id: row.id, rev: row.rev, wording: row.wording!, context: row.context ?? "" }))
    .sort((a, b) => (placeOf(a.id) === placeOf(b.id) ? 0 : placeOf(a.id) < placeOf(b.id) ? -1 : 1));
}

/** Runs one claimed draft job from its read to its save. */
async function runDraft(services: Services, gateway: Gateway, reader: Reader, ids: IdSource, job: string, tally: Tally): Promise<RunResult> {
  const { db, clock } = services;
  const fail = (reason: RunFailure) => failRun(services, job, reason, tally.costUsd);
  const endedMeanwhile = (): RunResult => ({ status: "ended_meanwhile", costUsd: tally.costUsd });
  /** Names the step, which is also the look for a stop: false when the job ended meanwhile. */
  const stillRunning = async (step: "read" | "search" | "open" | "write" | "check") => (await setStep(services, job, step)) === "set";
  /** Adds a call's cost, and answers over_cap once the job is past its cap. */
  const overCap = (costUsd: number) => {
    tally.costUsd = plus(tally.costUsd, costUsd);
    return tally.costUsd > capUsd;
  };

  const row = await db.selectFrom("ai_job").select(["board_id", "argument_id", "asked_by", "focus", "cost_cap_usd", "prompt_version", "claimed_at"]).where("id", "=", job).executeTakeFirstOrThrow();
  if (row.argument_id === null) return await fail("error");
  const { board_id: board, asked_by: asker } = row;
  const capUsd = Number(row.cost_cap_usd);
  const promptVersion = row.prompt_version ?? "none";
  // The check's deadline (check.ts): 30 s before the time cap, from the claim. A read starts only when it and the model
  // call still fit before it, so the write always has its time.
  const deadline = (row.claimed_at ?? clock.now()).getTime() + priceOf("wording_draft").timeCapMinutes * 60_000 - SAVE_ROOM_MS;
  const readFits = () => clock.now().getTime() + READ_STEP_MS + MODEL_STEP_MS <= deadline;

  // Read, once the draft has asked again whether it may still post. Until now it only sat in the queue.
  if (!(await stillRunning("read"))) return endedMeanwhile();
  const read = await db.transaction().execute(async (trx) => {
    const now = await whyStop(trx, clock.now(), { board, argument: row.argument_id!, asker });
    if ("stop" in now) return now;
    const question = await trx.selectFrom("board").select("question").where("id", "=", board).executeTakeFirstOrThrow();
    const option = await trx
      .selectFrom("argument as a")
      .innerJoin("option as o", (join) => join.onRef("o.id", "=", "a.option_id").onRef("o.board_id", "=", "a.board_id"))
      .select("o.name")
      .where("a.id", "=", now.argument)
      .where("a.board_id", "=", board)
      .executeTakeFirstOrThrow();
    const wordings = await rowWordings(trx, board, now.argument);
    // The top three wordings' sources, wording by wording, each source once.
    // `first` marks the first wording's sources, which the write step reads before the others' (fitSources).
    const cited: { id: string; locator: string; unavailable_at: Date | null; first: boolean }[] = [];
    const seen = new Set<string>();
    for (const [place, wording] of wordings.slice(0, DRAFT_SOURCE_WORDINGS).entries()) {
      const ofWording = await trx
        .selectFrom("revision_source as c")
        .innerJoin("source as s", (join) => join.onRef("s.id", "=", "c.source_id").onRef("s.board_id", "=", "c.board_id"))
        .select(["s.id", "s.locator", "s.unavailable_at"])
        .where("c.board_id", "=", board)
        .where("c.version_id", "=", wording.id)
        .where("c.rev", "=", wording.rev)
        // Byte order, as the evidence check takes them, whatever the database's collation.
        .orderBy(sql`s.id collate "C"`)
        .execute();
      for (const source of ofWording) {
        if (seen.has(source.id)) continue;
        seen.add(source.id);
        cited.push({ ...source, first: place === 0 });
      }
    }
    return { question: question.question, option: option.name, wordings, cited };
  });
  if ("stop" in read) return await fail(read.stop);
  // Every wording was hidden or deleted meanwhile: the row is gone for its readers.
  if (read.wordings.length === 0) return await fail("argument_gone");
  tally.wordings = read.wordings.length;
  tally.cited = read.cited.length;

  /** Asks again, in a short transaction of its own, whether the draft may still post: the reason it may not, or null. */
  const stopNow = async (): Promise<RunFailure | null> => {
    const now = await db.transaction().execute((trx) => whyStop(trx, clock.now(), { board, argument: row.argument_id!, asker }));
    return "stop" in now ? now.stop : null;
  };

  // Search (M4f-8): one call with rowSearchView's answer, and the row's own cited links, which only the fake model
  // reads. A search that finds nothing, fails, or is refused doesn't fail a draft that has the row's sources to go on with.
  if (!(await stillRunning("search"))) return endedMeanwhile();
  const view = rowSearchView({ question: read.question, option: read.option, firstWording: read.wordings[0]!.wording, note: row.focus });
  const rowLinks = read.cited.map((source) => webLink(source.locator.trim())).filter((one): one is string => one !== null);
  const beforeSearch = await stopNow();
  if (beforeSearch) return await fail(beforeSearch);
  const searched = await gateway.call({ job, kind: "wording_draft", step: "search", promptVersion, input: { view, sideLinks: rowLinks }, maxCostUsd: plus(capUsd, -tally.costUsd) });
  tally.modelCalls++;
  tally.searches++;
  if (overCap(searched.costUsd)) return await fail("over_cap");
  const searchOutput = searched.status === "answered" ? (searched.output as { citations?: unknown } | null) : null;
  const citedAddresses = Array.isArray(searchOutput?.citations) ? searchOutput.citations.filter((one): one is string => typeof one === "string") : [];
  const addresses = candidates(citedAddresses, ROW_MOST_PAGES, read.cited.map((source) => source.locator.trim()));

  // Open: the first 10 sources the top three wordings cite, each read, reused, or skipped, then the new pages through
  // M4g-3's opening, 3 at a time. Only what fits the write step's limit is read: the first wording's sources first.
  const pages: { id: string; text: string; first: boolean }[] = [];
  const given = read.cited.slice(0, MAX_DRAFT_SOURCES);
  tally.given = given.length;
  if (!(await stillRunning("open"))) return endedMeanwhile();
  const watched = watchedReader(reader);
  for (const source of given) {
    const link = webLink(source.locator.trim());
    if (source.unavailable_at !== null || link === null || !readFits()) continue;
    if (!(await stillRunning("open"))) return endedMeanwhile();
    const slot = await readSource(services, watched, board, source.id, link, tally);
    if (slot.page === null) continue;
    if (slot.page.text.length > MAX_DRAFT_SOURCE_CHARS) tally.cut++;
    pages.push({ id: source.id, text: slot.page.text.slice(0, MAX_DRAFT_SOURCE_CHARS), first: source.first });
  }
  let stopReason: RunFailure | null = null;
  const opened = await openCandidates(services, watched, addresses, readFits, async () => (stopReason = await stopNow()) === null);
  if (stopReason) return await fail(stopReason);
  tally.newPagesRead = opened.length;
  type Fitted = { row: { id: string; text: string } } | { found: OpenedPage };
  const asFitted = (one: Fitted) => ({ ...one, text: "row" in one ? one.row.text : one.found.text });
  const fitted = fitSources([pages.filter((page) => page.first), pages.filter((page) => !page.first)].map((group) => group.map((row) => asFitted({ row }))).concat([opened.map((found) => asFitted({ found }))]));
  const sources: WordingDraftInput["sources"] = [];
  const readIds: string[] = [];
  const newPages: OpenedPage[] = [];
  for (const one of fitted.kept) {
    if ("row" in one) {
      sources.push({ text: one.row.text });
      readIds.push(one.row.id);
    } else newPages.push(one.found);
  }

  const countsWith = (added: { citations: number; citationsKept: number; citationsPartly?: number }): DraftCounts => ({
    wordings: tally.wordings,
    sources: tally.cited,
    sourcesRead: readIds.length,
    sourcesLeftOut: fitted.leftOut,
    searches: tally.searches,
    newPagesRead: tally.newPagesRead,
    ...added,
  });
  const fits = (worstMs: number) => clock.now().getTime() + worstMs <= deadline;
  /** No source backs the draft, so the job goes on to write one without sources, and never shows it this draft or a page. */
  const withoutSources = (why: NoSource, citations: number) =>
    draftWithoutSources(services, gateway, ids, job, { why, otherwise: "no_citation", counts: { ...countsWith({ citations, citationsKept: 0 }) }, fits }, tally);

  // With nothing read, the draft could cite nothing, so it goes on without sources before the write is paid for (the
  // builder's decision of December 21). A search that broke is named as the fault it is, and gives every credit back. So
  // does Steelman's own reader when it is down: it answered for none of the row's sources or the new pages it was asked for.
  if (readIds.length === 0 && newPages.length === 0) {
    if (searched.status !== "answered") return await fail(searched.status);
    return watched.down() ? await fail("failed") : await withoutSources("nothing_found", 0);
  }

  // Write: one call, after a look for a stop, with the new pages numbered after the row's sources.
  if (!(await stillRunning("write"))) return endedMeanwhile();
  const input: WordingDraftInput = {
    question: read.question,
    option: read.option,
    wordings: read.wordings.map(({ wording, context }) => ({ wording, context })),
    sources,
    pages: newPages.map(({ text }) => ({ text })),
    focus: row.focus,
  };
  const beforeWrite = await stopNow();
  if (beforeWrite) return await fail(beforeWrite);
  const answer = await gateway.call({ job, kind: "wording_draft", step: "write", promptVersion, input, maxCostUsd: plus(capUsd, -tally.costUsd) });
  tally.modelCalls++;
  const answerCost = answer.costUsd;
  if (answer.status !== "answered") {
    tally.costUsd = plus(tally.costUsd, answerCost);
    return await fail(answer.status);
  }
  if (overCap(answerCost)) return await fail("over_cap");
  const output = typeof answer.output === "object" && answer.output !== null ? (answer.output as { wording?: unknown; citations?: unknown }) : {};
  const said = output.wording;
  if (typeof said !== "string") return await fail("failed");
  const wording = cleanDraft(said);
  if (unusableDraft(wording)) return await fail("draft_unusable");
  // A citation names a new page by its number after the row's sources. One of a page that wasn't sent, cited twice, or
  // with a title that breaks the rules is dropped.
  const cited: { page: OpenedPage; title: string }[] = [];
  for (const item of Array.isArray(output.citations) ? output.citations : []) {
    const { page, title } = (item ?? {}) as { page?: unknown; title?: unknown };
    const index = typeof page === "number" && Number.isInteger(page) ? page - sources.length - 1 : -1;
    if (index < 0 || index >= newPages.length || typeof title !== "string") continue;
    const cleanTitle = cleanDraft(plainCharacters(title)).slice(0, CITATION_TITLE_MAX);
    if (cleanTitle === "" || unusableText(cleanTitle, CITATION_TITLE_MAX) || cited.some((one) => one.page === newPages[index])) continue;
    cited.push({ page: newPages[index]!, title: cleanTitle });
  }

  // Check each new citation with the evidence check's request. One that supports the wording, whole or partly, is kept
  // with its own verdict, and the rest are dropped.
  let kept: Awaited<ReturnType<typeof checkCitations>> & { status: "checked" } = { status: "checked", kept: [], allChecked: true, costUsd: 0, model: "", calls: 0 };
  if (cited.length > 0) {
    if (!(await stillRunning("check"))) return endedMeanwhile();
    const checked = await checkCitations(
      gateway,
      { job, promptVersion: CHECK.promptVersion, maxCostUsd: plus(capUsd, -tally.costUsd) },
      { wording, question: read.question, side: read.option },
      cited,
      async () => fits(MODEL_STEP_MS) && (await stillRunning("check")) && (stopReason = await stopNow()) === null,
    );
    tally.modelCalls += checked.calls;
    tally.costUsd = plus(tally.costUsd, checked.costUsd);
    if (checked.status === "ended_meanwhile") {
      if (stopReason) return await fail(stopReason);
      return fits(MODEL_STEP_MS) ? endedMeanwhile() : await fail("failed");
    }
    if (checked.status === "failed") return await fail(checked.reason);
    kept = checked;
  }
  tally.citationsKept = kept.kept.length;
  Object.assign(tally, partlyCount(kept.kept));
  // With no source carried over from the row and none kept, the job goes on without sources, as a side's draft does.
  if (readIds.length === 0 && kept.kept.length === 0) return await withoutSources("no_citation", cited.length);
  tally.ending = supported(kept.kept) ? "supported" : kept.kept.length > 0 ? "partly" : "row_sources";

  // Save, as the asker's own write, and end the job in the same transaction.
  const { model, costUsd } = { model: answer.model, costUsd: tally.costUsd };
  const counts = countsWith({ citations: cited.length, citationsKept: tally.citationsKept, ...partlyCount(kept.kept) });
  const version = ids.itemId();
  const newSourceIds = kept.kept.map(() => ids.itemId());
  try {
    const written = await writeToBoard(db, clock, board, asker, {
      action: "add",
      load: async (trx) => {
        const argument = await argumentNow(trx, board, row.argument_id!);
        if (argument === null) return null;
        if (!(await activeAccount(trx, asker))) throw new StopBeforeSave("no_longer_allowed");
        if (!(await aiOn(trx, board, asker, "drafts")).on) throw new StopBeforeSave("ai_turned_off");
        return argument;
      },
      stale: async (trx, argument) => {
        if (argument.deleted_at !== null) throw new StopBeforeSave("argument_gone");
        const key = sameKey(wording);
        if ((await rowWordings(trx, board, argument.id)).some((other) => sameKey(other.wording) === key)) throw new StopBeforeSave("draft_same");
        return null;
      },
      change: async (trx, argument, seq) => {
        if ((await finishJobIn(trx, job, { costUsd, model }, clock.now())) !== "done") throw new EndedMeanwhile();
        await insertVersion(trx, clock, { boardId: board, argumentId: argument.id, person: asker, seq, id: version, wording, context: "", originJob: job });
        if (readIds.length > 0) {
          await trx
            .insertInto("revision_source")
            .values(readIds.map((source) => ({ version_id: version, rev: 1, source_id: source, board_id: board })))
            .execute();
        }
        await trx.updateTable("ai_job").set({ version_id: version, rev: 1, draft_counts: JSON.stringify(counts), focus: null }).where("id", "=", job).execute();
        await saveCheckedCitations(trx, { board, version, asker, job, seq, at: clock.now(), kept: kept.kept, sourceIds: newSourceIds, model: kept.model });
        return "done";
      },
    });
    if (written.status === "done") return { status: "done", costUsd, model };
    // The steelman is gone, or the argument isn't on it any more.
    if (written.status === "not_found") return await fail("argument_gone");
    // The policy refused the asker: the steelman closed, or their role no longer adds.
    if (written.status === "refused") return await fail("no_longer_allowed");
    return await fail("error");
  } catch (error) {
    if (error instanceof EndedMeanwhile) return endedMeanwhile();
    // The wording was rolled back with the transaction; the job fails and is refunded in its own.
    if (error instanceof StopBeforeSave) return await fail(error.reason);
    throw error;
  }
}

/** The reasons a draft ends that are no fault: the log calls them INFO, and every other failure a WARNING. */
const QUIET_REASONS: readonly RunFailure[] = ["no_citation", "draft_same", "argument_gone", "ai_turned_off", "no_longer_allowed"];

/**
 * The row's wording draft, for the runner (runJob's `kinds.wording_draft`), reading through this reader, naming the
 * wording it posts with an ID from `ids`, and logging to `log`.
 */
export function wordingDraftRunner({ reader, ids, log = printDraftLine }: { reader: Reader; ids: IdSource; log?: DraftLog }): KindRun {
  return async (services, gateway, job) => {
    const tally: Tally = { wordings: 0, cited: 0, given: 0, read: 0, reused: 0, cut: 0, searches: 0, newPagesRead: 0, citationsKept: 0, modelCalls: 0, costUsd: 0 };
    let result: RunResult;
    try {
      result = await runDraft(services, gateway, reader, ids, job, tally);
    } catch {
      // Anything thrown: a reader or gateway that broke its promise not to, or the database gone mid-run. If the
      // database can't record the failure either, the job stays running and the sweep fails and refunds it later.
      try {
        result = await failRun(services, job, "error", tally.costUsd);
      } catch {
        result = { status: "failed", reason: "error", costUsd: tally.costUsd };
      }
    }
    const reason = result.status === "failed" ? result.reason : undefined;
    log({
      severity: reason !== undefined && !QUIET_REASONS.includes(reason) ? "WARNING" : "INFO",
      message: "The runner finished a wording draft.",
      job,
      status: result.status,
      ...(reason === undefined ? {} : { reason }),
      ending: reason ?? (result.status !== "done" ? "ended_meanwhile" : tally.noSource ? "without_sources" : tally.ending!),
      ...(tally.noSource ? { noSource: tally.noSource, withoutSources: 1 as const } : {}),
      wordingsRead: tally.wordings,
      sourcesCited: tally.cited,
      sourcesGiven: tally.given,
      sourcesRead: tally.read,
      sourcesReused: tally.reused,
      sourcesNotRead: tally.given - tally.read - tally.reused,
      sourcesCut: tally.cut,
      searches: tally.searches,
      newPagesRead: tally.newPagesRead,
      citationsKept: tally.citationsKept,
      ...(tally.citationsPartly === undefined ? {} : { citationsPartly: tally.citationsPartly }),
      modelCalls: tally.modelCalls,
      costUsd: tally.costUsd,
    });
    return result;
  };
}
