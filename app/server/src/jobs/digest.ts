// The daily email: replies and closing soon (L-07, M3e-6; plans/build-plan.md,
// M3e). The daily Cloud Run job sends it last, after the clean-up and the
// Monday work (daily.ts). Each
// account with an email and a choice on gets at most one a day, the audit's
// digest, to stay inside Resend's free 100 a day:
//
// - Replies by other people to their comments made while Replies was on and
//   email could reach them (account.replies_through), at most
//   DIGEST_LOOKS_BACK_DAYS back, on steelmen they can still open, leaving out
//   hidden and deleted replies, replies by suspended people, and replies whose
//   wording or option is gone.
// - Steelmen they took part in (asked, wrote, voted, or commented, the
//   prototype's rule) that close within a day and aren't closed, each once.
//
// It lists at most DIGEST_LINES lines, then one line for the rest. It quotes no
// comment text, because text in an inbox outlives Hide and deletion, and it
// names people by username only, never by email. A question a mail app could
// turn into a link is left out (mayBecomeLink). The service knows no reader's
// time zone, so a closing time is said in UTC. Each email counts against the
// day's budget (email-limits.ts); over it, or past the step's time limit, the
// rest wait for the next run. A run claims each person before it sends
// (account.digest_sent_at), so two runs at once email a person once. What it
// logs is counts only.
//
// A known limit: a send that Resend took but that timed out here is sent again
// the next day, and a run that dies after its claim and before its send leaves
// that day's closing-soon lines unsent. Replies are never lost that way, since
// replies_through moves only once an email goes.

import { sql } from "kysely";
import type { Clock } from "@steelman/shared";
import { entryTo } from "../access.ts";
import type { Db } from "../db/database.ts";
import { takeDailyEmail } from "../email-limits.ts";
import { mayBecomeLink } from "../email.ts";
import { resendEmail } from "../email.ts";
import type { EmailSender } from "../email.ts";
import { sealUnsubscribe } from "../unsubscribe.ts";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** How far back a person's first email looks: a day, and an hour more, so a run that comes late misses nothing. */
const FIRST_LOOKS_BACK = DAY + HOUR;
/**
 * The most days back any email looks. Replies held back for a week (a spent budget day after day, or a sender that
 * keeps refusing) are old news by then, and the same week is how long an invitation lasts.
 */
export const DIGEST_LOOKS_BACK_DAYS = 7;
/** The most lines one email lists, as Google Groups' daily digest holds up to 25 messages (read live, Dec 16). */
export const DIGEST_LINES = 25;
/**
 * How far into the daily job the step may still start a send. The job stops at 600 seconds, and 60 sends that each
 * wait their full 10 seconds would take all of it. The step runs last and stops starting sends at 300 seconds, which
 * leaves the slowest send and the job's own end well inside the limit; those left wait for the next run.
 */
const TIME_LIMIT_MS = 300_000;
/** Runs a little apart still count as a day apart, so a schedule that drifts doesn't skip a day. */
const AT_MOST_ONCE_IN = 23 * HOUR;

/** What the daily email needs: a sender, the site's address for its links, and the sign-in secret that seals the unsubscribe link. */
export interface DailyDigest {
  sender: Pick<EmailSender, "sendDigest">;
  origin: string;
  secret: string;
  /** Where its one line of counts goes. */
  log?: (line: string) => void;
  /** The step's time limit (TIME_LIMIT_MS), and how long it has run (system.ts's stopwatch, started with the job). */
  timeLimitMs?: number;
  elapsedMs?: () => number;
}

/** How a run went, in counts only: emails sent, emails that wait for the next run (the budget or the time limit), and emails the sender refused. */
export interface DigestCounts {
  sent: number;
  waiting: number;
  failed: number;
}

interface Line {
  text: string;
  link: string;
}

