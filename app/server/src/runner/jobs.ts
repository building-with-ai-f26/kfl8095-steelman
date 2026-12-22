// A job's whole life in the database (K-04, K-02, M4c-2; plans/ai-buildout.md
// §4, "How it runs on what we have" and "Credits, step by step"). Every move
// of an AI job is a plain function here, on the `ai_job` table (migration
// 0024):
//
//   start   checks, in one transaction, that the person may, that AI is on,
//           for a check that the wording may be checked (M4e-6), for a
//           wording draft that the row may be drafted and that the person
//           has no draft of it running and has started fewer than 5 drafts
//           in the last hour (M4f-1), for an argument draft the same for
//           its side (M4g-1), that their credits cover the price, that a new buyer stays under the first
//           week's limit, that they have started fewer than 20 jobs in the
//           last hour, that fewer than 3 of their jobs are queued or
//           running, and that today's dollars stay under the daily
//           ceiling; then writes the spend and the queued job.
//   claim   moves a queued job to running, which only one caller can do.
//   step    names the step a running job is on.
//   finish  records what a running job cost and which model ran it. A
//           draft with Search on that found no source and was written
//           without one finishes for less (finishForLessIn), with the rest
//           of its credits given back.
//   fail, stop, and cancel (a switch, or the steelman's deletion) end a job that is still queued or running and give
//           its credit back through refundSpend, which refunds a spend once.
//   sweep   fails and refunds a job that ran past its kind's time cap or
//           waited in the queue too long. Nothing runs it on a timer: it runs
//           when a person's list is read, before they start a job, and in the
//           daily job, as a board's closing is found on the next read.
//
// A refusal is an answer, not a thrown error. Time always comes from the
// app's clock.
//
// The limits are counted from this table. A stopped, failed, or cancelled
// job still counts toward the person's hourly limit, and frees its place
// among the 3 jobs a person may have at once. The daily ceiling adds
// the dollars of the jobs started today (UTC) that have ended to the caps of
// the jobs still queued or running, which may have started on another day.
// A job that was claimed and ended with no cost recorded (stopped, swept, or
// stopped by Delete account while it ran) counts its cap, since the model may
// have spent up to it, until its run ends and records what it really spent
// (recordLateCost). A job that ended before it was claimed counts nothing,
// because no model was called.
//
// The two alert lines (ai_job_failed_by_sweep and ai_daily_ceiling_reached)
// go to an AlertLog that the caller may pass. By default it prints one JSON
// line to standard output, as daily-cli.ts and database.ts print theirs, and
// Cloud Logging reads that line's `event` for the alerts (M4c-6). Each is
// written after its transaction commits, so a line never names a change that
// was rolled back.
//
// THE LOCK ORDER. Every transaction that touches jobs takes its locks in this
// order, and skips the ones it doesn't need, so no two of them can wait on
// each other in a circle:
//
//   1. the person's account row: a start holds it FOR SHARE; Delete account
//      holds it FOR NO KEY UPDATE and a person's own AI switch updates it,
//      so each waits for the other. Postgres takes a key share of this row
//      late, after every lock below: a refund does, and so does a change row,
//      which names who made the change. Neither hold makes a key share wait,
//      so it can't close a circle (I-08).
//   2. the board's space row: a start holds it FOR SHARE; the space's AI
//      switch and Delete account hold it FOR NO KEY UPDATE. Deleting a
//      steelman takes a key share of it after its jobs, and doesn't wait.
//   3. the board row: a start holds it FOR SHARE; every board write, the
//      steelman's AI switch among them, updates it when it takes its change
//      number.
//   3a. the wording's row (version), FOR NO KEY UPDATE, which only a check's
//      start takes, so two starts of one wording take turns and the second
//      finds the first one's job (M4e-6). Every write to a wording (an edit,
//      a deletion, a hiding) takes the board's change number first, so it
//      waits for a start that holds the board, or the start waits for it.
//   4. job rows, FOR UPDATE, in ID order when there are several. A check's
//      save (check.ts) takes the board's change number first, which locks the
//      board row, and then its job row, so it keeps this order too. So does a
//      draft's save (wording-draft.ts), and Delete account takes the change
//      number of every board where the person has a queued or running job
//      before it stops their jobs (account.ts, M4f-2).
//   5. the person's credit account row (credits.ts). A draft's start counts
//      its own refusals (a draft of the same row, or side, running, and the
//      drafts' hourly limit) while it holds this row, so two starts by one person
//      take turns and the second finds the first one's job (M4f-1). A
//      transaction that may
//      refund several people's jobs (a steelman's or a space's AI switch)
//      locks all of their credit accounts first, in account-ID order, before
//      any refund. Delete account and a person's own switch lock one person's
//      only, and the sweep takes one short transaction per job.
//   6. the daily ceiling's advisory lock, which only a start takes, last.
//
// Steps 1 to 3 make a start and a switch take turns: a switch that turns AI
// off waits for a start that has already read it on, and then cancels the job
// that start queued; a start that comes after the switch reads it off. Step 6
// is needed because two people's starts lock two different credit accounts,
// so only one more lock that every start shares keeps two of them from both
// passing the ceiling.

import { sql } from "kysely";
import type { Kysely } from "kysely";
import { can, checkMayBeAsked, closedSince, hasReadableSource } from "@steelman/shared";
import type { Action, AiFeature, AiOffBy, IdSource, Refusal, SharedEnding } from "@steelman/shared";
import { entryTo, spaceShownTo } from "../access.ts";
import { aiOn } from "../ai-switches.ts";
import { newestCheckOf, sharedEndingsOf } from "../check-results.ts";
import { chargeLess, lockCredits, refundSpend, spendCredits } from "../credits.ts";
import type { Database } from "../db/database.ts";
import { creditLots } from "../payments/lots.ts";
import { argumentNow } from "../votes.ts";
import type { Services, Trx } from "../write-path.ts";
import type { CallCounts } from "./counts.ts";
import { currentPrice } from "../payments/current-price.ts";
import { isJobKind, priceOf } from "./prices.ts";
import type { JobKind } from "./prices.ts";

/** How many jobs one person may start in an hour, whatever became of them. */
export const HOURLY_JOBS = 20;
/**
 * How many jobs one person may have queued or running at once, of every kind and on every steelman (the builder's
 * decision of December 21). A running job counts at its cap toward the day's ceiling, so without this one person could
 * hold much of the day's room for everyone at once. A job that ends for any reason frees its place.
 */
