// The evidence check's job (M4e-5, K-02, K-04; plans/ai-buildout.md §4, and
// the M4e backlog's choices). The runner hands a claimed check job to the
// function checkRunner makes, which runs its three steps:
//
//   read   The revision's cited sources, in the order the board lists them
//          (by the source's ID), at most 10. A source marked unavailable, or
//          with no web link, isn't fetched. A page read from the same link in
//          the last 30 days is reused; otherwise the reader asks the fetcher,
//          and what came back is saved as a snapshot.
//   judge  One model call for each source read, with the wording, its context
//          (the board's question and the name of the wording's side), the
//          saved text, and the address it came from, and a look for a stop before
//          each. A "supports" or "partly" whose quote isn't in the saved text
//          word for word (quote.ts) becomes quote_dropped, and "not enough to
//          judge" gives no verdict.
//   save   One transaction takes the board's change number, writes the result
//          and its sources, stamps the wording's row (check-results.ts), and
//          ends the job, so the result and the job's end commit together.
//
// How it ends. With a verdict on at least one source, the job is done and
// charged, and the wording's verdict comes from the sources' by the
// prototype's rule. With none, the result is still saved, so the board shows
// why, and the job fails with read_nothing and is refunded; when nothing was
// read, the model is never called. A refusal, a failure, or a total cost over
// the cap on any call fails the job, refunds it, and saves no result. A
// wording or steelman deleted meanwhile fails it with wording_gone, refunded
// and unsaved. A stop ends it with no result.
//
// Asking again. A check may sit in the queue, and then run for minutes, after
// its start asked whether it may. So it asks again (whyStop) after its claim,
// before the first read, and inside the save's transaction: AI or the space's
// checks turned off for the steelman, the space, or the asker, a hidden
// wording, or an asker who may no longer check fails the job, refunded, with
// no result, and before the first read with no model call either.
//
// The deadline. A check ends cleanly before its 10-minute time cap, with what
// it has (see READ_STEP_MS below for how the numbers add up).
//
// No transaction is open while the reader or the model is called: each read
// and write here is its own short statement or transaction.
//
// Each check logs one line with its job, its counts, and its cost. The line
// never holds a wording, an address, a quote, or a source's text (§8).

import { sql } from "kysely";
import { MAX_CHECK_SOURCES, can, closedSince, webLink } from "@steelman/shared";
import type { CheckOutcome, CheckVerdict } from "@steelman/shared";
import { entryTo } from "../access.ts";
import { aiOn } from "../ai-switches.ts";
import { MIN_QUOTE_WORDS } from "../ai/limits.ts";
import type { NotReadReason } from "../ai/limits.ts";
import { MAX_BASIS_CHARS, MAX_LIMITS_CHARS, MAX_QUOTE_CHARS, VERDICTS } from "../ai/model.ts";
import type { Verdict } from "../ai/model.ts";
import { checkQuote, quoteSpans } from "../ai/quote.ts";
import { saveCheckResult, saveSnapshotIfStanding } from "../check-results.ts";
import type { NewCheckSource } from "../check-results.ts";
import type { Db } from "../db/database.ts";
import type { Services } from "../write-path.ts";
import { CHECK } from "./check-model.ts";
import { didNotFit } from "./gateway.ts";
import type { Gateway } from "./gateway.ts";
import { failJobIn, finishJobIn, setStep } from "./jobs.ts";
import type { CheckInput } from "./openrouter.ts";
import { priceOf } from "./prices.ts";
import { READ_TIME_LIMIT_MS, TOKEN_TIME_LIMIT_MS } from "./reader.ts";
import type { Reader } from "./reader.ts";
import { failRun, plus } from "./run.ts";
import type { KindRun, RunFailure, RunResult } from "./run.ts";

/** The most sources one check reads, for its 1 credit whatever the number. The start (jobs.ts) asks the same rule. */
export { MAX_CHECK_SOURCES };

/** How long a page that was read may be reused by a later check of the same source and link. */
export const SNAPSHOT_REUSE_DAYS = 30;

const DAY = 24 * 60 * 60_000;