export async function sendDigests({ db, clock }: { db: Db; clock: Pick<Clock, "now"> }, { sender, origin, secret, log, timeLimitMs = TIME_LIMIT_MS, elapsedMs }: DailyDigest): Promise<DigestCounts> {
  // Without a stopwatch (tests), there is no time limit.
  const elapsed = elapsedMs ?? (() => 0);
  const now = clock.now();
  const counts: DigestCounts = { sent: 0, waiting: 0, failed: 0 };
  const onceSince = new Date(now.getTime() - AT_MOST_ONCE_IN);
  // Whoever can't get replies now (Replies off, no confirmed email, or suspended) has their mark moved here, so
  // replies made meanwhile never arrive later. Then an account seen for the first time starts a day and an hour back.
  await db
    .updateTable("account")
    .set({ replies_through: now })
    .where("deleted_at", "is", null)
    .where((eb) => eb.or([eb("replies_through", "is", null), eb("replies_through", "<", now)]))
    .where((eb) => eb.or([eb("email", "is", null), eb("email_verified", "=", false), eb("suspended_at", "is not", null), eb("email_replies", "=", false)]))
    .execute();
  await db
    .updateTable("account")
    .set({ replies_through: new Date(now.getTime() - FIRST_LOOKS_BACK) })
    .where("replies_through", "is", null)
    .where("deleted_at", "is", null)
    .execute();
  const accounts = await db
    .selectFrom("account")
    .select(["id", "email", "email_replies", "email_closing", "replies_through", "digest_sent_at"])
    .where("email", "is not", null)
    .where("email_verified", "=", true)
    .where("deleted_at", "is", null)
    .where("suspended_at", "is", null)
    .where((eb) => eb.or([eb("email_replies", "=", true), eb("email_closing", "=", true)]))
    .where((eb) => eb.or([eb("digest_sent_at", "is", null), eb("digest_sent_at", "<=", onceSince)]))
    .orderBy("id")
    .execute();

  const oldest = new Date(now.getTime() - DIGEST_LOOKS_BACK_DAYS * DAY);
  for (const account of accounts) {
    // Past the time limit, everyone left waits for the next run.
    if (elapsed() >= timeLimitMs) {
      counts.waiting++;
      continue;
    }
    const since = account.replies_through! > oldest ? account.replies_through! : oldest;
    const replies = account.email_replies ? await repliesFor(db, account.id, since, now, origin) : [];
    const closing = account.email_closing ? await closingFor(db, account.id, account.digest_sent_at, now, origin) : [];
    if (replies.length === 0 && closing.length === 0) continue;
    // The claim: only one run at once may send this person's email.
    const claimed = await db
      .updateTable("account")
      .set({ digest_sent_at: now })
      .where("id", "=", account.id)
      .where((eb) => eb.or([eb("digest_sent_at", "is", null), eb("digest_sent_at", "<=", onceSince)]))
      .executeTakeFirst();
    if (Number(claimed.numUpdatedRows) === 0) continue;
    const giveBack = () => db.updateTable("account").set({ digest_sent_at: account.digest_sent_at }).where("id", "=", account.id).where("digest_sent_at", "=", now).execute();
    if (!(await takeDailyEmail(db, clock))) {
      await giveBack();
      counts.waiting++;
      continue;
    }
    const token = sealUnsubscribe(secret, account.id, "all");
    try {
      await sender.sendDigest(account.email!, {
        subject: "Your daily email from Steelman",
        text: digestText(replies, closing, { replies: account.email_replies, closing: account.email_closing }, origin, token),
        unsubscribe: `${origin}/api/unsubscribe?token=${token}`,
      });
    } catch {
      await giveBack();
      counts.failed++;
      continue;
    }
    await db.updateTable("account").set({ replies_through: now }).where("id", "=", account.id).execute();
    counts.sent++;
  }
  log?.(JSON.stringify({ severity: "INFO", message: "daily email", ...counts }));
  return counts;
}

/** Replies by others to the person's comments since `since`, that they can still read, oldest first. */
async function repliesFor(db: Db, person: string, since: Date, now: Date, origin: string): Promise<Line[]> {
  const rows = await sql<{ id: string; board_id: string; question: string; replier: string | null }>`
    select r.id, r.board_id, b.question, ra.username as replier
    from comment r
    join comment p on p.board_id = r.board_id and p.id = r.parent_id
    join board b on b.id = r.board_id and b.deleted_at is null
    join account ra on ra.id = r.author_id and ra.suspended_at is null
    left join version v on v.board_id = r.board_id and v.id = r.version_id
    left join option o on o.board_id = r.board_id and o.id = r.option_id
    where p.author_id = ${person} and r.author_id <> ${person}
      and p.deleted_at is null and p.hidden_at is null
      and r.created_at > ${since} and r.created_at <= ${now}
      and r.deleted_at is null and r.hidden_at is null and r.body is not null
      and (r.version_id is null or (v.deleted_at is null and v.hidden_at is null))
      and (r.option_id is null or o.deleted_at is null)
    order by r.created_at, r.id`.execute(db);
  const lines: Line[] = [];
  for (const row of rows.rows) {
    if (!row.replier || !(await canOpen(db, row.board_id, person))) continue;
    lines.push({ text: `${row.replier} replied to your comment on ${named(row.question)}.`, link: `${origin}/b/${row.board_id}/c/${row.id}` });
  }
  return lines;
}

