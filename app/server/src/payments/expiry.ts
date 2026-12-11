// How long a purchase's credits last and can be refunded, and their expiry
// (K-04, M4d-5; plans/ai-buildout.md §7, "Expiry and refunds"). Credits last
// 12 months from the payment, and what is unused can be refunded for 14 days.
// What is unused comes from creditLots (lots.ts), over the person's ledger.
//
// The daily job calls expireCredits. For each paid purchase whose credits
// have expired, it locks the person's credit account (as every ledger write
// does, credits.ts), reads their ledger, and writes one 'expiry' row for what
// is left of that purchase, naming it. A purchase with nothing left gets no
// row. Migration 0027 lets a purchase have only one expiry row, and the check
// under the lock means a second run writes nothing.
//
// Whether credits should expire at all waits for the legal read
// (ai-buildout.md §13). Nothing can expire before December 2027.

import type { Kysely } from "kysely";
import type { Database, Db } from "../db/database.ts";
import { lockCredits } from "../credits.ts";
import type { Services, Trx } from "../write-path.ts";
import { creditLots } from "./lots.ts";
import type { LedgerRow, Lots } from "./lots.ts";

/** How many months a purchase's credits last from its payment. */
export const CREDITS_LAST_MONTHS = 12;
/** How many days after its payment a purchase's unused credits can be refunded. */
export const REFUND_DAYS = 14;
const DAY = 24 * 60 * 60_000;

/**
 * When the credits of a purchase paid at `paidAt` expire: the same moment 12 months later by the calendar, in UTC. A
 * February 29 becomes February 28. The webhook writes it when a payment arrives (M4d-4), and it is the one answer to
 * "12 months after the payment".
 */
export function creditsExpireAt(paidAt: Date): Date {
  const year = paidAt.getUTCFullYear() + CREDITS_LAST_MONTHS / 12;
  const month = paidAt.getUTCMonth();
  const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  const later = new Date(paidAt.getTime());
  later.setUTCFullYear(year, month, Math.min(paidAt.getUTCDate(), lastDay));
  return later;
}

/** Why a paid purchase's unused credits can't be refunded by the person (M4d-6), or null when they can. */
export type RefundRefusal = "disputed" | "too_late" | "nothing_unused";

/**
 * Why a paid purchase can't be refunded, or null: it is disputed (Stripe allows no refund while a dispute is open, and
 * the dispute already took its credits; `disputedAt` is when its open dispute was opened, or null when none is open), it was paid 14 days ago or more or its credits have expired, or nothing of it
 * is unused. The app's clock says when now is.
 */
export function refundRefusal(purchase: { paidAt: Date; unused: number; creditsExpireAt: Date | null; disputedAt: Date | null }, now: Date): RefundRefusal | null {
  if (purchase.disputedAt !== null) return "disputed";
  const recent = now.getTime() - purchase.paidAt.getTime() < REFUND_DAYS * DAY;
  const notExpired = purchase.creditsExpireAt === null || now < purchase.creditsExpireAt;
  if (!recent || !notExpired) return "too_late";
  if (purchase.unused <= 0) return "nothing_unused";
  return null;
}

/**
 * Whether a paid purchase's unused credits can still be refunded: it isn't disputed, it was paid within the last 14
 * days, its credits haven't expired, and some of it is unused.
 */
export function canStillRefund(purchase: { paidAt: Date; unused: number; creditsExpireAt: Date | null; disputedAt: Date | null }, now: Date): boolean {
  return refundRefusal(purchase, now) === null;
}

/** A person's ledger rows in ID order, as creditLots reads them. */
export async function ledgerRowsOf(db: Kysely<Database>, account: string): Promise<LedgerRow[]> {
  const rows = await db
    .selectFrom("credit_ledger")
    .select(["id", "amount", "reason", "refund_of", "purchase_id"])
    .where("account_id", "=", account)
    .orderBy("id", "asc")
    .execute();
  return rows.map((row) => ({ id: String(row.id), amount: row.amount, reason: row.reason, refundOf: row.refund_of === null ? null : String(row.refund_of), purchase: row.purchase_id }));
}

/** A person's credits by lot, read from their ledger. */
export async function lotsOf(db: Kysely<Database>, account: string): Promise<Lots> {
  return creditLots(await ledgerRowsOf(db, account));
}

/** Writes one expiry row for what is left of the purchase, under its buyer's lock, unless it has one or nothing is left. Answers whether it wrote one. */
async function expirePurchase(trx: Trx, purchase: { id: string; buyer: string }, now: Date): Promise<boolean> {
  await lockCredits(trx, purchase.buyer, now);
  const done = await trx.selectFrom("credit_ledger").select("id").where("purchase_id", "=", purchase.id).where("reason", "=", "expiry").executeTakeFirst();
  if (done) return false;
  const left = (await lotsOf(trx, purchase.buyer)).purchases.find((lot) => lot.purchase === purchase.id)?.left ?? 0;
  if (left === 0) return false;
  await trx.insertInto("credit_ledger").values({ account_id: purchase.buyer, amount: -left, reason: "expiry", purchase_id: purchase.id, at: now }).execute();
  return true;
}

/** Expires what is left of every paid purchase past its date, one transaction each, and answers how many got an expiry row. */
export async function expireCredits(services: { db: Db; clock: Services["clock"] }): Promise<number> {
  const { db, clock } = services;
  const now = clock.now();
  const due = await db
    .selectFrom("credit_purchase")
    .select(["id", "buyer"])
    .where("state", "=", "paid")
    .where("credits_expire_at", "<=", now)
    .where(({ not, exists, selectFrom }) =>
      not(exists(selectFrom("credit_ledger").select("credit_ledger.id").whereRef("credit_ledger.purchase_id", "=", "credit_purchase.id").where("credit_ledger.reason", "=", "expiry"))),
    )
    .orderBy("credits_expire_at")
    .orderBy("id")
    .execute();
  let expired = 0;
  for (const purchase of due) {
    if (await db.transaction().execute((trx) => expirePurchase(trx, purchase, clock.now()))) expired += 1;
  }
  return expired;
}