export const JOBS_AT_ONCE = 3;
/** The most the whole service may spend on models in one day (UTC), in dollars. */
export const DAILY_CEILING_USD = 5;
/** How long a job may wait in the queue before the sweep calls it dead. */
export const QUEUED_TOO_LONG_MINUTES = 30;
/** The advisory lock every start takes before it counts the daily ceiling. Any fixed number no other code uses. */
export const DAILY_CEILING_LOCK = 4_242_001;
/**
 * The new buyer's limit (K-04, M4e-6; ai-buildout.md §6, "Payment fraud"): in the NEW_BUYER_DAYS days after a person's
 * first paid purchase, they may spend at most NEW_BUYER_DAILY_CREDITS bought credits a day (UTC), counted from the
 * ledger. Granted credits and spends given back don't count. The builder set the daily number to 235 on Dec 12 (it was
 * the backlog's 30).
 */
export const NEW_BUYER_DAYS = 7;
export const NEW_BUYER_DAILY_CREDITS = 235;
/**
 * The most one person's unpaid jobs may cost in a day (UTC), in dollars, before their next start is refused: the jobs
 * that failed, were stopped, or were cancelled, whose credits came back though the model was paid for, and the unpaid
 * part of a draft that cost less than its price because it was written without sources. Without it, one
 * person could stop jobs over and over and use up the day's ceiling for everyone, at no cost to them (the builder's
 * decision of December 16). Only recorded costs count. A job stopped while its model call is out records its cost when
 * its run ends (recordLateCost), so for those few seconds the hourly limits are what bound it, and a person who stops
 * one job can start the next at once.
 */
export const DAILY_UNPAID_USD = 0.5;
/** The note on the refund of a draft that was written without sources, which then cost less (finishForLessIn). */
export const WITHOUT_SOURCES = "without_sources";
/** Why a job ended when its steelman was deleted (I-08). */
const STEELMAN_DELETED = "steelman_deleted";
/** How many drafts one person may start in an hour, whatever became of them, counted inside HOURLY_JOBS (M4f-1). */
export const DRAFTS_PER_HOUR = 5;

/** The rule book's action each kind asks for: whoever may vote may start the test job, whoever may check a check, and whoever may add a wording a draft. */
export const ACTION_OF: Record<JobKind, Action> = { test: "vote", check: "check", wording_draft: "add", argument_draft: "add", wording_sketch: "add", argument_sketch: "add" };
/** The space's AI feature each kind needs on, besides AI itself. The test job needs none. */
export const FEATURE_OF: Record<JobKind, AiFeature | undefined> = {
  test: undefined,
  check: "checks",
  wording_draft: "drafts",
  argument_draft: "drafts",
  wording_sketch: "drafts",
  argument_sketch: "drafts",
};
/** The kinds that are drafts, which the drafts' hourly limit counts. */
export const DRAFT_KINDS = (Object.keys(FEATURE_OF) as JobKind[]).filter((kind) => FEATURE_OF[kind] === "drafts");

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** A job's state. The database doesn't list these words (Q24). */
export type JobState = "queued" | "running" | "done" | "failed" | "stopped" | "cancelled";
const ACTIVE: JobState[] = ["queued", "running"];

/** The wording's revision a job is about. */
export interface Revision {
  version: string;
  rev: number;
}

/** A job as a later route can send it: plain values, with times as ISO strings. */
export interface JobView {
  job: string;
  kind: string;
  board: string;
  revision: Revision | null;
  /** The argument a row's wording draft is for. Left out for a job that isn't for one. */
  argument?: string;
  /** The option a side's draft is for (M4g). Left out for a job that isn't for one. */
  option?: string;
  state: JobState;
  step: string | null;
  endedReason: string | null;
  /** The one cause that every source of a check with no verdict shares. Left out for any other job. */
  why?: SharedEnding;
  price: number;
  /** What the job cost in the end, in credits, when that is less than its price: it found no source and was written without one. */
  paid?: number;
  /** Set once a draft with Search on goes on to write one without sources (K-03, K-04). */
  withoutSources?: true;
  createdAt: string;
  endedAt: string | null;
}

/** A person's running jobs (queued or running), and their last 10 ended ones, each newest first. */
export interface JobList {
  running: JobView[];
  ended: JobView[];
}

/** What a start needs: the database and the clock that every move needs, and the app's ID source, which makes the job's ID. */
export type JobServices = Services & { ids: IdSource };

export type StartRefusal =
  | { reason: "ai_off"; offBy: AiOffBy }
  | { reason: "not_allowed"; because: Refusal | "account" }
  | { reason: "not_found" }
  | { reason: "short"; price: number; balance: number }
  | { reason: "hourly_limit"; limit: number }
  /** The person already has JOBS_AT_ONCE jobs queued or running. */
  | { reason: "running_limit"; limit: number }
  | { reason: "daily_ceiling" }
  /** The person's stopped and failed jobs, and the unpaid part of their drafts that cost less, have cost DAILY_UNPAID_USD today. */
  | { reason: "unpaid_limit" }
  | { reason: "new_buyer_limit"; limit: number }
  /** A check's own refusals (M4e-6): the wording's state, its sources, and its other checks. */
  | { reason: CheckRefusal }
  /** A draft's own refusals (M4f-1): the row's state, and the person's other drafts. */
  | { reason: DraftRefusal }
  | { reason: "draft_hourly_limit"; limit: number }
  /** The kind is switched off because it loses money, until the builder turns it back on (M4j-8). */
  | { reason: "kind_paused" }
  /** The price the start's button showed isn't the price now (M4j-5); `price` is the price now. */
  | { reason: "price_changed"; price: number };

/** Why a check of a wording can't start, besides what any job is refused for. */
export type CheckRefusal = "version_deleted" | "version_hidden" | "revision_changed" | "no_readable_source" | "already_checking" | "already_checked" | "nothing_changed" | "too_soon";

/** Why a draft of a row can't start, besides what any job is refused for. */
export type DraftRefusal = "argument_deleted" | "no_wording" | "already_drafting" | "option_deleted";

export type StartResult = { status: "started"; job: JobView; balance: number } | ({ status: "refused" } & StartRefusal);
export type ClaimResult = "claimed" | "not_queued";
export type EndResult<Ended extends string> = { status: Ended } | { status: "already_ended" } | { status: "not_found" };

