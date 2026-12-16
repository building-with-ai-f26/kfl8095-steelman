// The daily email: replies and closing soon (L-07, M3e-6; plans/build-plan.md,
// M3e). The daily Cloud Run job sends it after the clean-up (daily.ts). Each
// account with an email and a choice on gets at most one a day, the audit's
// digest, to stay inside Resend's free 100 a day:
//
// - Replies by other people to their comments since their last email
//   (account.digest_through; a day back the first time), on steelmen they can
//   still open, leaving out hidden and deleted replies and replies whose
//   wording or option is gone.
// - Steelmen they took part in (asked, wrote, voted, or commented, the
//   prototype's rule) that close within a day and aren't closed, each once.
//
// It quotes no comment text, because text in an inbox outlives Hide and
// deletion, and it names people by username only, never by email. A question a
// mail app could turn into a link is left out (mayBecomeLink). The service
// knows no reader's time zone, so a closing time is said in UTC. Each email
// counts against the day's budget (email-limits.ts); over it, the rest wait for
// the next run. What it logs is counts only.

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
/** Runs a little apart still count as a day apart, so a schedule that drifts doesn't skip a day. */
const AT_MOST_ONCE_IN = 23 * HOUR;

/** What the daily email needs: a sender, the site's address for its links, and the sign-in secret that seals the unsubscribe link. */
export interface DailyDigest {
  sender: Pick<EmailSender, "sendDigest">;
  origin: string;
  secret: string;
  /** Where its one line of counts goes. */
  log?: (line: string) => void;
}

/** How a run went, in counts only: emails sent, emails that wait for the next run's budget, and emails the sender refused. */
export interface DigestCounts {
  sent: number;
  waiting: number;
  failed: number;
}

interface Line {
  text: string;
  link: string;
}

export async function sendDigests({ db, clock }: { db: Db; clock: Pick<Clock, "now"> }, { sender, origin, secret, log }: DailyDigest): Promise<DigestCounts> {
  const now = clock.now();
  const counts: DigestCounts = { sent: 0, waiting: 0, failed: 0 };
  // An account this run sees for the first time starts a day back. From then on its mark moves only when an email goes,
  // so replies held over the day's budget wait for the next run rather than being lost.
  await db
    .updateTable("account")
    .set({ digest_through: new Date(now.getTime() - FIRST_LOOKS_BACK) })
    .where("digest_through", "is", null)
    .where("email", "is not", null)
    .where("deleted_at", "is", null)
    .execute();
  const accounts = await db
    .selectFrom("account")
    .select(["id", "email", "email_replies", "email_closing", "digest_through"])
    .where("email", "is not", null)
    .where("email_verified", "=", true)
    .where("deleted_at", "is", null)
    .where("suspended_at", "is", null)
    .where((eb) => eb.or([eb("email_replies", "=", true), eb("email_closing", "=", true)]))
    .where("digest_through", "<=", new Date(now.getTime() - AT_MOST_ONCE_IN))
    .orderBy("id")
    .execute();

  for (const account of accounts) {
    const replies = account.email_replies ? await repliesFor(db, account.id, account.digest_through!, now, origin) : [];
    const closing = account.email_closing ? await closingFor(db, account.id, account.digest_through!, now, origin) : [];
    if (replies.length === 0 && closing.length === 0) continue;
    if (!(await takeDailyEmail(db, clock))) {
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
      counts.failed++;
      continue;
    }
    await db.updateTable("account").set({ digest_through: now }).where("id", "=", account.id).execute();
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
    join account ra on ra.id = r.author_id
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
 * within a day of closing when their last email went was in that email, so it isn't said again. The first time, the
 * mark is a day and an hour back, which leaves out nothing still open.
 */
async function closingFor(db: Db, person: string, last: Date, now: Date, origin: string): Promise<Line[]> {
  const rows = await sql<{ id: string; question: string; closes_at: Date }>`
    select b.id, b.question, b.closes_at from board b
    where b.deleted_at is null and b.closed_at is null
      and b.closes_at > ${now} and b.closes_at <= ${new Date(now.getTime() + DAY)}
      and b.closes_at > ${new Date(last.getTime() + DAY)}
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
  const blocks = [...replies, ...closing].map((line) => `${line.text}\n${line.link}`);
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
