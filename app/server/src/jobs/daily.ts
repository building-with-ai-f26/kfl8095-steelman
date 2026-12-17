// The daily call (M1-14a; plans/architecture.md §7, Retention): deletes what
// the retention table says goes after a while. Cloud Scheduler runs it once a
// day as a Cloud Run job (daily-cli.ts), with the service's own database role.

import { SIGN_IN_EMAILS_KEPT_HOURS, SOURCE_TEXT_KEPT_DAYS } from "@steelman/shared";
import type { Clock } from "@steelman/shared";
import { releaseHeldUsernames } from "../account.ts";
import type { Db } from "../db/database.ts";
import { eraseDeletedBoards } from "../deleted-boards.ts";
import { deleteOldInvites } from "../invites.ts";
import { sendDigests } from "./digest.ts";
import type { DailyDigest, DigestCounts } from "./digest.ts";
import { expireCredits } from "../payments/expiry.ts";
import { buildMarginEmail, deliverMarginEmail, isReportDay } from "../payments/report-email.ts";
import type { MarginDelivery, MarginEmailOutcome } from "../payments/report-email.ts";
import { reprice } from "../payments/reprice.ts";
import type { RepriceResult } from "../payments/reprice.ts";
import { sweepJobs } from "../runner/jobs.ts";
import type { AlertLog } from "../runner/jobs.ts";
import { releaseEndedHolds } from "../username.ts";

/** The record of sign-in emails sent only counts the last hour (sign-in.ts); a day is plenty. The privacy page says it (M3d-37). */
const SENT_EMAILS_KEPT_MS = SIGN_IN_EMAILS_KEPT_HOURS * 60 * 60 * 1000;

export async function dailyCleanUp(db: Db, clock: Pick<Clock, "now">): Promise<{ codes: number; sessions: number; sentEmails: number; usernames: number }> {
  const now = clock.now();
  const codes = await db.deleteFrom("sign_in.sign_in_code").where("expires_at", "<", now).executeTakeFirst();
  const sessions = await db.deleteFrom("sign_in.session").where("expires_at", "<", now).executeTakeFirst();
  const sentEmails = await db
    .deleteFrom("sign_in.sent_email")
    .where("sent_at", "<", new Date(now.getTime() - SENT_EMAILS_KEPT_MS))
    .executeTakeFirst();
  return {
    codes: Number(codes.numDeletedRows),
    sessions: Number(sessions.numDeletedRows),
    sentEmails: Number(sentEmails.numDeletedRows),
    // A deleted account's username after 30 days, and a changed username's old name once its hold ends (L-04).
    usernames: (await releaseHeldUsernames(db, clock)) + (await releaseEndedHolds(db, clock)),
  };
}

/**
 * Clears the text the fetcher saved of each source once it is more than SOURCE_TEXT_KEPT_DAYS old, keeping its hash
 * (K-02, M-07, M4e-2; plans/ai-buildout.md §8).
 *
 * @returns How many snapshots had their text cleared.
 */
export async function clearOldSourceText(db: Db, clock: Pick<Clock, "now">): Promise<number> {
  const before = new Date(clock.now().getTime() - SOURCE_TEXT_KEPT_DAYS * 86_400_000);
  const cleared = await db.updateTable("source_snapshot").set({ text: null }).where("fetched_at", "<", before).where("text", "is not", null).executeTakeFirst();
  return Number(cleared.numUpdatedRows);
}

/**
 * What the weekly margin email needs (K-04, M4j-3): a fetch for OpenRouter's list of models, where the email goes (null
 * prints it), and where a printed email's lines go.
 */
export interface DailyMarginEmail {
  fetch: (url: string, init?: RequestInit) => Promise<Response>;
  delivery: MarginDelivery;
  print: (line: string) => void;
}

/** The daily call's log level: WARNING when the reprice, the margin email, or the daily email failed, so the builder sees it, else INFO. */
export function dailySeverity(result: { repriced: unknown; marginEmail: unknown; digest?: unknown }): "WARNING" | "INFO" {
  return result.repriced === "failed" || result.marginEmail === "failed" || result.digest === "failed" ? "WARNING" : "INFO";
}