/**
 * Steelmen the person took part in that close within a day and aren't closed, soonest first. One that was already
 * within a day of closing when their last email went was in that email, so it isn't said again.
 */
async function closingFor(db: Db, person: string, last: Date | null, now: Date, origin: string): Promise<Line[]> {
  const rows = await sql<{ id: string; question: string; closes_at: Date }>`
    select b.id, b.question, b.closes_at from board b
    where b.deleted_at is null and b.closed_at is null
      and b.closes_at > ${now} and b.closes_at <= ${new Date(now.getTime() + DAY)}
      and b.closes_at > ${last ? new Date(last.getTime() + DAY) : now}
      and (b.created_by = ${person}
        or exists (select 1 from version v where v.board_id = b.id and v.author_id = ${person})
        or exists (select 1 from importance_vote x where x.board_id = b.id and x.account_id = ${person})
        or exists (select 1 from articulation_vote x where x.board_id = b.id and x.account_id = ${person})
        or exists (select 1 from assessment x where x.board_id = b.id and x.account_id = ${person})
        or exists (select 1 from case_vote x where x.board_id = b.id and x.account_id = ${person})
        or exists (select 1 from comment x where x.board_id = b.id and x.author_id = ${person}))
    order by b.closes_at, b.id`.execute(db);
  const lines: Line[] = [];
  for (const row of rows.rows) {
    if (!(await canOpen(db, row.id, person))) continue;
    const what = mayBecomeLink(row.question) ? "A steelman you took part in" : `“${row.question}”`;
    lines.push({ text: `${what} closes on ${utcMoment(row.closes_at)}.`, link: `${origin}/b/${row.id}` });
  }
  return lines;
}

/** Whether the person can open the board now, as its own route decides (access.ts). */
async function canOpen(db: Db, board: string, person: string): Promise<boolean> {
  return (await entryTo(db, board, person)).role !== null;
}

/** The question in quotes, or "a steelman" when a mail app could make a link of it. */
function named(question: string): string {
  return mayBecomeLink(question) ? "a steelman" : `“${question}”`;
}

/** "Nov 30 at 22:00 UTC". */
export function utcMoment(at: Date): string {
  return `${at.toLocaleString("en-US", { month: "short", day: "numeric", timeZone: "UTC" })} at ${at.toISOString().slice(11, 16)} UTC`;
}

/** The email's text: each line with its link under it, then why they get it, and the two ways to stop it. */
export function digestText(replies: Line[], closing: Line[], on: { replies: boolean; closing: boolean }, origin: string, token: string): string {
  const why = on.replies && on.closing ? "Replies and Closing soon are on" : on.replies ? "Replies is on" : "Closing soon is on";
  // Closing soon first, since it can't wait, then replies, at most DIGEST_LINES in all, and one line for the rest.
  const lines = [...closing, ...replies];
  const blocks = lines.slice(0, DIGEST_LINES).map((line) => `${line.text}\n${line.link}`);
  const more = lines.length - DIGEST_LINES;
  if (more > 0) blocks.push(`You have ${more} more ${more === 1 ? "update" : "updates"} on Steelman.\n${origin}/`);
  return [
    ...blocks,
    `You get this email because ${why} in Your account.`,
    `You can stop these emails here.\n${origin}/unsubscribe#${token}`,
    `You can change your email settings in Your account.\n${origin}/account`,
  ].join("\n\n").concat("\n");
}

/** The settings the daily email needs, from the job's environment, or the names of those missing. Never the values. */
export function digestFromEnv(env: Readonly<Record<string, string | undefined>>): DailyDigest | { missing: string[] } {
  const named = { APP_ORIGIN: env.APP_ORIGIN?.trim(), BETTER_AUTH_SECRET: env.BETTER_AUTH_SECRET?.trim(), RESEND_API_KEY: env.RESEND_API_KEY?.trim(), EMAIL_FROM: env.EMAIL_FROM?.trim() };
  const missing = Object.entries(named).filter(([, value]) => !value).map(([name]) => name);
  if (missing.length > 0) return { missing };
  return { sender: resendEmail({ apiKey: named.RESEND_API_KEY!, from: named.EMAIL_FROM! }), origin: named.APP_ORIGIN!, secret: named.BETTER_AUTH_SECRET! };
}
