// A refund the person asks for, and refunds when an account is deleted
// (K-04, M4d-6; plans/ai-buildout.md §7, "Expiry and refunds", and decision
// record 008). The builder chose a Refund button (December 11), so this code
// moves money back to a buyer without the builder looking. What keeps it
// safe:
//
//   * Only the payment that was made. A refund names the purchase's own
//     PaymentIntent, so the money can only go back to the card that paid.
//   * Never more than was paid. The cents are the unused share of what was
//     paid, rounded down, and never more than the purchase's cents less what
//     its earlier refunds asked for or sent. Stripe itself refuses a refund
//     larger than what is still unrefunded on the payment.
//   * Never twice. One credit_refund row moves money once: its ID is the
//     request's idempotency key, so a request sent again makes the same
//     refund. A row is written only under the person's credit account lock,
//     after its credits are taken with a reversal row, so a second request
//     finds nothing unused.
//
// The steps of refundPurchase:
//
//   1. One transaction: lock the person's credit account, load the purchase
//      (theirs, paid, not disputed, within 14 days of the payment), work out
//      its unused credits with creditLots (lots.ts), and write a 'reversal'
//      ledger row for them and a credit_refund row that is 'asked'. Commit.
//      The credits are gone before the money moves.
//   2. Ask Stripe for the refund. Sent: the row records Stripe's ID and is
//      'sent'. Refused (Stripe answered and made nothing): the credits come
//      back once with one 'adjustment' row naming the purchase (returned_by),
//      the row is 'failed', and the alert line credit_refund_failed is
//      printed. While the purchase has an open dispute, the credits stay
//      taken instead, and they come back only if the dispute is won
//      (webhook.ts). No trustworthy answer (no answer, a timeout, a key in use):
//      Stripe may have made it, so the app looks for it by its metadata; if
//      it isn't there yet, the row stays 'asked' and is finished later.
//
// finishUnansweredRefunds finishes 'asked' rows more than a minute old: at
// the service's start, and for one person when they open their purchases.
// It first asks Stripe whether a refund carrying the row's ID exists. Found:
// it is recorded. None and the row is under a day old: it is sent again with
// the same key. None and older: Stripe may have forgotten the key (record
// 008), so it is never sent again; it is marked failed and its credits come
// back, with the alert. A row over a day old that can't be looked for at
// Stripe (the look fails) is left asked with its credits taken, and the alert
// line credit_refund_unanswered says so once each run. The daily job doesn't
// run it, since Stripe's key goes only to the service (ai-buildout.md §4).
//
// Stripe's refund.failed event for one of these refunds gives the credits
// back the same way, once (webhook.ts), and so does Stripe's event for a
// refund made in Stripe's dashboard that later fails. A refund for an erased
// account (Delete account) can't give credits back: it is marked failed, and
// the alert says so.
//
// "Disputed" means the purchase has an open dispute row (a credit_refund row
// whose state is 'open', which only a dispute's row ever is). The purchase's
// disputed_at stays as the record of when the first dispute opened, so a
// dispute that is won or lost no longer counts as disputed.
//
// The lock order is credits.ts's: the account row (FOR SHARE), then the
// credit account row, then refund rows.

import type { Kysely } from "kysely";
import type { IdSource } from "@steelman/shared";
import { lockCredits, movePurchaseCredits } from "../credits.ts";
import type { Database } from "../db/database.ts";
import type { Db } from "../db/database.ts";
import type { Services, Trx } from "../write-path.ts";
import { lotsOf, refundRefusal } from "./expiry.ts";
import type { RefundRefusal } from "./expiry.ts";
import type { Payments } from "./stripe.ts";
import type { RefundStarter, RefundState } from "./webhook.ts";

/** How many refunds one person may ask for in an hour, whatever became of them. */
export const HOURLY_REFUNDS = 10;
/** How old an asked refund is before it counts as unanswered, so a request still waiting for Stripe is left alone. */
export const UNANSWERED_AFTER_MS = 60_000;
/** How long an unanswered refund may be sent again with its key, which Stripe may forget after a day (record 008). */
export const SEND_AGAIN_WITHIN_MS = 24 * 60 * 60_000;
const HOUR = 60 * 60_000;

/** A refund's statuses at Stripe under which the money is going back. Any other (failed, canceled) means it isn't. */
const MONEY_GOING_BACK = new Set(["succeeded", "pending", "requires_action"]);