/** The two lines the alerts match. */
export type AlertLine =
  | { event: "ai_job_failed_by_sweep"; job: string; kind: string; was: "queued" | "running" }
  | { event: "ai_daily_ceiling_reached"; kind: string }
  /** The weekly reprice switched a kind off because it loses money (M4j-8). */
  | { event: "ai_kind_paused"; kind: string };
export type AlertLog = (line: AlertLine) => void;

const ALERT_MESSAGES: Record<AlertLine["event"], string> = {
  ai_job_failed_by_sweep: "The sweep failed an AI job and gave its credits back.",
  ai_daily_ceiling_reached: "An AI job was refused because the daily ceiling is reached.",
  ai_kind_paused: "The weekly reprice turned an AI action off because it loses money.",
};

/** Prints one alert as one JSON line, which names a job and its kind and no person. */
export const printAlert: AlertLog = (line) => console.log(JSON.stringify({ severity: "WARNING", message: ALERT_MESSAGES[line.event], ...line }));

type JobRow = {
  id: string;
  kind: string;
  board_id: string;
  version_id: string | null;
  rev: number | null;
  argument_id: string | null;
  option_id: string | null;
  state: string;
  step: string | null;
  ended_reason: string | null;
  price: number;
  draft_counts: Record<string, number> | null;
  created_at: Date;
  ended_at: Date | null;
};
const VIEW_COLUMNS = ["id", "kind", "board_id", "version_id", "rev", "argument_id", "option_id", "state", "step", "ended_reason", "price", "draft_counts", "created_at", "ended_at"] as const;

function viewOf(row: JobRow): JobView {
  return {
    job: row.id,
    kind: row.kind,
    board: row.board_id,
    revision: row.version_id === null || row.rev === null ? null : { version: row.version_id, rev: row.rev },
    ...(row.argument_id === null ? {} : { argument: row.argument_id }),
    ...(row.option_id === null ? {} : { option: row.option_id }),
    state: row.state as JobState,
    step: row.step,
    endedReason: row.ended_reason,
    price: row.price,
    ...(row.draft_counts?.withoutSources ? { withoutSources: true as const } : {}),
    createdAt: row.created_at.toISOString(),
    endedAt: row.ended_at?.toISOString() ?? null,
  };
}

/** Midnight (UTC) at the start of the day that holds `now`, when the daily ceiling and the new buyer's day start. */
function startOfDay(now: Date): Date {
  const day = new Date(now);
  day.setUTCHours(0, 0, 0, 0);
  return day;
}

/**
 * Whether a check of this revision may start (M4e-6), inside the start's transaction, which holds the board: first the
 * wording's row is held (step 3a of the lock order), then it must be there, not deleted, not hidden, and at this
 * revision; one of the first 10 sources it cites must be one AI can read (hasReadableSource); no check of it may be
 * queued or running, whoever asked; and its newest check may be asked for again (checkMayBeAsked), whoever asked for
 * that one. Answers null when it may.
 */
async function checkRefusal(trx: Trx, board: string, revision: Revision, now: Date): Promise<StartRefusal | null> {
  const version = await trx.selectFrom("version").select(["current_rev", "deleted_at", "hidden_at"]).where("id", "=", revision.version).where("board_id", "=", board).forNoKeyUpdate().executeTakeFirst();
  if (!version) return { reason: "not_found" };
  if (version.deleted_at) return { reason: "version_deleted" };
  if (version.hidden_at) return { reason: "version_hidden" };
  if (version.current_rev !== revision.rev) return { reason: "revision_changed" };
  const cited = await trx
    .selectFrom("revision_source as c")
    .innerJoin("source as s", (join) => join.onRef("s.id", "=", "c.source_id").onRef("s.board_id", "=", "c.board_id"))
    .select(["s.id", "s.locator", "s.unavailable_at"])
    .where("c.board_id", "=", board)
    .where("c.version_id", "=", revision.version)
    .where("c.rev", "=", revision.rev)
    .execute();
  if (!hasReadableSource(cited.map((source) => ({ id: source.id, locator: source.locator, unavailable: source.unavailable_at !== null })))) return { reason: "no_readable_source" };
  const checking = await trx.selectFrom("ai_job").select("id").where("kind", "=", "check").where("board_id", "=", board).where("version_id", "=", revision.version).where("state", "in", ACTIVE).executeTakeFirst();
  if (checking) return { reason: "already_checking" };
  const newest = await newestCheckOf(trx, board, revision.version);
  if (newest && !checkMayBeAsked(newest, now)) return { reason: newest.verdict !== "unread" ? "already_checked" : newest.askAgain === null ? "nothing_changed" : "too_soon" };
  return null;
}

/**
 * Whether a draft of this row may start (M4f-1), inside the start's transaction, before the credits are held: the
 * argument, followed through any combination to the one it went into, must be on the board and not deleted, and the row
 * must have a wording that isn't hidden or deleted, since a draft reads only those. Answers the argument the draft is
 * for, or the refusal. Takes no locks.
 */
async function rowForDraft(trx: Trx, board: string, argument: string): Promise<{ argument: string } | StartRefusal> {
  const now = await argumentNow(trx, board, argument);
  if (!now) return { reason: "not_found" };
  if (now.deleted_at) return { reason: "argument_deleted" };
  const readable = await trx.selectFrom("version").select("id").where("board_id", "=", board).where("argument_id", "=", now.id).where("deleted_at", "is", null).where("hidden_at", "is", null).executeTakeFirst();
  if (!readable) return { reason: "no_wording" };
  return { argument: now.id };
}

/**
 * Whether a draft at the bottom of this side may start (M4g-1), inside the start's transaction, before the credits are
 * held: the option must be on the board and not deleted. Answers the option, or the refusal. Takes no locks.
 */
async function sideForDraft(trx: Trx, board: string, option: string): Promise<{ option: string } | StartRefusal> {
  const found = await trx.selectFrom("option").select(["id", "deleted_at"]).where("board_id", "=", board).where("id", "=", option).executeTakeFirst();
  if (!found) return { reason: "not_found" };
  if (found.deleted_at) return { reason: "option_deleted" };
  return { option: found.id };
}