/*
 * The check's own deadline. The sweep (jobs.ts) fails and refunds a check still running 10 minutes after its claim,
 * the check's time cap on the price list, and by then its model calls may have been paid for. The check's worst case
 * is longer than that: each read may take the deployed reader's token request (10 s) and its post to the fetcher
 * (130 s), 140 s in all, and each model call may take OpenRouter's limit of 90 s (openrouter.ts, MODEL_TIME_LIMIT_MS),
 * so ten sources may take 10 × 140 s + 10 × 90 s = 2,300 s against the cap's 600 s. The check reads its sources one at
 * a time and judges them after, so in that worst case it reads 4 and judges none; with reads of a few seconds and model
 * calls of about 20 s, ten take about 4 minutes. So the check keeps its own
 * deadline, 30 s before the cap (570 s after the claim), and starts a read or a model call only when that step's
 * worst case still ends by the deadline. The last step then ends by 570 s, which leaves 30 s for the save, a few short
 * statements, before the sweep would call the job overdue. A source the check had no time to read or judge is "not
 * read" with the reason timeout, and the check ends with what it has, by the usual rules.
 */
/** The longest one read may take: the token request and the post to the fetcher. */
export const READ_STEP_MS = TOKEN_TIME_LIMIT_MS + READ_TIME_LIMIT_MS;
/** The longest one model call may take: OpenRouter's limit in openrouter.ts, which the check doesn't import. */
export const MODEL_STEP_MS = 90_000;
/** What the deadline leaves for the save before the time cap. */
export const SAVE_ROOM_MS = 30_000;

/** Anything in the model's free text that looks like a web address: a scheme and what follows, `www.` and what follows, or a bare name with a dot and a path. */
const ADDRESS = /\b[a-z][a-z0-9+.-]*:\/\/\S*|\bwww\.\S*|\b(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,63}\b(?::\d+)?(?:\/\S*)?/giu;

// plainCharacters lives in draft-model.ts, which holds no database code, so the drafts' evaluation can use it too.
import { plainCharacters } from "./draft-model.ts";
export { plainCharacters };

/** Whether the text holds anything that looks like a web address, by the same rule withoutAddresses takes them out (a wording draft refuses one, M4f-2). */
export function holdsAddress(text: string): boolean {
  return text.search(ADDRESS) !== -1;
}

/** What takes an address's place in the model's basis and limits. */
export const ADDRESS_REMOVED = "(link removed)";

/**
 * The model's free text with every web address taken out, so a page can't steer the panel that everyone reads into
 * naming another site. The text is put in plain characters first (plainCharacters), so a character hidden inside an
 * address doesn't save it. Each address becomes "(link removed)", the punctuation that ended a sentence after it stays,
 * and the spacing is tidied.
 */
export function withoutAddresses(text: string): string {
  return plainCharacters(text)
    .replace(ADDRESS, (address) => {
      const ending = /[.,;:!?)\]'"’”]+$/u.exec(address)?.[0] ?? "";
      return ADDRESS_REMOVED + ending;
    })
    .replace(/[ \t]{2,}/g, " ")
    .trim();
}

/** The model's basis as it may be saved, in a check and in a draft's citation: with no web address, and cut to its length. */
export const savedBasis = (basis: string): string => withoutAddresses(basis).slice(0, MAX_BASIS_CHARS);
/** The model's limits as they may be saved, by the same rule. */
export const savedLimits = (limits: string): string => withoutAddresses(limits).slice(0, MAX_LIMITS_CHARS);

/** The quote as it stands on the page, when the model's quote is there word for word: the page's own characters, never the model's. */
export function quoteOnPage(quote: string, text: string): string | null {
  if (checkQuote(quote, text) !== "found") return null;
  const span = quoteSpans(quote, text).find(([start, end]) => (text.slice(start, end).match(/\S+/gu)?.length ?? 0) >= MIN_QUOTE_WORDS);
  return span ? text.slice(span[0], span[1]) : null;
}

/**
 * Why a claimed check may no longer go on, or null when it may: its wording or steelman was deleted (wording_gone), its
 * wording was hidden (wording_hidden), the asker's account was deleted or suspended or they may no longer ask for a
 * check on this steelman (no_longer_allowed), or AI or the space's checks are now off for the steelman, the space, or
 * the asker (ai_turned_off). The same rules a start asks (jobs.ts startJob), asked again after the claim and before the
 * save.
 */