/**
 * The alert lines about refunds of credits, each read by its `event` (infra: ai_log alerts):
 *
 *   credit_refund_failed          a refund was marked failed, because Stripe refused it or reported it failed or
 *                                 canceled, or because Stripe still had no refund for it a day after it was asked.
 *   credit_refund_unanswered      a refund over a day old is still asked, because Stripe couldn't be asked about it.
 *   credit_refund_after_deletion  a payment arrived after its buyer's account was deleted, and all of it is refunded.
 */
export type RefundAlertEvent = "credit_refund_failed" | "credit_refund_unanswered" | "credit_refund_after_deletion";

/** An alert line about a refund: the refund row's ID, the reason, and a sentence. Never the person. */
export interface RefundAlert {
  event: RefundAlertEvent;
  refund: string;
  reason: string;
  message: string;
}
export type RefundAlertLog = (line: RefundAlert) => void;

/** Prints the alert as one JSON line, which Cloud Logging reads by its `event` (infra: ai_log alerts). */
export const printRefundAlert: RefundAlertLog = (line) => console.log(JSON.stringify({ severity: "WARNING", ...line }));

/** The reason given when Stripe holds no refund for an asked row a day after it was asked. */
export const NONE_AFTER_A_DAY = "unanswered_for_a_day";

/**
 * What became of a failed refund's credits: they went back to the buyer, they stayed taken because the buyer's account
 * was deleted, or they stay taken while the purchase's dispute is open.
 */
export type GaveBack = "returned" | "deleted" | "disputed";

/** The alert for a refund that was marked failed, saying why and what became of its credits. */
export function refundFailedAlert(refund: string, reason: string, gave: GaveBack): RefundAlert {
  const why =
    reason === NONE_AFTER_A_DAY
      ? `Stripe has no refund for ${refund} a day after Steelman asked for it, so Steelman marked the refund failed`
      : `Stripe refused or failed the refund ${refund} of credits (${reason}), so Steelman marked it failed`;
  const after: Record<GaveBack, string> = {
    returned: "its credits went back to the buyer",
    deleted: "its credits stayed taken because the buyer's account was deleted",
    disputed: "its credits stay taken while the purchase's dispute is open and come back only if Steelman wins the dispute",
  };
  return { event: "credit_refund_failed", refund, reason, message: `${why}, and ${after[gave]}.` };
}

/** The alert for a refund over a day old that is still asked because Stripe couldn't be asked about it. */
export function refundUnansweredAlert(refund: string, reason: string): RefundAlert {
  return {
    event: "credit_refund_unanswered",
    refund,
    reason,
    message: `Steelman couldn't ask Stripe about the refund ${refund} of credits (${reason}), which has waited more than a day, so the refund stays asked with its credits taken.`,
  };
}

/** The alert for a payment that arrived after its buyer's account was deleted, which is refunded in full. */
export function refundAfterDeletionAlert(refund: string): RefundAlert {
  return {
    event: "credit_refund_after_deletion",
    refund,
    reason: "account_deleted",
    message: `A payment arrived after its buyer's account was deleted, so Steelman kept none of its credits and asked Stripe to refund all of it as the refund ${refund}.`,
  };
}

/**
 * Which of these purchases have an open dispute: a credit_refund row whose state is 'open', which only a dispute's row
 * ever is (webhook.ts). Only the state and the purchase are read, which the deletion role may read too (0028).
 */
export async function withOpenDisputes(db: Kysely<Database>, purchases: string[]): Promise<Set<string>> {
  if (purchases.length === 0) return new Set();
  const rows = await db
    .selectFrom("credit_refund")
    .select("purchase_id")
    .where("purchase_id", "in", purchases)
    .where("state", "=", "open" satisfies RefundState)
    .execute();
  return new Set(rows.map((row) => row.purchase_id));
}

/** Stripe, and where the refund alert lines go. Without `refundAlerts`, each is printed as one JSON line. */
export interface RefundPayments {
  stripe: Payments;
  refundAlerts?: RefundAlertLog;
}

/**
 * A refund's cents: the unused share of what was paid, rounded down to a cent, and never more than the purchase's
 * cents less `alreadyAsked`, what its earlier refunds asked for or sent.
 */
export function refundCents(purchase: { credits: number; cents: number }, unused: number, alreadyAsked: number): number {
  return Math.max(0, Math.min(Math.floor((unused * purchase.cents) / purchase.credits), purchase.cents - alreadyAsked));
}