/**
 * A draft's refusals that count the person's own jobs (M4f-1), while the start holds their credit account (step 5): a
 * draft of the same row (or, for an argument draft, the same side, M4g-1) queued or running, and the drafts' hourly
 * limit, which a stopped or failed draft of either kind still counts toward. Answers null when the draft may start.
 * A running draft's row is followed through any combination, as the start follows its own (argumentNow): a draft of
 * argument A, once A is combined into B, is a draft of B's row.
 */
async function draftLimits(trx: Trx, board: string, person: string, target: { argument: string } | { option: string }, now: Date): Promise<StartRefusal | null> {
  const mine = trx.selectFrom("ai_job").where("asked_by", "=", person).where("board_id", "=", board).where("kind", "in", DRAFT_KINDS).where("state", "in", ACTIVE);
  if ("argument" in target) {
    const rows = await mine.select("argument_id").where("argument_id", "is not", null).execute();
    for (const { argument_id: argument } of rows) {
      if ((await argumentNow(trx, board, argument!))?.id === target.argument) return { reason: "already_drafting" };
    }
  } else if (await mine.select("id").where("option_id", "=", target.option).executeTakeFirst()) {
    return { reason: "already_drafting" };
  }
  const lastHour = await trx
    .selectFrom("ai_job")
    .select((eb) => eb.fn.countAll<string>().as("n"))
    .where("asked_by", "=", person)
    .where("kind", "in", DRAFT_KINDS)
    .where("created_at", ">", new Date(now.getTime() - HOUR))
    .executeTakeFirstOrThrow();
  if (Number(lastHour.n) >= DRAFTS_PER_HOUR) return { reason: "draft_hourly_limit", limit: DRAFTS_PER_HOUR };
  return null;
}

/**
 * Whether this start would take the person past the new buyer's limit: in the 7 days after their first paid purchase,
 * the bought credits their spends took today (UTC), plus the bought credits this spend would take, may not pass 30.
 * Which credits a spend took comes from the ledger through creditLots, which spends granted credits first, so granted
 * credits, and spends given back, never count. The caller holds the person's credit account row.
 */
async function pastNewBuyerLimit(trx: Trx, person: string, price: number, now: Date): Promise<boolean> {
  const first = await trx.selectFrom("credit_purchase").select((eb) => eb.fn.min("paid_at").as("paid")).where("buyer", "=", person).where("paid_at", "is not", null).executeTakeFirst();
  const paid = first?.paid ? new Date(first.paid) : null;
  if (paid === null || now.getTime() - paid.getTime() >= NEW_BUYER_DAYS * DAY) return false;
  const rows = await trx.selectFrom("credit_ledger").select(["id", "amount", "reason", "refund_of", "purchase_id", "at"]).where("account_id", "=", person).orderBy("id", "asc").execute();
  const lots = creditLots(rows.map((row) => ({ id: String(row.id), amount: row.amount, reason: row.reason, refundOf: row.refund_of === null ? null : String(row.refund_of), purchase: row.purchase_id })));
  const today = startOfDay(now);
  const spentToday = new Set(rows.filter((row) => row.reason === "spend" && row.at >= today).map((row) => String(row.id)));
  const boughtToday = lots.spends.filter((spend) => spentToday.has(spend.spend)).reduce((sum, spend) => sum + spend.purchases.reduce((taken, from) => taken + from.credits, 0), 0);
  const boughtNow = price - Math.min(lots.granted, price);
  return boughtNow > 0 && boughtToday + boughtNow > NEW_BUYER_DAILY_CREDITS;
}

/**
 * Starts a job: runs the sweep for the person first, then checks and spends in one transaction (see the lock order
 * above). The checks come in this order: the board is there, the person is there, the person may take the kind's
 * action on the steelman (ACTION_OF: `vote` for the test job, `check` for a check, `add` for a draft) and it isn't
 * closed, AI is on (with the kind's feature, FEATURE_OF), the revision is on the board (for a check, checkRefusal's
 * checks), for a wording draft the row (rowForDraft), for an argument draft the side (sideForDraft), the credits are held, for a draft its running draft and the
 * drafts' hourly limit (draftLimits), then the credits cover the price, the new buyer's limit, the hourly limit, the
 * unpaid jobs' limit, the jobs at once, and the daily ceiling. A start that names `credits`, the price its button showed, is refused with price_changed, after
 * kind_paused, when that isn't the price now (M4j-5). `promptVersion` is recorded on the job, for a check the version of the check's prompt and model it was
 * started for (runner/check-model.ts). A wording draft takes its argument, and an argument draft its option, with the
 * asker's note, `focus`, which is kept only when it isn't empty.
 */