/**
 * The whole daily call: the clean-up above, then the AI jobs' sweep for everyone (K-04, M4c-2), the backstop for a job
 * that died while nobody read its person's list, then expiry of purchases' credits (M4d-5), then clearing source
 * text older than 30 days (M4e-2), and then erasing the steelmen deleted 30 days ago (I-08). The sweep prints one alert line for each job it fails (`log`).
 *
 * Last, on Mondays in UTC, the weekly reprice (M4j-6), when `options.reprice` is given, and then the weekly margin
 * email to the builder (M4j-3), when `options.marginEmail` is given, which says what the reprice did. An email
 * that fails is said in the result and never fails the job, because the job's retry would run everything again.
 *
 * Last of all, the daily email of replies and closing soon (L-07, M3e-6), within its own time limit. Without its settings (`digest: null`)
 * it is skipped with one warning line, and the clean-up still runs; an error in it is "failed", never thrown.
 */
export async function dailyRun(
  db: Db,
  clock: Clock,
  log?: AlertLog,
  options: { marginEmail?: DailyMarginEmail; reprice?: DailyReprice; digest?: DailyDigest | null; warn?: (line: string) => void } = {},
): Promise<
  Awaited<ReturnType<typeof dailyCleanUp>> & {
    aiJobsFailed: number;
    invitesExpired: number;
    creditsExpired: number;
    sourceTextsCleared: number;
    boardsErased: number;
    repriced: number | "not_today" | "not_set_up" | "failed";
    marginEmail: MarginEmailOutcome | "not_today" | "not_set_up";
    digest: DigestCounts | "not_set_up" | "failed";
  }
> {
  const cleaned = await dailyCleanUp(db, clock);
  const aiJobsFailed = await sweepJobs({ db, clock }, {}, log);
  // Invitations by email 7 days old, in a function of their own so dailyCleanUp's answer stays as it was (M3e-2).
  const invitesExpired = await deleteOldInvites(db, clock);
  // Purchases whose credits expired, each given one expiry row for what was left (K-04, M4d-5).
  const creditsExpired = await expireCredits({ db, clock });
  const sourceTextsCleared = await clearOldSourceText(db, clock);
  // Steelmen their Owners deleted 30 days ago or more (I-08).
  const boardsErased = await eraseDeletedBoards({ db, clock });
  // The reprice comes before the email, which says what it did (M4j-6).
  const repriced = await weeklyReprice(db, clock.now(), options.reprice);
  const result = typeof repriced === "object" ? repriced : undefined;
  return {
    ...cleaned,
    aiJobsFailed,
    invitesExpired,
    creditsExpired,
    sourceTextsCleared,
    boardsErased,
    repriced: result ? result.lines.filter((line) => line.written).length : (repriced as "not_today" | "not_set_up" | "failed"),
    marginEmail: await weeklyMarginEmail(db, clock.now(), options.marginEmail, result),
    // Last, so the Monday work never waits behind it, and within its own time limit (M3e-6).
    digest: await dailyDigest(db, clock, options),
  };
}

/** What the weekly reprice needs (K-04, M4j-6): a fetch for OpenRouter's list of models. */
export interface DailyReprice {
  fetch: (url: string, init?: RequestInit) => Promise<Response>;
}

/** Reprices on a Monday (M4j-6). Anything that goes wrong is "failed", never an error, and its transaction wrote nothing. */
async function weeklyReprice(db: Db, now: Date, setUp: DailyReprice | undefined): Promise<RepriceResult | "not_today" | "not_set_up" | "failed"> {
  if (!setUp) return "not_set_up";
  if (!isReportDay(now)) return "not_today";
  try {
    return await reprice(db, { now, fetch: setUp.fetch });
  } catch {
    return "failed";
  }
}

/** Sends the weekly margin email on a Monday (M4j-3), with what the reprice did. Anything that goes wrong is "failed", never an error. */
async function weeklyMarginEmail(db: Db, now: Date, setUp: DailyMarginEmail | undefined, repriced: RepriceResult | undefined): Promise<MarginEmailOutcome | "not_today" | "not_set_up"> {
  if (!setUp) return "not_set_up";
  if (!isReportDay(now)) return "not_today";
  try {
    return await deliverMarginEmail(await buildMarginEmail({ db, now, fetch: setUp.fetch, ...(repriced ? { reprice: repriced } : {}) }), setUp.delivery, setUp.print);
  } catch {
    return "failed";
  }
}

/** Sends the daily email (M3e-6), or says why not. Nothing here fails the clean-up. */
async function dailyDigest(db: Db, clock: Clock, { digest, warn }: { digest?: DailyDigest | null; warn?: (line: string) => void }): Promise<DigestCounts | "not_set_up" | "failed"> {
  if (!digest) {
    if (digest === null) warn?.("The daily email is skipped: its settings aren't all set.");
    return "not_set_up";
  }
  try {
    return await sendDigests({ db, clock }, digest);
  } catch {
    return "failed";
  }
}