/** A refund row that was written: its ID, the credits it took, and the cents it asks for. */
interface Written {
  refund: string;
  credits: number;
  cents: number;
}

/**
 * Takes the unused credits of a purchase with one reversal row and writes an asked refund row for their share of the
 * cents. The caller holds the buyer's credit account row and has worked out `unused` under it. Answers null, writing
 * nothing, when the share comes to no cents.
 */
async function writeRefund(
  trx: Trx,
  ids: IdSource,
  purchase: { id: string; buyer: string; credits: number; cents: number },
  unused: number,
  startedBy: Extract<RefundStarter, "person" | "deletion">,
  now: Date,
): Promise<Written | null> {
  // What earlier refunds asked for or sent, whoever started them; a failed one sent nothing, and a dispute isn't one.
  const earlier = await trx.selectFrom("credit_refund").select(["cents", "state"]).where("purchase_id", "=", purchase.id).execute();
  const alreadyAsked = earlier.filter((row) => row.state === "asked" || row.state === "sent").reduce((sum, row) => sum + row.cents, 0);
  const cents = refundCents(purchase, unused, alreadyAsked);
  if (unused <= 0 || cents <= 0) return null;
  const taken = await movePurchaseCredits(trx, { account: purchase.buyer, purchase: purchase.id, reason: "reversal", credits: unused, at: now });
  const refund = ids.itemId();
  await trx
    .insertInto("credit_refund")
    .values({
      id: refund,
      purchase_id: purchase.id,
      credits: unused,
      cents,
      started_by: startedBy satisfies RefundStarter,
      state: "asked" satisfies RefundState,
      taken_by: taken,
      created_at: now,
      updated_at: now,
    })
    .execute();
  return { refund, credits: unused, cents };
}

/** A refund the person asked for, as the route answers it. */
export type RefundPurchaseResult =
  | { status: "refunded"; refund: string; credits: number; cents: number }
  | { status: "refused"; reason: "signed_out" | "not_found" | "not_paid" | RefundRefusal }
  | { status: "refused"; reason: "hourly_limit"; limit: number }
  /** Stripe refused, and the credits came back (`stripe_failed`); or Stripe didn't answer, and the refund is finished later (`stripe_unanswered`). */
  | { status: "failed"; reason: "stripe_failed" | "stripe_unanswered"; refund: string; credits: number };

/** Refunds what is unused of one of the person's own purchases, within 14 days of its payment. */
export async function refundPurchase(services: Services & { ids: IdSource }, payments: RefundPayments, request: { person: string; purchase: string }): Promise<RefundPurchaseResult> {
  const { db, clock, ids } = services;
  const written = await db.transaction().execute(async (trx): Promise<RefundPurchaseResult | (Written & { status: "written"; payment: string })> => {
    const now = clock.now();
    // A deleted or suspended account is no longer signed in, as everywhere else.
    const account = await trx.selectFrom("account").select("id").where("id", "=", request.person).where("deleted_at", "is", null).where("suspended_at", "is", null).forShare().executeTakeFirst();
    if (!account) return { status: "refused", reason: "signed_out" };
    await lockCredits(trx, request.person, now);
    const purchase = await trx
      .selectFrom("credit_purchase")
      .select(["id", "buyer", "credits", "cents", "state", "paid_at", "credits_expire_at", "disputed_at", "stripe_payment"])
      .where("id", "=", request.purchase)
      .where("buyer", "=", request.person)
      .executeTakeFirst();
    if (!purchase) return { status: "refused", reason: "not_found" };
    // Counted while the credit account row is held, so two requests at once can't both be the tenth.
    const lastHour = await trx
      .selectFrom("credit_refund")
      .innerJoin("credit_purchase", "credit_purchase.id", "credit_refund.purchase_id")
      .select((eb) => eb.fn.countAll<string>().as("n"))
      .where("credit_purchase.buyer", "=", request.person)
      .where("credit_refund.started_by", "=", "person" satisfies RefundStarter)
      .where("credit_refund.created_at", ">", new Date(now.getTime() - HOUR))
      .executeTakeFirstOrThrow();
    if (Number(lastHour.n) >= HOURLY_REFUNDS) return { status: "refused", reason: "hourly_limit", limit: HOURLY_REFUNDS };
    if (purchase.state !== "paid" || purchase.paid_at === null || purchase.stripe_payment === null) return { status: "refused", reason: "not_paid" };
    const unused = (await lotsOf(trx, request.person)).purchases.find((lot) => lot.purchase === purchase.id)?.left ?? 0;
    // Disputed only while a dispute is open; a dispute won or lost leaves disputed_at as the record of when.
    const disputedAt = (await withOpenDisputes(trx, [purchase.id])).has(purchase.id) ? (purchase.disputed_at ?? now) : null;
    const refusal = refundRefusal({ paidAt: purchase.paid_at, unused, creditsExpireAt: purchase.credits_expire_at, disputedAt }, now);
    if (refusal) return { status: "refused", reason: refusal };
    const made = await writeRefund(trx, ids, purchase, unused, "person", now);
    if (!made) return { status: "refused", reason: "nothing_unused" };
    return { status: "written", ...made, payment: purchase.stripe_payment };
  });
  if (written.status !== "written") return written;

  const { refund, credits, cents, payment } = written;
  const outcome = await sendRefund(services, payments, { refund, payment, cents });
  if (outcome === "sent") return { status: "refunded", refund, credits, cents };
  return { status: "failed", reason: outcome === "failed" ? "stripe_failed" : "stripe_unanswered", refund, credits };
}