export async function startJob(
  services: JobServices,
  request: { kind: JobKind; board: string; person: string; revision?: Revision; argument?: string; option?: string; focus?: string; promptVersion?: string; credits?: number },
  log: AlertLog = printAlert,
): Promise<StartResult> {
  const { db, clock, ids } = services;
  const { kind, board, person, revision } = request;
  if (kind === "check" && !revision) throw new Error("A check is always of one revision of a wording");
  const forRow = kind === "wording_draft" || kind === "wording_sketch";
  const forSide = kind === "argument_draft" || kind === "argument_sketch";
  if (forRow && !request.argument) throw new Error("A wording draft is always of one argument's row");
  if (forSide && !request.option) throw new Error("An argument draft is always for one option's side");
  await sweepJobs(services, { person }, log);

  const answer = await db.transaction().execute(async (trx): Promise<StartResult> => {
    const now = clock.now();
    // The kind's price, read once here (M4j-5): the latest price row in effect, or the floor. The job keeps it, its cap,
    // and its version, whatever a later reprice writes, and its refund gives back what its own spend took.
    const price = await currentPrice(trx, kind, now);
    // 1. The person, held so their own switch and their deletion wait for this start.
    const account = await trx.selectFrom("account").select("id").where("id", "=", person).where("deleted_at", "is", null).where("suspended_at", "is", null).forShare().executeTakeFirst();
    if (!account) return { status: "refused", reason: "not_allowed", because: "account" };
    // 2 and 3. The board's space, then the board, held so their switches wait for this start.
    const found = await trx.selectFrom("board").select("space_id").where("id", "=", board).where("deleted_at", "is", null).executeTakeFirst();
    if (!found) return { status: "refused", reason: "not_found" };
    if (found.space_id !== null) await trx.selectFrom("space").select("id").where("id", "=", found.space_id).forShare().execute();
    const held = await trx.selectFrom("board").select(["space_id", "closed_at", "closes_at", "deleted_at"]).where("id", "=", board).forShare().executeTakeFirstOrThrow();
    if (held.deleted_at) return { status: "refused", reason: "not_found" };
    // A board moved to another space between the two reads: hold that one too. Only a shared hold, which no space
    // switch's waiting can be caught behind, since a space switch never waits on a board.
    if (held.space_id !== null && held.space_id !== found.space_id) await trx.selectFrom("space").select("id").where("id", "=", held.space_id).forShare().execute();

    // Entry and the role come before AI, so a person who may not start a job is told the same whatever AI's state.
    // The same role lookup and rule a read uses, with the kind's action: whoever may vote may start a test job (M4c),
    // whoever may check may start a check (M4e-6), and whoever may add a wording may start a draft (M4f-1).
    // These reads, and aiOn's and spaceShownTo's, take no locks, so the lock order above doesn't change.
    const { role } = await entryTo(trx, board, person);
    const because = can(person, role, ACTION_OF[kind], { closed: closedSince({ closedAt: held.closed_at, closesAt: held.closes_at }, now) !== null });
    if (because) return { status: "refused", reason: "not_allowed", because };
    const ai = await aiOn(trx, board, person, FEATURE_OF[kind]);
    if (!ai.on) {
      // As boardAiFor tells the snapshot: a person the space isn't shown to hears the steelman turned AI off.
      const offBy = ai.offBy === "space" && (await spaceShownTo(trx, board, person)) === null ? "steelman" : ai.offBy;
      return { status: "refused", reason: "ai_off", offBy };
    }
    // A kind that loses money is switched off until the builder turns it back on (M4j-8). Nothing is spent or queued.
    if (price.paused) return { status: "refused", reason: "kind_paused" };
    // The price the button showed, when the start names it (M4j-5): a reprice may have moved the price since the job
    // list was read, and the person agreed to the price they saw. Nothing is spent, and the answer gives the price now.
    if (request.credits !== undefined && request.credits !== price.credits) return { status: "refused", reason: "price_changed", price: price.credits };
    if (kind === "check") {
      // 3a. The wording, held for the rest of this start.
      const refused = await checkRefusal(trx, board, revision!, now);
      if (refused) return { status: "refused", ...refused };
    } else if (revision) {
      const there = await trx.selectFrom("version_revision").select("rev").where("board_id", "=", board).where("version_id", "=", revision.version).where("rev", "=", revision.rev).executeTakeFirst();
      if (!there) return { status: "refused", reason: "not_found" };
    }
    let argument: string | null = null;
    if (forRow) {
      const row = await rowForDraft(trx, board, request.argument!);
      if (!("argument" in row)) return { status: "refused", ...row };
      argument = row.argument;
    }
    let option: string | null = null;
    if (forSide) {
      const side = await sideForDraft(trx, board, request.option!);
      if (!("option" in side)) return { status: "refused", ...side };
      option = side.option;
    }

    // 5. The credits, then the hourly limit, counted while the person's credit account is held. A draft's own limits
    // come first, so a person who couldn't start one hears why before they hear about credits.
    const balance = await lockCredits(trx, person, now);
    if (argument !== null) {
      const limited = await draftLimits(trx, board, person, { argument }, now);
      if (limited) return { status: "refused", ...limited };
    }
    if (option !== null) {
      const limited = await draftLimits(trx, board, person, { option }, now);
      if (limited) return { status: "refused", ...limited };
    }
    if (balance < price.credits) return { status: "refused", reason: "short", price: price.credits, balance };
    if (await pastNewBuyerLimit(trx, person, price.credits, now)) return { status: "refused", reason: "new_buyer_limit", limit: NEW_BUYER_DAILY_CREDITS };
    const lastHour = await trx
      .selectFrom("ai_job")
      .select((eb) => eb.fn.countAll<string>().as("n"))
      .where("asked_by", "=", person)
      .where("created_at", ">", new Date(now.getTime() - HOUR))
      .executeTakeFirstOrThrow();
    if (Number(lastHour.n) >= HOURLY_JOBS) return { status: "refused", reason: "hourly_limit", limit: HOURLY_JOBS };

    if (await pastUnpaidLimit(trx, person, now)) return { status: "refused", reason: "unpaid_limit" };

    // The jobs at once, counted under the same hold as the hourly limit, so the person's starts take turns here. It
    // comes after the limits that a job finishing wouldn't lift, since its answer says to wait for one to finish.
    const active = await trx
      .selectFrom("ai_job")
      .select((eb) => eb.fn.countAll<string>().as("n"))
      .where("asked_by", "=", person)
      .where("state", "in", ACTIVE)
      .executeTakeFirstOrThrow();
    if (Number(active.n) >= JOBS_AT_ONCE) return { status: "refused", reason: "running_limit", limit: JOBS_AT_ONCE };

    // 6. The daily ceiling, counted under its own lock, so two people's starts take turns here.
    await sql`select pg_advisory_xact_lock(${DAILY_CEILING_LOCK})`.execute(trx);
    const today = startOfDay(now);
    const ceiling = await sql<{ fits: boolean }>`
      select coalesce(sum(case when state in ('queued', 'running') then cost_cap_usd
                               when cost_usd is not null then cost_usd
                               when claimed_at is not null then cost_cap_usd
                               else 0 end), 0)
               + ${String(price.costCapUsd)}::numeric <= ${String(DAILY_CEILING_USD)}::numeric as fits
      from ai_job where state in ('queued', 'running') or created_at >= ${today}`.execute(trx);
    if (!ceiling.rows[0]!.fits) return { status: "refused", reason: "daily_ceiling" };

    // The job, then its spend, which names the job, then the job's link to its spend.
    const id = ids.itemId();
    await trx
      .insertInto("ai_job")
      .values({
        id,
        kind,
        board_id: board,
        version_id: revision?.version ?? null,
        rev: revision?.rev ?? null,
        argument_id: argument,
        option_id: option,
        focus: request.focus?.trim() || null,
        asked_by: person,
        price: price.credits,
        price_version: price.version,
        cost_cap_usd: String(price.costCapUsd),
        prompt_version: request.promptVersion ?? null,
        state: "queued" satisfies JobState,
        created_at: now,
      })
      .execute();
    const spent = await spendCredits(trx, { account: person, price: price.credits, job: id, at: now });
    // The balance was read under the same lock, so the spend can't come up short.
    if (spent.status !== "spent") throw new Error("The spend came up short after the balance covered it");
    const row = await trx.updateTable("ai_job").set({ spend_entry: spent.entry }).where("id", "=", id).returning(VIEW_COLUMNS).executeTakeFirstOrThrow();
    return { status: "started", job: viewOf(row), balance: spent.balance };
  });
  if (answer.status === "refused" && answer.reason === "daily_ceiling") log({ event: "ai_daily_ceiling_reached", kind });
  return answer;
}