async function whyStop(db: Db, at: Date, job: { board: string; version: string; asker: string }): Promise<RunFailure | null> {
  const wording = await db
    .selectFrom("version as v")
    .innerJoin("board as b", "b.id", "v.board_id")
    .select(["v.deleted_at", "v.hidden_at", "b.deleted_at as board_deleted", "b.closed_at", "b.closes_at"])
    .where("v.id", "=", job.version)
    .where("v.board_id", "=", job.board)
    .executeTakeFirst();
  if (!wording || wording.deleted_at !== null || wording.board_deleted !== null) return "wording_gone";
  if (wording.hidden_at !== null) return "wording_hidden";
  const account = await db.selectFrom("account").select("id").where("id", "=", job.asker).where("deleted_at", "is", null).where("suspended_at", "is", null).executeTakeFirst();
  if (!account) return "no_longer_allowed";
  const { role } = await entryTo(db, job.board, job.asker);
  if (can(job.asker, role, "check", { closed: closedSince({ closedAt: wording.closed_at, closesAt: wording.closes_at }, at) !== null })) return "no_longer_allowed";
  if (!(await aiOn(db, job.board, job.asker, "checks")).on) return "ai_turned_off";
  return null;
}

/** The one line each check logs. It names the job and counts, and holds no wording, address, quote, or text. */
export interface CheckLine {
  severity: "INFO" | "WARNING";
  message: string;
  job: string;
  status: RunResult["status"];
  reason?: RunFailure;
  /** How many sources the check was given: the first 10 cited. */
  sourcesGiven: number;
  /** How many the fetcher read for this check. */
  sourcesRead: number;
  /** How many it reused from a page read in the last 30 days. */
  sourcesReused: number;
  /** How many weren't read: dead links, pages the fetcher couldn't read, and sources with no link or marked unavailable. */
  sourcesNotRead: number;
  /** How many sources ended with each outcome, when the check got that far. */
  outcomes: Partial<Record<CheckOutcome, number>>;
  modelCalls: number;
  costUsd: number;
}

export type CheckLog = (line: CheckLine) => void;

/** Prints the line as one JSON line, as Cloud Logging reads the runner's lines. */
export const printCheckLine: CheckLog = (line) => console.log(JSON.stringify(line));

/** A page the check has the text of: its saved text, the address it came from, and its snapshot. */
export interface Page {
  text: string;
  address: string;
  snapshot: string;
}

/** One source the check was given: a page to judge, or the outcome of a source that wasn't read. A wording draft reads its sources the same way (M4f-2). */
export type Slot = { source: string; page: Page } | { source: string; page: null; unread: NewCheckSource };

/**
 * The runner's own reasons a source wasn't read, besides the fetcher's (NOT_READ_REASONS): the fetcher didn't answer, the
 * page could cost more than the check has left, or the steelman was deleted meanwhile. Each is sorted in CHECK_ENDINGS.
 */
export const RUNNER_REASONS = ["fetcher_failed", "cost", "steelman_deleted"] as const;

/** A source that wasn't read, or wasn't judged, and why. Only a dead link offers "Can't open it?" on the board, so it keeps its own outcome. */
const notRead = (source: string, snapshot: string | null, reason: NotReadReason | (typeof RUNNER_REASONS)[number]): NewCheckSource => ({
  source,
  snapshot,
  outcome: reason === "dead_link" ? "dead_link" : "not_read",
  notReadReason: reason,
});

/** What one check did, for its log line. */
interface Tally {
  given: number;
  read: number;
  reused: number;
  notRead: number;
  modelCalls: number;
  costUsd: number;
  outcomes: Partial<Record<CheckOutcome, number>>;
}

/** Thrown inside the save's transaction when the job ended meanwhile, so the result is rolled back with it. */
class EndedMeanwhile extends Error {}

/** Thrown inside the save's transaction when the check may no longer be saved (whyStop), so the result is rolled back. */
class StopBeforeSave extends Error {
  constructor(readonly reason: RunFailure) {
    super(reason);
  }
}

/** The model's answer for one source, when it has the check's shape. */
function checkAnswer(output: unknown): { verdict: Verdict; quote: string; basis: string; limits: string } | null {
  if (typeof output !== "object" || output === null) return null;
  const { verdict, quote, basis, limits } = output as Record<string, unknown>;
  if (typeof verdict !== "string" || !(VERDICTS as readonly string[]).includes(verdict)) return null;
  if (typeof quote !== "string" || typeof basis !== "string" || typeof limits !== "string") return null;
  return { verdict: verdict as Verdict, quote, basis, limits };
}

