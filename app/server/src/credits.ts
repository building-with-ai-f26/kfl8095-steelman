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
// Nothing here locks an account row itself, but Postgres does. Moving a
// balance updates a credit account row that its transaction has updated
// already, to lock it, and then Postgres checks the row's foreign key again,
// which takes a key share of the account row. So Delete account holds that
// row FOR NO KEY UPDATE, which a key share doesn't wait for (account.ts).

import { createHmac } from "node:crypto";
import type { Kysely } from "kysely";
import { emailAddress } from "@steelman/shared";
import type { AccountCredits, CreditRow } from "@steelman/shared";
import type { Database, Db } from "./db/database.ts";
import type { Trx } from "./write-path.ts";

/**
 * The reasons a ledger row gives. A purchase adds a pack's credits, a reversal takes credits back for money returned at
 * Stripe, and an adjustment gives back what a reversal took (a dispute won). M4d-5 adds expiry.
 */
export type CreditReason = "grant" | "spend" | "refund" | "write_off" | "purchase" | "reversal" | "adjustment";

/**
 * How many free credits every account starts with, once (the builder's decision of December 17: "I think we should give
 * everyone like 25 credits by default on account creation."). Migration 0036 gave the accounts that were already there
 * the same number. A change here reaches only accounts that haven't had theirs.
 */
export const START_CREDITS = 25;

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

/**
 * Locks the person's credit account row, making it at zero first if they have none, and answers the balance. It tries
 * the lock first and makes the row only when there is none, so Delete account, whose role may not make one, can refund
 * a job's spend through refundSpend (M4c-2): a person with a spend always has the row.
 */
export async function lockCredits(trx: Trx, account: string, at: Date): Promise<number> {
  const lock = () => trx.updateTable("credit_account").set({ updated_at: at }).where("account_id", "=", account).returning("balance").executeTakeFirst();
  const held = await lock();
  if (held) return held.balance;
  await trx.insertInto("credit_account").values({ account_id: account, created_at: at, updated_at: at }).onConflict((c) => c.column("account_id").doNothing()).execute();
  return (await lock())!.balance;
}