/** Claims a queued job for the runner, by moving it to running. One statement, so only one of two callers can. */
export async function claimJob({ db, clock }: Services, job: string): Promise<ClaimResult> {
  const claimed = await db.updateTable("ai_job").set({ state: "running" satisfies JobState, claimed_at: clock.now() }).where("id", "=", job).where("state", "=", "queued").executeTakeFirst();
  return Number(claimed.numUpdatedRows) === 1 ? "claimed" : "not_queued";
}

/** Names the step a running job is on. */
export async function setStep({ db }: Services, job: string, step: string): Promise<"set" | "not_running"> {
  const set = await db.updateTable("ai_job").set({ step }).where("id", "=", job).where("state", "=", "running").executeTakeFirst();
  return Number(set.numUpdatedRows) === 1 ? "set" : "not_running";
}

/** A running job finished: it records its cost and model. Nothing more is written to the ledger: the person paid the price. */
export async function finishJob({ db, clock }: Services, job: string, done: { costUsd: number; model: string }): Promise<{ status: "done" } | { status: "not_running" }> {
  const finished = await db
    .updateTable("ai_job")
    .set({ state: "done" satisfies JobState, cost_usd: String(done.costUsd), model: done.model, ended_at: clock.now() })
    .where("id", "=", job)
    .where("state", "=", "running")
    .executeTakeFirst();
  return { status: Number(finished.numUpdatedRows) === 1 ? "done" : "not_running" };
}

/**
 * A running job finished, inside the caller's transaction: as finishJob, under the job row's lock, so a check's result
 * and its job's end commit together. Answers not_running, having written nothing, when the job ended meanwhile.
 */
export async function finishJobIn(trx: Trx, job: string, done: { costUsd: number; model: string }, at: Date): Promise<"done" | "not_running"> {
  const row = await trx.selectFrom("ai_job").select("state").where("id", "=", job).forUpdate().executeTakeFirst();
  if (row?.state !== "running") return "not_running";
  await trx.updateTable("ai_job").set({ state: "done" satisfies JobState, cost_usd: String(done.costUsd), model: done.model, ended_at: at }).where("id", "=", job).execute();
  return "done";
}

/**
 * A running job finished for less than its price, inside the caller's transaction (K-04; the builder's decision of
 * December 21): as finishJobIn, and in the same transaction the job's whole spend comes back and `credits` are spent
 * for it (credits.ts chargeLess), so the job, its post, and its credits commit together or not at all. The job row's
 * lock and its state let only one end reach a job, so Stop, the sweep, Delete account, and a task delivered again never
 * give the credits back a second time. `reason` stays on the job, which is done, as why it cost less.
 */
export async function finishForLessIn(trx: Trx, job: string, done: { costUsd: number; model: string }, less: { credits: number; reason: string }, at: Date): Promise<"done" | "not_running"> {
  if ((await finishJobIn(trx, job, done, at)) !== "done") return "not_running";
  const row = await trx.updateTable("ai_job").set({ ended_reason: less.reason }).where("id", "=", job).returning(["spend_entry", "price"]).executeTakeFirstOrThrow();
  if (row.spend_entry !== null && less.credits < row.price) await chargeLess(trx, { spend: row.spend_entry, credits: less.credits, note: WITHOUT_SOURCES, job, at });
  return "done";
}

/**
 * What each of these done jobs cost in the end, by job, where that is less than its price: its ledger rows added up
 * (finishForLessIn). A job that paid its whole price isn't listed.
 */
export async function paidLess(db: Kysely<Database>, jobs: readonly { id: string; state: string; price: number; ended_reason: string | null }[]): Promise<Map<string, number>> {
  // Only a done job that says why has cost less: every other done job has no reason.
  const less = jobs.filter((job) => job.state === ("done" satisfies JobState) && job.ended_reason !== null);
  if (less.length === 0) return new Map();
  const rows = await db.selectFrom("credit_ledger").select(["job_id", "amount"]).where("job_id", "in", less.map((job) => job.id)).execute();
  const paid = new Map<string, number>();
  for (const job of less) {
    const spent = -rows.filter((row) => row.job_id === job.id).reduce((sum, row) => sum + row.amount, 0);
    if (spent < job.price) paid.set(job.id, spent);
  }
  return paid;
}

/**
 * Whether the person's unpaid jobs that ended today (UTC) have cost DAILY_UNPAID_USD. The caller holds their credit
 * account row. Jobs that ended because someone else deleted the steelman aren't their doing, so the first such deletion
 * in a day is excused, with every job of theirs it ended, whatever the steelman. Every later one counts, or two people,
 * or one with two accounts, could start and delete in turn and run paid AI for nothing (I-08). One's own deletion always
 * counts. A deletion's change row has the moment its jobs ended and names who made it.
 *
 * A draft that was written without sources paid part of its price (finishForLessIn), so the same part of its cost is
 * paid for and the rest counts: 5 sixths of a 6-credit draft that cost 1 credit.
 */
async function pastUnpaidLimit(trx: Trx, person: string, now: Date): Promise<boolean> {
  const unpaid: JobState[] = ["failed", "stopped", "cancelled"];
  const today = startOfDay(now);
  const spent = await trx
    .selectFrom("ai_job")
    .select((eb) => eb.fn.sum<string | null>("cost_usd").as("usd"))
    .where("asked_by", "=", person)
    .where("state", "in", unpaid)
    .where("ended_at", ">=", today)
    .where(
      sql<boolean>`(ended_reason is distinct from ${STEELMAN_DELETED} or not exists (select 1 from (
        select j.board_id, j.ended_at from ai_job j
        where j.asked_by = ${person} and j.ended_reason = ${STEELMAN_DELETED} and j.ended_at >= ${today}
          and not exists (select 1 from change c where c.board_id = j.board_id and c.kind = 'board_deleted' and c.at = j.ended_at and c.actor_id = j.asked_by)
        order by j.ended_at, j.board_id limit 1) excused where excused.board_id = ai_job.board_id and excused.ended_at = ai_job.ended_at))`,
    )
    .executeTakeFirstOrThrow();
  const cheaper = await trx
    .selectFrom("ai_job")
    .select(["id", "state", "price", "ended_reason", "cost_usd"])
    .where("asked_by", "=", person)
    .where("state", "=", "done" satisfies JobState)
    .where("ended_reason", "is not", null)
    .where("ended_at", ">=", today)
    .execute();
  const paid = await paidLess(trx, cheaper);
  const partly = cheaper.reduce((sum, job) => sum + (Number(job.cost_usd ?? 0) * (job.price - (paid.get(job.id) ?? job.price))) / job.price, 0);
  return Number(spent.usd ?? 0) + partly >= DAILY_UNPAID_USD;
}