/** What became of sending one refund: sent, failed (its credits came back where they could), or still unanswered. */
type SendOutcome = "sent" | "failed" | "unanswered";

/** Asks Stripe for an asked refund and records what it answered. The webhook uses it too, for a payment after a deletion. */
export async function sendRefund(services: Pick<Services, "db" | "clock">, payments: RefundPayments, request: { refund: string; payment: string; cents: number }): Promise<SendOutcome> {
  const answer = await payments.stripe.createRefund(request);
  if (answer.status === "sent") {
    await markSent(services, request.refund, answer.stripeRefund);
    return "sent";
  }
  if (answer.status === "failed") {
    await giveBack(services, payments, request.refund, answer.reason);
    return "failed";
  }
  // No answer that can be trusted: Stripe may have made it, so look before anything else.
  const found = await payments.stripe.findRefund({ refund: request.refund, payment: request.payment });
  if (found.status === "found") return recordFound(services, payments, request.refund, found);
  return "unanswered";
}

/** A refund Stripe holds for the row: recorded as sent, and when Stripe says it failed or was canceled, its credits come back. */
async function recordFound(services: Pick<Services, "db" | "clock">, payments: RefundPayments, refund: string, found: { stripeRefund: string; state: string }): Promise<SendOutcome> {
  await markSent(services, refund, found.stripeRefund);
  if (MONEY_GOING_BACK.has(found.state)) return "sent";
  await giveBack(services, payments, refund, found.state);
  return "failed";
}

/** Records Stripe's refund ID on an asked row and marks it sent. A row already sent or failed is left as it is. */
async function markSent({ db, clock }: Pick<Services, "db" | "clock">, refund: string, stripeRefund: string): Promise<void> {
  await db
    .updateTable("credit_refund")
    .set({ state: "sent" satisfies RefundState, stripe_refund: stripeRefund, updated_at: clock.now() })
    .where("id", "=", refund)
    .where("state", "=", "asked" satisfies RefundState)
    .where((eb) => eb.or([eb("stripe_refund", "is", null), eb("stripe_refund", "=", stripeRefund)]))
    .execute();
}

/**
 * Gives a failed refund's credits back once, inside the caller's transaction: one adjustment row naming the purchase,
 * recorded as the row's returned_by, and the row marked failed. Only an asked or sent refund of the person's, of a
 * deletion, or of Stripe's dashboard is given back, and only once: a failed one, or one with returned_by, is left
 * alone. The credits of an erased account stay taken. While the purchase has an open dispute, the credits stay taken
 * too, since the dispute may still return the money: they come back only if it is won (returnHeldRefunds). Answers
 * what became of the credits, or null when it changed nothing.
 */