/**
 * One source's outcome from the model's answer: the one place a result's sources are built. A quote is kept only when
 * it is in the saved text word for word, and then as the page has it. The basis and the limits are the model's own
 * words, which a page can steer, so every web address is taken out of them before they are saved for everyone to read.
 */
function judged(source: string, page: Page, answer: NonNullable<ReturnType<typeof checkAnswer>>): NewCheckSource {
  const onPage = quoteOnPage(answer.quote, page.text);
  const found = onPage !== null;
  const said = { basis: savedBasis(answer.basis), limits: savedLimits(answer.limits) };
  const quote = found ? onPage.slice(0, MAX_QUOTE_CHARS) : null;
  const base = { source, snapshot: page.snapshot };
  if (answer.verdict === "supports" || answer.verdict === "partly") return found ? { ...base, outcome: answer.verdict, quote, ...said } : { ...base, outcome: "quote_dropped" };
  if (answer.verdict === "doesn't support") return { ...base, outcome: "doesnt", quote, ...said };
  return { ...base, outcome: "not_enough", quote: null, ...said };
}

/** The wording's verdict by the prototype's rule: supports when every verdict does, doesn't when every one doesn't, and partly otherwise. */
export function wordingVerdict(sources: readonly NewCheckSource[]): CheckVerdict {
  const verdicts = sources.map((source) => source.outcome).filter((outcome) => outcome === "supports" || outcome === "partly" || outcome === "doesnt");
  if (verdicts.length === 0) return "unread";
  if (verdicts.every((verdict) => verdict === "supports")) return "supports";
  if (verdicts.every((verdict) => verdict === "doesnt")) return "doesnt";
  return "partly";
}

/**
 * Reads one source with a web link: a page read from the same link in the last 30 days, or the reader's answer, saved
 * as a snapshot while the steelman stands. A wording draft reads its sources through this too (M4f-2), counting what it read and reused.
 */
export async function readSource(services: Services, reader: Reader, board: string, source: string, link: string, tally: Pick<Tally, "read" | "reused">): Promise<Slot> {
  const { db, clock } = services;
  const now = clock.now();
  const kept = await db
    .selectFrom("source_snapshot")
    .select(["id", "text", "final_url"])
    .where("board_id", "=", board)
    .where("source_id", "=", source)
    .where("asked_url", "=", link)
    .where("read", "=", true)
    .where("text", "is not", null)
    .where("fetched_at", ">", new Date(now.getTime() - SNAPSHOT_REUSE_DAYS * DAY))
    .orderBy("fetched_at", "desc")
    .orderBy("id", "desc")
    .limit(1)
    .executeTakeFirst();
  if (kept && kept.text !== null) {
    tally.reused++;
    return { source, page: { text: kept.text, address: kept.final_url ?? link, snapshot: String(kept.id) } };
  }

  const reading = await reader.read(link);
  if (!reading.answered) return { source, page: null, unread: notRead(source, null, "fetcher_failed") };
  const answer = reading.answer;
  const snapshot = await saveSnapshotIfStanding(db, {
    board,
    source,
    askedUrl: link,
    finalUrl: answer.finalUrl || null,
    fetchedAt: now,
    status: answer.status,
    contentType: answer.contentType || null,
    sizeBytes: answer.bytes,
    read: answer.read,
    notReadReason: answer.read ? null : answer.reason,
    textHash: answer.read ? answer.sha256 : null,
    text: answer.read ? answer.text : null,
  });
  // The steelman was deleted meanwhile, which ended the job: nothing of the page is kept, and the run stops at its next look.
  if (snapshot === null) return { source, page: null, unread: notRead(source, null, "steelman_deleted") };
  if (answer.read) {
    tally.read++;
    return { source, page: { text: answer.text, address: answer.finalUrl || link, snapshot } };
  }
  return { source, page: null, unread: notRead(source, snapshot, answer.reason) };
}