/**
 * Records what a job cost when someone else ended it while it ran (a stop, a switch, or the sweep), once its run has
 * ended and the cost is known. Until then the daily ceiling counts the job's whole cap. A job that has a cost keeps it.
 */
export async function recordLateCost({ db }: Services, job: string, costUsd: number): Promise<void> {
  await db.updateTable("ai_job").set({ cost_usd: String(costUsd) }).where("id", "=", job).where("state", "not in", ACTIVE).where("cost_usd", "is", null).execute();
}

/**
 * Records what a job's model calls used (M4j-4), once its run has ended, whatever ended it: done, failed, or stopped
 * or swept while a call was out. Counts are set once (migration 0032), so a job that already has them keeps them, and
 * null counts leave the job's empty.
 */
export async function recordCounts({ db }: Services, job: string, counts: CallCounts | null): Promise<void> {
  if (!counts) return;
  await db
    .updateTable("ai_job")
    .set({ input_tokens: counts.inputTokens, output_tokens: counts.outputTokens, searches: counts.searches })
    .where("id", "=", job)
    .where("input_tokens", "is", null)
    .where("output_tokens", "is", null)
    .where("searches", "is", null)
    .execute();
}

/** A queued or running job failed, inside the caller's transaction: as failJob, so a check's result and its refund commit together. */
export async function failJobIn(trx: Trx, job: string, reason: string, at: Date, costUsd?: number): Promise<"failed" | "already_ended" | "not_found"> {
  const ended = await endJob(trx, job, { state: "failed", reason, at, from: ACTIVE, costUsd });
  return ended === "ended" ? "failed" : ended;
}

/**
 * Ends a job that is in one of the `from` states, under its row's lock, and gives its spend back through refundSpend,
 * which refunds a spend once. `person`, when given, must be the one who asked, or the job isn't there. The asker's
 * note on a draft is kept only while the job runs, so it is cleared here (M4f-2), except with `keepNote`, which Delete
 * account passes because its role may not write the note's column; the sweep clears that note later (sweepJobs).
 */
async function endJob(
  trx: Trx,
  job: string,
  end: { state: "failed" | "stopped" | "cancelled"; reason: string; at: Date; from: JobState[]; costUsd?: number | undefined; person?: string; keepNote?: boolean },
): Promise<"ended" | "already_ended" | "not_found"> {
  let query = trx.selectFrom("ai_job").select(["state", "spend_entry"]).where("id", "=", job);
  if (end.person !== undefined) query = query.where("asked_by", "=", end.person);
  const row = await query.forUpdate().executeTakeFirst();
  if (!row) return "not_found";
  if (!end.from.includes(row.state as JobState)) return "already_ended";
  await trx
    .updateTable("ai_job")
    .set({ state: end.state, ended_reason: end.reason, ended_at: end.at, ...(end.costUsd === undefined ? {} : { cost_usd: String(end.costUsd) }), ...(end.keepNote ? {} : { focus: null }) })
    .where("id", "=", job)
    .execute();
  if (row.spend_entry !== null) await refundSpend(trx, { spend: row.spend_entry, note: end.reason, job, at: end.at });
  return "ended";
}

/** A queued or running job failed, for `reason`, having cost `costUsd` when the runner knows it. Its credit comes back. */
export async function failJob({ db, clock }: Services, job: string, reason: string, spent: { costUsd?: number } = {}): Promise<EndResult<"failed">> {
  const ended = await db.transaction().execute((trx) => endJob(trx, job, { state: "failed", reason, at: clock.now(), from: ACTIVE, costUsd: spent.costUsd }));
  return { status: ended === "ended" ? "failed" : ended };
}

/** The person stops their own queued or running job, and their credit comes back. Another person's job isn't there. */
export async function stopJob({ db, clock }: Services, job: string, person: string): Promise<EndResult<"stopped">> {
  const ended = await db.transaction().execute((trx) => endJob(trx, job, { state: "stopped", reason: "stopped_by_person", at: clock.now(), from: ACTIVE, person }));
  return { status: ended === "ended" ? "stopped" : ended };
}

/** Which switch a cancel covers, named as aiOn names the switch that turned AI off. */
export type SwitchScope = { board: string } | { space: string } | { person: string };

/**
 * Cancels and refunds the queued jobs a switch covers, inside the switch's own transaction, and answers how many. A
 * running job is left to the runner: a check asks again before its first read and before its save (check.ts), and a
 * test job finishes. A space's switch covers the jobs on its boards, and a person's covers the jobs they asked for on
 * any board. `kind`, when given, covers only that kind's jobs: turning off only a space's checks cancels its queued
 * checks (setSpaceAi), and turning AI off cancels every kind.
 */
export async function cancelQueuedJobs(trx: Trx, scope: SwitchScope, at: Date, kind?: JobKind): Promise<number> {
  let query = trx.selectFrom("ai_job").select("id").where("state", "=", "queued");
  if (kind !== undefined) query = query.where("kind", "=", kind);
  let offBy: AiOffBy;
  if ("board" in scope) {
    query = query.where("board_id", "=", scope.board);
    offBy = "steelman";
  } else if ("space" in scope) {
    query = query.where("board_id", "in", (eb) => eb.selectFrom("board").select("id").where("space_id", "=", scope.space));
    offBy = "space";
  } else {
    query = query.where("asked_by", "=", scope.person);
    offBy = "reader";
  }
  // All of them held first, in ID order, before any credit account (the lock order). Then every asker's credit account,
  // in account order, before any refund: refunding in job order would lock two people's accounts in whatever order
  // their jobs fell, and two switches turned off at once could each hold one and wait for the other.
  const queued = await query.select("asked_by").orderBy("id").forUpdate().execute();
  for (const asker of [...new Set(queued.map((job) => job.asked_by))].sort()) await lockCredits(trx, asker, at);
  let cancelled = 0;
  for (const { id } of queued) {
    if ((await endJob(trx, id, { state: "cancelled", reason: `ai_off_${offBy}`, at, from: ["queued"] })) === "ended") cancelled++;
  }
  return cancelled;
}

