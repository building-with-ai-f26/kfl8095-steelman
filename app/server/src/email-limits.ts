// The limits on the emails Steelman sends that nobody asked for themselves
// (M3e-3, L-07; plans/architecture.md §7, the rate limits table): invitations
// and, from M3e-6, the daily email. Both are counted in Postgres, in
// sign_in.sent_email beside the sign-in codes, with no schema change, because
// each email reaches a real inbox and Resend's free plan sends 100 a day.
//
// - Invitation emails to one address: 5 an hour, counted under a hash of
//   "invite " and the address, so invitations can never use up the address's
//   sign-in codes, which sign-in.ts counts under the hash of the address alone.
// - Invitation and daily emails across the service: 60 a day, under one fixed
//   key. That leaves 40 of Resend's 100 a day for sign-in and email-change
//   codes, which are never counted here.
//
// The daily clean-up already deletes these rows once they are 24 hours old
// (jobs/daily.ts), which is the budget's own window. Counting and adding
// happen under Postgres's advisory locks, so requests at any copy of the
// service take turns, as sign-in's own count does.

import { createHash } from "node:crypto";
import { sql } from "kysely";
import type { Clock } from "@steelman/shared";
import type { Db } from "./db/database.ts";
import { SENT_EMAIL_LOCK } from "./sign-in.ts";
import type { Trx } from "./write-path.ts";

/** Invitation emails one address may get in an hour: the sign-in email's number. */
export const INVITE_EMAILS_PER_ADDRESS = 5;
/** Invitation and daily emails the service sends in a day. */
export const DAILY_EMAILS = 60;
/** The one key the day's budget is counted under. A hash is 64 hex digits, so it can't be one. */
export const BUDGET_KEY = "daily-email-budget";

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

/** What taking an email from the limits answered: it may go, or which limit holds it. */
export type EmailTaken = "ok" | "address_limit" | "budget";

/**
 * Counts one invitation email to `address` (already in its one form) against both limits, or says which one holds it.
 * Nothing is counted when either holds it.
 */
export async function takeInviteEmail(db: Db, clock: Pick<Clock, "now">, address: string): Promise<EmailTaken> {
  const addressHash = createHash("sha256").update(`invite ${address}`).digest("hex");
  const now = clock.now();
  return db.transaction().execute(async (trx) => {
    // The address first, then the budget: every caller takes them in this order, so two can't wait on each other.
    await lock(trx, addressHash);
    if ((await sentSince(trx, addressHash, new Date(now.getTime() - HOUR))) >= INVITE_EMAILS_PER_ADDRESS) return "address_limit";
    if (!(await takeFromBudget(trx, now))) return "budget";
    await trx.insertInto("sign_in.sent_email").values({ address_hash: addressHash, sent_at: now }).execute();
    return "ok";
  });
}

/** Counts one daily email against the day's budget (M3e-6), or answers false when the budget is spent. */
export async function takeDailyEmail(db: Db, clock: Pick<Clock, "now">): Promise<boolean> {
  return db.transaction().execute((trx) => takeFromBudget(trx, clock.now()));
}

async function takeFromBudget(trx: Trx, now: Date): Promise<boolean> {
  await lock(trx, BUDGET_KEY);
  if ((await sentSince(trx, BUDGET_KEY, new Date(now.getTime() - DAY))) >= DAILY_EMAILS) return false;
  await trx.insertInto("sign_in.sent_email").values({ address_hash: BUDGET_KEY, sent_at: now }).execute();
  return true;
}

async function lock(trx: Trx, key: string): Promise<void> {
  await sql`select pg_advisory_xact_lock(${SENT_EMAIL_LOCK}, hashtext(${key}))`.execute(trx);
}

async function sentSince(trx: Trx, key: string, since: Date): Promise<number> {
  const { sent } = await trx
    .selectFrom("sign_in.sent_email")
    .select((eb) => eb.fn.countAll<string>().as("sent"))
    .where("address_hash", "=", key)
    .where("sent_at", ">", since)
    .executeTakeFirstOrThrow();
  return Number(sent);
}