/** Runs one claimed check job from its read to its save. */
async function runCheck(services: Services, gateway: Gateway, reader: Reader, job: string, tally: Tally): Promise<RunResult> {
  const { db, clock } = services;
  const fail = (reason: RunFailure) => failRun(services, job, reason, tally.costUsd);
  const endedMeanwhile = (): RunResult => ({ status: "ended_meanwhile", costUsd: tally.costUsd });
  /** Names the step, which is also the look for a stop: false when the job ended meanwhile. */
  const stillRunning = async (step: "read" | "judge" | "save") => (await setStep(services, job, step)) === "set";

  const row = await db.selectFrom("ai_job").select(["board_id", "version_id", "rev", "asked_by", "cost_cap_usd", "prompt_version", "claimed_at"]).where("id", "=", job).executeTakeFirstOrThrow();
  if (row.version_id === null || row.rev === null) return await fail("error");
  const { board_id: board, version_id: version, rev, asked_by: asker } = row;
  // The cap the job was started with, and the prompt version it records, which the OpenRouter gateway checks.
  const capUsd = Number(row.cost_cap_usd);
  const promptVersion = row.prompt_version ?? CHECK.promptVersion;
  // The check's deadline, from its claim (see SAVE_ROOM_MS above), and whether a step that may take `worstMs` still fits.
  const deadline = (row.claimed_at ?? clock.now()).getTime() + priceOf("check").timeCapMinutes * 60_000 - SAVE_ROOM_MS;
  const fits = (worstMs: number) => clock.now().getTime() + worstMs <= deadline;

  // Read, once the check has asked again whether it may still run: AI and checks on, the wording standing and shown,
  // and the asker still allowed. Until now it only sat in the queue.
  if (!(await stillRunning("read"))) return endedMeanwhile();
  const stop = await whyStop(db, clock.now(), { board, version, asker });
  if (stop) return await fail(stop);
  const wording = await db
    .selectFrom("version_revision as r")
    .innerJoin("version as v", (join) => join.onRef("v.id", "=", "r.version_id").onRef("v.board_id", "=", "r.board_id"))
    .innerJoin("board as b", "b.id", "r.board_id")
    .innerJoin("argument as a", (join) => join.onRef("a.id", "=", "v.argument_id").onRef("a.board_id", "=", "v.board_id"))
    .innerJoin("option as o", (join) => join.onRef("o.id", "=", "a.option_id").onRef("o.board_id", "=", "a.board_id"))
    // The question and the side are people's text, as the wording is, and go to the model only as material to judge.
    .select(["r.wording", "b.question", "o.name as side"])
    .where("r.board_id", "=", board)
    .where("r.version_id", "=", version)
    .where("r.rev", "=", rev)
    .where("v.deleted_at", "is", null)
    .where("b.deleted_at", "is", null)
    .executeTakeFirst();
  if (!wording || wording.wording === null) return await fail("wording_gone");
  const cited = await db
    .selectFrom("revision_source as c")
    .innerJoin("source as s", (join) => join.onRef("s.id", "=", "c.source_id").onRef("s.board_id", "=", "c.board_id"))
    .select(["s.id", "s.locator", "s.unavailable_at"])
    .where("c.board_id", "=", board)
    .where("c.version_id", "=", version)
    .where("c.rev", "=", rev)
    // Byte order, the same order as the start's hasReadableSource (shared/src/check.ts), whatever the database's collation.
    .orderBy(sql`s.id collate "C"`)
    .limit(MAX_CHECK_SOURCES)
    .execute();
  tally.given = cited.length;
  const slots: Slot[] = [];
  for (const source of cited) {
    const link = webLink(source.locator.trim());
    if (source.unavailable_at !== null) slots.push({ source: source.id, page: null, unread: { source: source.id, snapshot: null, outcome: "unavailable" } });
    else if (link === null) slots.push({ source: source.id, page: null, unread: notRead(source.id, null, "no_link") });
    else if (!fits(READ_STEP_MS)) slots.push({ source: source.id, page: null, unread: notRead(source.id, null, "timeout") });
    else {
      if (!(await stillRunning("read"))) return endedMeanwhile();
      slots.push(await readSource(services, reader, board, source.id, link, tally));
    }
  }
  tally.notRead = slots.filter((slot) => slot.page === null).length;

  // Judge: one call for each page, and none when nothing was read.
  const sources: NewCheckSource[] = [];
  let model = "";
  for (const slot of slots) {
    if (slot.page === null) {
      sources.push(slot.unread);
      continue;
    }
    if (!fits(MODEL_STEP_MS)) {
      // Read, but no time is left to judge it: it gives no verdict, and keeps the page it read.
      sources.push(notRead(slot.source, slot.page.snapshot, "timeout"));
      continue;
    }
    if (!(await stillRunning("judge"))) return endedMeanwhile();
    const input: CheckInput = { wording: wording.wording, question: wording.question, side: wording.side, sourceText: slot.page.text, address: slot.page.address };
    const answer = await gateway.call({ job, kind: "check", step: "judge", promptVersion, input, maxCostUsd: plus(capUsd, -tally.costUsd) });
    if (didNotFit(answer)) {
      // Nothing was sent: this page could cost more than the job has left. It gives no verdict, the verdicts so far
      // stand, and the next page may be short enough.
      sources.push(notRead(slot.source, slot.page.snapshot, "cost"));
      continue;
    }
    tally.modelCalls++;
    tally.costUsd = plus(tally.costUsd, answer.costUsd);
    if (answer.status !== "answered") return await fail(answer.status);
    if (tally.costUsd > capUsd) return await fail("over_cap");
    const said = checkAnswer(answer.output);
    if (!said) return await fail("failed");
    model = answer.model;
    sources.push(judged(slot.source, slot.page, said));
  }
  for (const source of sources) tally.outcomes[source.outcome] = (tally.outcomes[source.outcome] ?? 0) + 1;

  // Save, and end the job in the same transaction.
  if (!(await stillRunning("save"))) return endedMeanwhile();
  const verdict = wordingVerdict(sources);
  const costUsd = tally.costUsd;
  const at = clock.now();
  try {
    return await db.transaction().execute(async (trx): Promise<RunResult> => {
      const saved = await saveCheckResult(trx, { job, board, version, rev, verdict, model, promptFingerprint: promptVersion, at, sources });
      if (!saved.saved) {
        const ended = await failJobIn(trx, job, "wording_gone", at, costUsd);
        return ended === "failed" ? { status: "failed", reason: "wording_gone", costUsd } : endedMeanwhile();
      }
      // Asked again before the save commits. Taking the change number holds the board row, so a hiding or the
      // steelman's switch, which take it too, can't slip in between; the space's and the asker's switches take no
      // board lock, and one that commits after this read leaves a result that the board's answers hide from then on.
      const stop = await whyStop(trx, at, { board, version, asker });
      if (stop) throw new StopBeforeSave(stop);
      if (verdict === "unread") {
        if ((await failJobIn(trx, job, "read_nothing", at, costUsd)) !== "failed") throw new EndedMeanwhile();
        return { status: "failed", reason: "read_nothing", costUsd };
      }
      if ((await finishJobIn(trx, job, { costUsd, model }, at)) !== "done") throw new EndedMeanwhile();
      return { status: "done", costUsd, model };
    });
  } catch (error) {
    if (error instanceof EndedMeanwhile) return endedMeanwhile();
    // The result was rolled back with the transaction; the job fails and is refunded in its own.
    if (error instanceof StopBeforeSave) return await fail(error.reason);
    throw error;
  }
}

/** The reasons a check ends that are no fault: the log calls them INFO, and every other failure a WARNING. */
const QUIET_REASONS: readonly RunFailure[] = ["read_nothing", "wording_gone", "ai_turned_off", "wording_hidden", "no_longer_allowed"];

/** The evidence check, for the runner (runJob's `kinds.check`), reading through this reader and logging to `log`. */
export function checkRunner({ reader, log = printCheckLine }: { reader: Reader; log?: CheckLog }): KindRun {
  return async (services, gateway, job) => {
    const tally: Tally = { given: 0, read: 0, reused: 0, notRead: 0, modelCalls: 0, costUsd: 0, outcomes: {} };
    let result: RunResult;
    try {
      result = await runCheck(services, gateway, reader, job, tally);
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
      message: "The runner finished an evidence check.",
      job,
      status: result.status,
      ...(reason === undefined ? {} : { reason }),
      sourcesGiven: tally.given,
      sourcesRead: tally.read,
      sourcesReused: tally.reused,
      sourcesNotRead: tally.notRead,
      outcomes: tally.outcomes,
      modelCalls: tally.modelCalls,
      costUsd: tally.costUsd,
    });
    return result;
  };
}