/**
 * Deleting a steelman (I-08) ends every queued and running job on it, whoever asked, and gives each one's credits back,
 * inside the deletion's transaction, which already holds the board. The locks are cancelQueuedJobs's: the jobs in ID
 * order, then every asker's credit account in account order. A refund also takes a key share of the asker's account row
 * (credits.ts), which comes out of order and waits for nothing here: Delete account holds that row FOR NO KEY UPDATE.
 * A run still on its way finds its job ended and saves nothing, and its cost is recorded when it ends (recordLateCost).
 */
export async function cancelJobsOfDeletedBoard(trx: Trx, board: string, at: Date): Promise<void> {
  const active = await trx.selectFrom("ai_job").select(["id", "asked_by"]).where("board_id", "=", board).where("state", "in", ACTIVE).orderBy("id").forUpdate().execute();
  for (const asker of [...new Set(active.map((job) => job.asked_by))].sort()) await lockCredits(trx, asker, at);
  for (const { id } of active) await endJob(trx, id, { state: "cancelled", reason: STEELMAN_DELETED, at, from: ACTIVE });
}

/**
 * Delete account stops the person's queued and running jobs and gives each one's credit back, before it writes off
 * their balance, so the ledger still adds up. It runs as the deletion role, inside the deletion's transaction, which
 * already holds the account and the boards, so the job rows and then the credit account come next in the lock order.
 */
export async function stopJobsOfDeletedAccount(trx: Trx, person: string, at: Date): Promise<number> {
  const active = await trx.selectFrom("ai_job").select("id").where("asked_by", "=", person).where("state", "in", ACTIVE).orderBy("id").forUpdate().execute();
  let stopped = 0;
  for (const { id } of active) {
    if ((await endJob(trx, id, { state: "stopped", reason: "account_deleted", at, from: ACTIVE, keepNote: true })) === "ended") stopped++;
  }
  return stopped;
}

/** How long a job of this kind may run from its claim. A kind no longer on the list gets the queue's limit. */
function timeCapMs(kind: string): number {
  return (isJobKind(kind) ? priceOf(kind).timeCapMinutes : QUEUED_TOO_LONG_MINUTES) * MINUTE;
}

/** Whether a job has run past its cap or waited in the queue too long. */
function overdue(job: { kind: string; state: string; created_at: Date; claimed_at: Date | null }, now: Date): boolean {
  if (job.state === "queued") return now.getTime() - job.created_at.getTime() > QUEUED_TOO_LONG_MINUTES * MINUTE;
  if (job.state === "running") return job.claimed_at !== null && now.getTime() - job.claimed_at.getTime() > timeCapMs(job.kind);
  return false;
}

/**
 * Fails and refunds every job, or one person's, that ran past its kind's time cap or waited in the queue longer than
 * 30 minutes, and answers how many. Each job is checked again under its row's lock, as publishOrderIfDue checks again,
 * so a job that ended meanwhile is left alone and a job is never failed twice. Each failure writes one alert line.
 * The sweep of every job, which the daily job runs, then clears the note of every ended job that still has one: only
 * Delete account leaves one (endJob's keepNote), since its role may not clear it (M4f-2).
 */
export async function sweepJobs({ db, clock }: Services, scope: { person?: string } = {}, log: AlertLog = printAlert): Promise<number> {
  const now = clock.now();
  let query = db.selectFrom("ai_job").select(["id", "kind", "state", "created_at", "claimed_at"]).where("state", "in", ACTIVE);
  if (scope.person !== undefined) query = query.where("asked_by", "=", scope.person);
  const active = await query.orderBy("id").execute();
  let failed = 0;
  for (const candidate of active) {
    if (!overdue(candidate, now)) continue;
    const was = await db.transaction().execute(async (trx) => {
      const row = await trx.selectFrom("ai_job").select(["kind", "state", "created_at", "claimed_at"]).where("id", "=", candidate.id).forUpdate().executeTakeFirst();
      if (!row || !overdue(row, now)) return null;
      const state = row.state as "queued" | "running";
      await endJob(trx, candidate.id, { state: "failed", reason: state === "running" ? "ran_too_long" : "queued_too_long", at: now, from: ACTIVE });
      return state;
    });
    if (was) {
      failed++;
      log({ event: "ai_job_failed_by_sweep", job: candidate.id, kind: candidate.kind, was });
    }
  }
  if (scope.person === undefined) await db.updateTable("ai_job").set({ focus: null }).where("focus", "is not", null).where("state", "not in", ACTIVE).execute();
  return failed;
}

/** A person's jobs, after the sweep for them: their queued and running ones, and their last 10 that ended, newest first. */
export async function jobsOf(services: Services, person: string, log: AlertLog = printAlert): Promise<JobList> {
  await sweepJobs(services, { person }, log);
  const { db } = services;
  const running = await db.selectFrom("ai_job").select(VIEW_COLUMNS).where("asked_by", "=", person).where("state", "in", ACTIVE).orderBy("created_at", "desc").orderBy("id", "desc").execute();
  const ended = await db
    .selectFrom("ai_job")
    .select(VIEW_COLUMNS)
    .where("asked_by", "=", person)
    .where("state", "not in", ACTIVE)
    .orderBy("ended_at", "desc")
    .orderBy("created_at", "desc")
    .orderBy("id", "desc")
    .limit(10)
    .execute();
  const why = await sharedEndingsOf(db, ended.filter((job) => job.ended_reason === "read_nothing").map((job) => job.id));
  const paid = await paidLess(db, ended);
  return {
    running: running.map(viewOf),
    ended: ended.map((job) => ({ ...viewOf(job), ...(why.has(job.id) ? { why: why.get(job.id)! } : {}), ...(paid.has(job.id) ? { paid: paid.get(job.id)! } : {}) })),
  };
}
