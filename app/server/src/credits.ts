// Each person's credits (K-04, M4b-3; plans/ai-buildout.md §4, "Data" and
// "Credits, step by step"): a credit account with a balance, and a ledger with
// one row for each time the balance moves (migration 0023).
//
// The database moves the balance itself: a trigger adds each new ledger row's
// amount to it, in the statement that adds the row. So the code here only
// adds rows, and never writes the balance.
//
// Each function takes a transaction, so a later caller (M4c's job start) can
// put a spend in the same transaction as the job it pays for, and the time
// from the app's clock. Each write first locks the person's credit account
// row, making it if needed, as a write locks a board's counter: two writes to
// one person's credits take turns, so two spends can't both take the last
// credits and two refunds can't both give one spend back.
//
// The lock order, so two transactions never wait on each other: the account
// row (when Delete account holds it) comes before the credit account row.
// Nothing here locks an account row, and nothing that holds a credit account
// row goes on to lock an account row.

import type { Kysely } from "kysely";
import type { AccountCredits, CreditRow } from "@steelman/shared";
import type { Database } from "./db/database.ts";
import type { Trx } from "./write-path.ts";

/** The reasons a ledger row gives. M4d adds purchase, reversal, expiry, and adjustment. */
export type CreditReason = "grant" | "spend" | "refund" | "write_off";

/** A ledger row that was added, by ID, and the balance after it. */
export interface Movement {
  entry: string;
  balance: number;
}

/** A spend went through, or the balance couldn't cover the price and nothing was written. */
export type SpendResult = ({ status: "spent" } & Movement) | { status: "short"; balance: number };

/** A refund went through, or the spend was already refunded, or the row named isn't a spend. */
export type RefundResult = ({ status: "refunded" } & Movement) | { status: "already_refunded"; balance: number } | { status: "not_a_spend" };

function wholeAboveZero(value: number, what: string): void {
  if (!Number.isInteger(value) || value < 1) throw new Error(`A ${what} must be a whole number of credits above zero, not ${value}`);
}

/** Locks the person's credit account row, making it at zero first if they have none, and answers the balance. */
async function lockAccount(trx: Trx, account: string, at: Date): Promise<number> {
  await trx.insertInto("credit_account").values({ account_id: account, created_at: at, updated_at: at }).onConflict((c) => c.column("account_id").doNothing()).execute();
  const row = await trx.updateTable("credit_account").set({ updated_at: at }).where("account_id", "=", account).returning("balance").executeTakeFirstOrThrow();
  return row.balance;
}

/** Adds one ledger row; the database moves the balance in the same statement. */
async function addRow(
  trx: Trx,
  row: { account: string; amount: number; reason: CreditReason; causedBy: string | null; note: string | null; refundOf: string | null; at: Date },
): Promise<string> {
  const added = await trx
    .insertInto("credit_ledger")
    .values({ account_id: row.account, amount: row.amount, reason: row.reason, caused_by: row.causedBy, note: row.note, refund_of: row.refundOf, at: row.at })
    .returning("id")
    .executeTakeFirstOrThrow();
  return added.id;
}

/** Gives a person credits. `causedBy` is who gave them: the operator stand-in for a builder's grant (M4b-5). */
export async function grantCredits(trx: Trx, grant: { account: string; amount: number; causedBy: string | null; note?: string | null; at: Date }): Promise<Movement> {
  wholeAboveZero(grant.amount, "grant");
  const before = await lockAccount(trx, grant.account, grant.at);
  const entry = await addRow(trx, { account: grant.account, amount: grant.amount, reason: "grant", causedBy: grant.causedBy, note: grant.note ?? null, refundOf: null, at: grant.at });
  return { entry, balance: before + grant.amount };
}

/** Takes the price from a person's credits, caused by that person, or refuses when their balance can't cover it. */
export async function spendCredits(trx: Trx, spend: { account: string; price: number; note?: string | null; at: Date }): Promise<SpendResult> {
  wholeAboveZero(spend.price, "price");
  const before = await lockAccount(trx, spend.account, spend.at);
  if (before < spend.price) return { status: "short", balance: before };
  const entry = await addRow(trx, { account: spend.account, amount: -spend.price, reason: "spend", causedBy: spend.account, note: spend.note ?? null, refundOf: null, at: spend.at });
  return { status: "spent", entry, balance: before - spend.price };
}