export async function giveBackIn(trx: Trx, refund: string, now: Date): Promise<{ gave: GaveBack } | null> {
  const owner = await trx
    .selectFrom("credit_refund")
    .innerJoin("credit_purchase", "credit_purchase.id", "credit_refund.purchase_id")
    .innerJoin("account", "account.id", "credit_purchase.buyer")
    .select(["credit_purchase.buyer", "account.deleted_at"])
    .where("credit_refund.id", "=", refund)
    .executeTakeFirst();
  if (!owner) return null;
  await lockCredits(trx, owner.buyer, now);
  const row = await trx.selectFrom("credit_refund").select(["id", "purchase_id", "credits", "state", "started_by", "returned_by"]).where("id", "=", refund).forUpdate().executeTakeFirst();
  if (!row || row.returned_by !== null) return null;
  if (row.started_by !== "person" && row.started_by !== "deletion" && row.started_by !== "stripe") return null;
  if (row.state !== "asked" && row.state !== "sent") return null;
  const disputed = (await withOpenDisputes(trx, [row.purchase_id])).has(row.purchase_id);
  const gave: GaveBack = owner.deleted_at !== null ? "deleted" : disputed ? "disputed" : "returned";
  const returned =
    gave === "returned" && row.credits > 0 ? await movePurchaseCredits(trx, { account: owner.buyer, purchase: row.purchase_id, reason: "adjustment", credits: row.credits, at: now }) : null;
  await trx
    .updateTable("credit_refund")
    .set({ state: "failed" satisfies RefundState, updated_at: now, ...(returned ? { returned_by: returned } : {}) })
    .where("id", "=", row.id)
    .execute();
  return { gave };
}

/**
 * When a dispute is won, gives back once the credits of the purchase's refunds that failed while it was open: each
 * failed refund row that still holds its credits (no returned_by) gets one adjustment row naming the purchase. The
 * money stayed with Steelman and no refund went out, so the credits are the buyer's again. The caller holds the
 * buyer's credit account row, and nothing comes back to an erased account. Answers how many credits came back.
 */
export async function returnHeldRefunds(trx: Trx, purchase: { id: string; buyer: string }, now: Date): Promise<number> {
  const account = await trx.selectFrom("account").select("deleted_at").where("id", "=", purchase.buyer).executeTakeFirst();
  if (!account || account.deleted_at !== null) return 0;
  const held = await trx
    .selectFrom("credit_refund")
    .select(["id", "credits"])
    .where("purchase_id", "=", purchase.id)
    .where("started_by", "!=", "dispute" satisfies RefundStarter)
    .where("state", "=", "failed" satisfies RefundState)
    .where("returned_by", "is", null)
    .where("credits", ">", 0)
    .orderBy("created_at")
    .orderBy("id")
    .forUpdate()
    .execute();
  let returned = 0;
  for (const row of held) {
    const entry = await movePurchaseCredits(trx, { account: purchase.buyer, purchase: purchase.id, reason: "adjustment", credits: row.credits, at: now });
    await trx.updateTable("credit_refund").set({ returned_by: entry, updated_at: now }).where("id", "=", row.id).execute();
    returned += row.credits;
  }
  return returned;
}

/** Gives a failed refund's credits back in its own transaction, and prints the alert when it did. */
async function giveBack({ db, clock }: Pick<Services, "db" | "clock">, payments: RefundPayments, refund: string, reason: string): Promise<void> {
  const done = await db.transaction().execute((trx) => giveBackIn(trx, refund, clock.now()));
  if (done) (payments.refundAlerts ?? printRefundAlert)(refundFailedAlert(refund, reason, done.gave));
}

/** What finishing unanswered refunds did: recorded, sent again, failed, and left for later. */
export interface FinishedRefunds {
  recorded: number;
  sent: number;
  failed: number;
  left: number;
}

/**
 * Finishes asked refunds more than a minute old: all of them at the service's start, or one person's when they open
 * their purchases. Each is looked for at Stripe first. A failure to look leaves it for later, and for a row over a day
 * old it prints the alert credit_refund_unanswered, once each run, without giving anything back.
 */