/** Adds one ledger row; the database moves the balance in the same statement. */
async function addRow(
  trx: Trx,
  row: {
    account: string;
    amount: number;
    reason: CreditReason;
    causedBy: string | null;
    note: string | null;
    refundOf: string | null;
    job?: string | undefined;
    purchase?: string | undefined;
    at: Date;
  },
): Promise<string> {
  const added = await trx
    .insertInto("credit_ledger")
    // The job and the purchase are named only when there is one, so a row with none asks for no right to the column.
    .values({
      account_id: row.account,
      amount: row.amount,
      reason: row.reason,
      caused_by: row.causedBy,
      note: row.note,
      refund_of: row.refundOf,
      ...(row.job ? { job_id: row.job } : {}),
      ...(row.purchase ? { purchase_id: row.purchase } : {}),
      at: row.at,
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  return added.id;
}

/** Gives a person credits. `causedBy` is who gave them: the operator stand-in for a builder's grant (M4b-5). */
export async function grantCredits(trx: Trx, grant: { account: string; amount: number; causedBy: string | null; note?: string | null; at: Date }): Promise<Movement> {
  wholeAboveZero(grant.amount, "grant");
  const before = await lockCredits(trx, grant.account, grant.at);
  const entry = await addRow(trx, { account: grant.account, amount: grant.amount, reason: "grant", causedBy: grant.causedBy, note: grant.note ?? null, refundOf: null, at: grant.at });
  return { entry, balance: before + grant.amount };
}

/** Whether a ledger row is an account's starting credits: a grant its own person caused, by making the account (migration 0036). */
export function isStartGrant(row: { reason: string; account_id: string; caused_by: string | null }): boolean {
  return row.reason === "grant" && row.caused_by === row.account_id;
}

/**
 * How start_credit_address remembers an email address (K-04, M-07; migration 0041): HMAC-SHA-256 of the address in its
 * one form (trimmed, Unicode NFKC, lower case, as the account's unique index compares them), keyed with the service's
 * sign-in secret. Gmail's dots and +tags are left as they are, so those are different addresses here, as they are to
 * the account's index. Without the secret the hash can't be worked out, or checked against a guessed address. The
 * label keeps this use of the secret apart from Better Auth's signing of cookies.
 */
export function startCreditAddress(secret: string, email: string): string {
  return createHmac("sha256", secret).update(`steelman start credits\n${emailAddress(email)}`).digest("hex");
}

/** Remembers that an address has had its free credits, unless it is remembered already. The day is UTC's. */
async function rememberAddress(from: Kysely<Database>, hash: string, at: Date): Promise<boolean> {
  const added = await from
    .insertInto("start_credit_address")
    .values({ address_hash: hash, given_on: at.toISOString().slice(0, 10) })
    .onConflict((c) => c.column("address_hash").doNothing())
    .returning("address_hash")
    .executeTakeFirst();
  return added !== undefined;
}

/**
 * Gives an account its starting credits, unless it has had them, or its email address has had them under an account
 * that was deleted (the builder's decision of December 18: "Deleting and re-creating an account shouldn't give
 * more."). Sign-in calls it before each session is made and when one is renewed (sign-in.ts), and nobody can use an
 * account without a session, so a sign-up that stops halfway gets them at the next try. Calls at once take turns at
 * the credit account row, and the database refuses a second starting row (credit_ledger_one_start). A deleted or
 * suspended account gets none. The account row is locked first, as a deletion locks it.
 *
 * `secret` keys the address's hash (startCreditAddress). Sign-in always passes it. Without it, as the tests written
 * before December 18 call it, no address is remembered or checked. An account with no email, such as a test account,
 * gets its credits as before. An account that had its credits before migration 0041 has its address remembered here,
 * at its next session, so deleting it later doesn't free the address either.
 */
export async function giveStartCredits(db: Db, account: string, at: Date, secret?: string): Promise<void> {
  const given = (from: Kysely<Database>) =>
    from.selectFrom("credit_ledger").select("id").where("account_id", "=", account).where("caused_by", "=", account).where("reason", "=", "grant").executeTakeFirst();
  // A ledger row never goes away, so every sign-in after the first stops here, and at most adds the address's row.
  if (await given(db)) {
    if (secret === undefined) return;
    const email = (await db.selectFrom("account").select("email").where("id", "=", account).where("deleted_at", "is", null).executeTakeFirst())?.email;
    if (email) await rememberAddress(db, startCreditAddress(secret, email), at);
    return;
  }
  await db.transaction().execute(async (trx) => {
    const live = await trx
      .selectFrom("account")
      .select("email")
      .where("id", "=", account)
      .where("deleted_at", "is", null)
      .where("suspended_at", "is", null)
      .forShare()
      .executeTakeFirst();
    if (!live) return;
    await lockCredits(trx, account, at);
    if (await given(trx)) return;
    // The address had its credits before, under an account that was deleted: this one gets none. The account's own
    // calls take turns at its credit account row above, so only the first can find its address unremembered.
    if (secret !== undefined && live.email && !(await rememberAddress(trx, startCreditAddress(secret, live.email), at))) return;
    await grantCredits(trx, { account, amount: START_CREDITS, causedBy: account, at });
  });
}

/**
 * Takes the price from a person's credits, caused by that person, or refuses when their balance can't cover it. `job`
 * names the AI job the spend pays for (M4c-2).
 */
export async function spendCredits(trx: Trx, spend: { account: string; price: number; note?: string | null; job?: string; at: Date }): Promise<SpendResult> {
  wholeAboveZero(spend.price, "price");
  const before = await lockCredits(trx, spend.account, spend.at);
  if (before < spend.price) return { status: "short", balance: before };
  const entry = await addRow(trx, { account: spend.account, amount: -spend.price, reason: "spend", causedBy: spend.account, note: spend.note ?? null, refundOf: null, job: spend.job, at: spend.at });
  return { status: "spent", entry, balance: before - spend.price };
}

/** Gives a spend back, once. A second refund of the same spend does nothing and says so. `job` names the AI job it is for. */
export async function refundSpend(trx: Trx, refund: { spend: string; causedBy?: string | null; note?: string | null; job?: string; at: Date }): Promise<RefundResult> {
  // A ledger row never changes, so reading the spend before the lock is safe.
  const spend = await trx
    .selectFrom("credit_ledger")
    .select(["account_id", "amount"])
    .where("id", "=", refund.spend)
    .where("reason", "=", "spend")
    .executeTakeFirst();
  if (!spend) return { status: "not_a_spend" };
  const before = await lockCredits(trx, spend.account_id, refund.at);
  const done = await trx.selectFrom("credit_ledger").select("id").where("refund_of", "=", refund.spend).executeTakeFirst();
  if (done) return { status: "already_refunded", balance: before };
  const entry = await addRow(trx, {
    account: spend.account_id,
    amount: -spend.amount,
    reason: "refund",
    causedBy: refund.causedBy ?? null,
    note: refund.note ?? null,
    refundOf: refund.spend,
    job: refund.job,
    at: refund.at,
  });
  return { status: "refunded", entry, balance: before - spend.amount };
}

/**
 * Makes a job cost less than its spend took (K-04; the builder's decision of December 21), once: the whole spend comes
 * back, and a second spend, which names the job, takes the smaller price. A refund always gives back exactly what its
 * spend took (migration 0023), and it returns the credits to the grant or the purchase they came from (payments/lots.ts),
 * so the person keeps the credits they would have kept had the button shown the smaller price. The two rows only ever
 * leave the balance higher, so the second is added whatever the balance is, below zero after a chargeback included.
 * Throws when the spend was already given back, or the new price isn't smaller, so the caller's whole write rolls back.
 */
export async function chargeLess(trx: Trx, less: { spend: string; credits: number; note: string; job: string; at: Date }): Promise<Movement> {
  wholeAboveZero(less.credits, "price");
  const spend = await trx.selectFrom("credit_ledger").select(["account_id", "amount"]).where("id", "=", less.spend).where("reason", "=", "spend").executeTakeFirstOrThrow();
  if (less.credits >= -spend.amount) throw new Error("A job's smaller price must be less than its spend took");
  const back = await refundSpend(trx, { spend: less.spend, note: less.note, job: less.job, at: less.at });
  if (back.status !== "refunded") throw new Error("This job's spend was already given back");
  const entry = await addRow(trx, { account: spend.account_id, amount: -less.credits, reason: "spend", causedBy: spend.account_id, note: null, refundOf: null, job: less.job, at: less.at });
  return { entry, balance: back.balance - less.credits };
}

/**
 * Moves a purchase's credits (K-04, M4d-4): a `purchase` row adds a paid pack's credits, caused by the buyer; a
 * `reversal` takes credits back for money Stripe returned, and may leave the balance below zero; an `adjustment` gives
 * a reversal's credits back (a dispute won). Each row names its purchase. The caller holds the buyer's credit account
 * row already (lockCredits), in the transaction that also records why the credits moved.
 */
export async function movePurchaseCredits(
  trx: Trx,
  move: { account: string; purchase: string; reason: "purchase" | "reversal" | "adjustment"; credits: number; at: Date },
): Promise<string> {
  wholeAboveZero(move.credits, move.reason);
  return addRow(trx, {
    account: move.account,
    amount: move.reason === "reversal" ? -move.credits : move.credits,
    reason: move.reason,
    causedBy: move.reason === "purchase" ? move.account : null,
    note: null,
    refundOf: null,
    purchase: move.purchase,
    at: move.at,
  });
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
  // Written here, not through addRow, naming only the columns a write-off needs.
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
function asCreditRow(row: { id: string; account_id: string; caused_by: string | null; reason: string; amount: number; at: Date; note: string | null; kind?: string | null; purchase_id?: string | null }): CreditRow {
  return {
    id: String(row.id),
    reason: row.reason as CreditRow["reason"],
    amount: row.amount,
    at: row.at.toISOString(),
    // Only a refund's note is sent, since it says why the credits came back. A grant's is the builder's own.
    ...(row.reason === "refund" && row.note !== null ? { note: row.note } : {}),
    // The credits every account starts with, so the page says Steelman gave them and not the builder.
    ...(isStartGrant(row) ? { start: true as const } : {}),
    // The kind of the person's own AI job a spend or its refund was for (M4f-4), only when the row names a job. Only the
    // export joins it, since the account page's read sends no spend and no refund (Dec 16).
    ...(row.kind ? { kind: row.kind } : {}),
    // The person's own purchase a row moved credits for (M4d-13), so the account page's History can join them. Only the
    // account page's read selects it, so Download your data stays as it was.
    ...(row.purchase_id ? { purchase: row.purchase_id } : {}),
  };
}

/** The ledger reasons History leaves out (the builder's decision of Dec 16): AI use, and AI use given back. */
const AI_USE: readonly CreditReason[] = ["spend", "refund"];

/**
 * A person's own credits, for the account page's History (K-04, M4b-4): the balance and their ledger rows newest first,
 * a page at a time, starting before the row numbered `before` when it's given. Since Dec 16 History lists purchases,
 * refunds, and gifts, and no AI use, so the rows leave out each spend and each spend given back, and a page and `more`
 * count only the rows History shows; the balance still counts them, and Download your data still holds them
 * (exportCredits). Null when there's no such account, or it was deleted. The ledger's index on (account_id, id) finds the
 * person's rows, but a page may walk past many spend rows to find 50 to show, so a person with many AI uses and few
 * purchases or gifts makes a longer read.
 */
export async function readOwnCredits(db: Kysely<Database>, account: string, before: string | null): Promise<AccountCredits | null> {
  const person = await db.selectFrom("account").select("id").where("id", "=", account).where("deleted_at", "is", null).executeTakeFirst();
  if (!person) return null;
  let query = db
    .selectFrom("credit_ledger")
    .select(["id", "account_id", "caused_by", "reason", "amount", "at", "note", "purchase_id"])
    .where("account_id", "=", account)
    .where("reason", "not in", AI_USE);
  if (before !== null) query = query.where("id", "<", before);
  const rows = await query.orderBy("id", "desc").limit(CREDIT_PAGE + 1).execute();
  return { balance: await balanceOf(db, account), rows: rows.slice(0, CREDIT_PAGE).map(asCreditRow), more: rows.length > CREDIT_PAGE };
}

/**
 * Every one of a person's ledger rows, newest first, and their balance, for Download your data (M4b-4), AI use included.
 * A row for an AI job names the job's kind (the builder's decision of Dec 12), from a left join on the job's primary
 * key, so each ledger row stays one row.
 */
export async function exportCredits(db: Kysely<Database>, account: string): Promise<{ balance: number; rows: CreditRow[] }> {
  const rows = await db
    .selectFrom("credit_ledger")
    .leftJoin("ai_job", "ai_job.id", "credit_ledger.job_id")
    .select(["credit_ledger.id", "credit_ledger.account_id", "credit_ledger.caused_by", "credit_ledger.reason", "credit_ledger.amount", "credit_ledger.at", "credit_ledger.note", "ai_job.kind"])
    .where("credit_ledger.account_id", "=", account)
    .orderBy("credit_ledger.id", "desc")
    .execute();
  return { balance: await balanceOf(db, account), rows: rows.map(asCreditRow) };
}