/** Gives a spend back, once. A second refund of the same spend does nothing and says so. */
export async function refundSpend(trx: Trx, refund: { spend: string; causedBy?: string | null; note?: string | null; at: Date }): Promise<RefundResult> {
  // A ledger row never changes, so reading the spend before the lock is safe.
  const spend = await trx
    .selectFrom("credit_ledger")
    .select(["account_id", "amount"])
    .where("id", "=", refund.spend)
    .where("reason", "=", "spend")
    .executeTakeFirst();
  if (!spend) return { status: "not_a_spend" };
  const before = await lockAccount(trx, spend.account_id, refund.at);
  const done = await trx.selectFrom("credit_ledger").select("id").where("refund_of", "=", refund.spend).executeTakeFirst();
  if (done) return { status: "already_refunded", balance: before };
  const entry = await addRow(trx, {
    account: spend.account_id,
    amount: -spend.amount,
    reason: "refund",
    causedBy: refund.causedBy ?? null,
    note: refund.note ?? null,
    refundOf: refund.spend,
    at: refund.at,
  });
  return { status: "refunded", entry, balance: before - spend.amount };
}

/** A person's balance, or zero when their credits have never moved. It reads and locks nothing. */
export async function balanceOf(db: Kysely<Database>, account: string): Promise<number> {
  const row = await db.selectFrom("credit_account").select("balance").where("account_id", "=", account).executeTakeFirst();
  return row?.balance ?? 0;
}

/**
 * Writes off what is left of a person's credits with one ledger row, for Delete account (ai-buildout.md §4, "Deleting
 * an account"), which holds their account row already. It makes no credit account, so a person whose credits never
 * moved gets no row, and neither does one whose balance is already zero. The row names nobody as its cause.
 */
export async function writeOffCredits(trx: Trx, account: string, at: Date): Promise<Movement | null> {
  const locked = await trx.updateTable("credit_account").set({ updated_at: at }).where("account_id", "=", account).returning("balance").executeTakeFirst();
  if (!locked || locked.balance === 0) return null;
  // Written here, not through addRow, because the deletion role may not name a refund_of at all.
  const added = await trx
    .insertInto("credit_ledger")
    .values({ account_id: account, amount: -locked.balance, reason: "write_off" satisfies CreditReason, at })
    .returning("id")
    .executeTakeFirstOrThrow();
  return { entry: added.id, balance: 0 };
}

/** How many of a person's ledger rows the account page reads at once (M4b-4). */
export const CREDIT_PAGE = 50;

/** A ledger row as its person reads it: what happened, by how much, and when, naming no one. */
function asCreditRow(row: { id: string; reason: string; amount: number; at: Date; note: string | null }): CreditRow {
  return {
    id: String(row.id),
    reason: row.reason as CreditRow["reason"],
    amount: row.amount,
    at: row.at.toISOString(),
    // Only a refund's note is sent, since it says why the credits came back. A grant's is the builder's own.
    ...(row.reason === "refund" && row.note !== null ? { note: row.note } : {}),
  };
}

/**
 * A person's own credits, for the account page (K-04, M4b-4): the balance and their ledger rows newest first, a page at
 * a time, starting before the row numbered `before` when it's given. Null when there's no such account, or it was
 * deleted. The ledger's index on (account_id, id) keeps each page a short read.
 */
export async function readOwnCredits(db: Kysely<Database>, account: string, before: string | null): Promise<AccountCredits | null> {
  const person = await db.selectFrom("account").select("id").where("id", "=", account).where("deleted_at", "is", null).executeTakeFirst();
  if (!person) return null;
  let query = db.selectFrom("credit_ledger").select(["id", "reason", "amount", "at", "note"]).where("account_id", "=", account);
  if (before !== null) query = query.where("id", "<", before);
  const rows = await query.orderBy("id", "desc").limit(CREDIT_PAGE + 1).execute();
  return { balance: await balanceOf(db, account), rows: rows.slice(0, CREDIT_PAGE).map(asCreditRow), more: rows.length > CREDIT_PAGE };
}

/** Every one of a person's ledger rows, newest first, and their balance, for Download your data (M4b-4). */
export async function exportCredits(db: Kysely<Database>, account: string): Promise<{ balance: number; rows: CreditRow[] }> {
  const rows = await db.selectFrom("credit_ledger").select(["id", "reason", "amount", "at", "note"]).where("account_id", "=", account).orderBy("id", "desc").execute();
  return { balance: await balanceOf(db, account), rows: rows.map(asCreditRow) };
}