export async function finishUnansweredRefunds(services: Pick<Services, "db" | "clock">, payments: RefundPayments, options: { person?: string } = {}): Promise<FinishedRefunds> {
  const { db, clock } = services;
  const now = clock.now();
  let query = db
    .selectFrom("credit_refund")
    .innerJoin("credit_purchase", "credit_purchase.id", "credit_refund.purchase_id")
    .select(["credit_refund.id", "credit_refund.cents", "credit_refund.stripe_refund", "credit_refund.created_at", "credit_purchase.stripe_payment"])
    .where("credit_refund.state", "=", "asked" satisfies RefundState)
    .where("credit_refund.created_at", "<=", new Date(now.getTime() - UNANSWERED_AFTER_MS));
  if (options.person !== undefined) query = query.where("credit_purchase.buyer", "=", options.person);
  const rows = await query.orderBy("credit_refund.created_at").orderBy("credit_refund.id").execute();

  const finished: FinishedRefunds = { recorded: 0, sent: 0, failed: 0, left: 0 };
  for (const row of rows) {
    if (row.stripe_payment === null) {
      finished.left += 1;
      continue;
    }
    // Stripe's event already named the refund (webhook.ts), so only its state is left to record.
    const found = row.stripe_refund !== null ? ({ status: "found", stripeRefund: row.stripe_refund, state: "succeeded" } as const) : await payments.stripe.findRefund({ refund: row.id, payment: row.stripe_payment });
    if (found.status === "found") {
      const outcome = await recordFound(services, payments, row.id, found);
      finished[outcome === "sent" ? "recorded" : "failed"] += 1;
    } else if (found.status === "failed") {
      // Stripe couldn't be asked. Nothing is known about the refund, so it stays asked with its credits taken.
      if (clock.now().getTime() - row.created_at.getTime() >= SEND_AGAIN_WITHIN_MS) (payments.refundAlerts ?? printRefundAlert)(refundUnansweredAlert(row.id, found.reason));
      finished.left += 1;
    } else if (clock.now().getTime() - row.created_at.getTime() < SEND_AGAIN_WITHIN_MS) {
      const outcome = await sendRefund(services, payments, { refund: row.id, payment: row.stripe_payment, cents: row.cents });
      finished[outcome === "unanswered" ? "left" : outcome] += 1;
    } else {
      // Over a day old, and Stripe holds no refund for it: it is never sent again.
      await giveBack(services, payments, row.id, NONE_AFTER_A_DAY);
      finished.failed += 1;
    }
  }
  return finished;
}

/**
 * Delete account's refunds (ai-buildout.md §7), in its transaction, as the deletion role, before the write-off: for
 * each of the person's paid purchases with no open dispute whose credits haven't expired, whatever its age, what is unused is
 * taken with a reversal row and an asked refund row is written, started by the deletion. The caller holds the
 * account row. Answers how many were written. The service sends them after the commit (sendDeletionRefunds).
 */
export async function refundsForDeletion(trx: Trx, ids: IdSource, person: string, now: Date): Promise<number> {
  const purchases = await trx
    .selectFrom("credit_purchase")
    .select(["id", "buyer", "credits", "cents", "credits_expire_at"])
    .where("buyer", "=", person)
    .where("state", "=", "paid")
    .orderBy("paid_at")
    .orderBy("id")
    .execute();
  // A dispute that was won or lost no longer stops a refund; only an open one does.
  const disputed = await withOpenDisputes(trx, purchases.map((purchase) => purchase.id));
  const live = purchases.filter((purchase) => !disputed.has(purchase.id) && (purchase.credits_expire_at === null || now < purchase.credits_expire_at));
  if (live.length === 0) return 0;
  // A paid purchase added credits, so its buyer has a credit account row, and the deletion role makes none.
  await lockCredits(trx, person, now);
  const lots = await lotsOf(trx, person);
  let written = 0;
  for (const purchase of live) {
    const unused = lots.purchases.find((lot) => lot.purchase === purchase.id)?.left ?? 0;
    if (unused > 0 && (await writeRefund(trx, ids, purchase, unused, "deletion", now))) written += 1;
  }
  return written;
}

/** After Delete account commits, sends the refunds it wrote for the person, as the app's role. */
export async function sendDeletionRefunds(services: Pick<Services, "db" | "clock">, payments: RefundPayments, person: string): Promise<void> {
  const rows = await askedRefundsOf(services.db, person, "deletion");
  for (const row of rows) await sendRefund(services, payments, row);
}

async function askedRefundsOf(db: Db, person: string, startedBy: RefundStarter): Promise<{ refund: string; payment: string; cents: number }[]> {
  const rows = await db
    .selectFrom("credit_refund")
    .innerJoin("credit_purchase", "credit_purchase.id", "credit_refund.purchase_id")
    .select(["credit_refund.id", "credit_refund.cents", "credit_purchase.stripe_payment"])
    .where("credit_purchase.buyer", "=", person)
    .where("credit_refund.started_by", "=", startedBy)
    .where("credit_refund.state", "=", "asked" satisfies RefundState)
    .orderBy("credit_refund.id")
    .execute();
  return rows.flatMap((row) => (row.stripe_payment === null ? [] : [{ refund: row.id, payment: row.stripe_payment, cents: row.cents }]));
}
