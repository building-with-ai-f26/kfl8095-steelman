// Stripe's webhook (K-04, M4d-4; plans/ai-buildout.md §4, "Credits, step by
// step", and decision record 008). POST /api/stripe/webhook hands each
// delivery here with the body's exact bytes and its Stripe-Signature header.
//
//   check     payments/stripe.ts checks the signature with Stripe's library,
//             against the app's clock, with Stripe's 300 seconds of
//             tolerance. A bad or old signature is refused with 400 and the
//             alert line stripe_webhook_refused. An unchecked body is never
//             read, so that alert names no event.
//   payment   checkout.session.completed and
//             checkout.session.async_payment_succeeded, paid, for the
//             session the purchase was given, for the cents and currency it
//             was written with, in the mode the key is for: the purchase is
//             marked paid and its credits added with one `purchase` row. It
//             counts as paid from when Stripe made the event (its `created`,
//             inside the signed body), or the app's clock when that is
//             earlier, so a webhook that came late stretches neither the 14
//             days of refunds nor the 12 months of expiry. A payment for an
//             account that was deleted adds its credits and takes them back
//             at once, writes a refund of all of it started by the deletion,
//             sends it after the commit, and prints the alert line
//             credit_refund_after_deletion.
//   expiry    checkout.session.expired marks a started purchase expired.
//   refund    refund.created and refund.updated, for a refund the app
//             didn't start: a `reversal` row takes the same share of the
//             purchase's credits as the refund's cents are of its cents,
//             rounded up, and never more than is left of the purchase. The
//             Refund events are the one source of truth for refunds,
//             because each names one refund by its ID and its own amount,
//             so a refund is counted once however often it is sent.
//             charge.refunded gives only the charge's running total, and the
//             app doesn't listen for it. A refund whose metadata names one
//             of the app's own refund rows (M4d-6) only records Stripe's ID
//             on that row, since its credits were taken when it was asked.
//             refund.failed, or an update to failed or canceled, for one of
//             the app's own refunds, or for one made in Stripe's dashboard
//             that took credits, gives its credits back once (refunds.ts)
//             and prints the alert line credit_refund_failed. While the
//             purchase has an open dispute, the credits stay taken instead.
//   dispute   charge.dispute.created takes back what is left of the
//             purchase's credits and marks it disputed.
//             charge.dispute.closed with the status won gives them back with
//             one `adjustment` row, and gives back too the credits of any
//             refund that failed while the dispute was open. An inquiry (a
//             bank's question before a dispute) opens the same way, and
//             closing as warning_closed, with no dispute, counts as won. A
//             refund made in Stripe's dashboard while either was open took
//             no credits, since none were left, so it takes its share then
//             (takeLateShares). Closed lost, the dispute's row is marked
//             lost and nothing comes back. A dispute lost after it closed as
//             an inquiry changes nothing and prints the alert. Any other
//             closing changes nothing.
//
// Each change is one transaction that first locks the buyer's credit account
// row, as every write to credits does (credits.ts), and writes the event's
// row with it. Under that lock it looks again at what is already written: an
// event seen before, a purchase already paid, a refund or a dispute already
// recorded. So five deliveries of one event at once add the credits once. A
// balance may go below zero, and a spend is then refused (credits.ts).
//
// What is answered. Any event that is checked answers 200, whether it
// changed something or not, because Stripe would only send it again. An
// event that doesn't match its purchase (an unknown purchase, another
// session, the amount, the currency, or the mode) also prints the alert. An
// event for a payment the app hasn't seen paid yet answers 503, so Stripe
// sends it again later: for up to three days in live mode, and only three
// times over a few hours in test mode. That lasts only while the event is
// under a day old by its own `created` time: after that it answers 200 and
// prints the alert, so an event for another product or environment stops
// coming. The route answers 503 too when the database can't be reached.
//
// The lock order is credits.ts's: the account row (FOR SHARE, only for a
// payment, so a payment and Delete account take turns), then the credit
// account row, then the purchase and its refunds.

import type { IdSource } from "@steelman/shared";
import { lockCredits, movePurchaseCredits } from "../credits.ts";
import { creditsExpireAt } from "./expiry.ts";
import { giveBackIn, printRefundAlert, refundAfterDeletionAlert, refundFailedAlert, returnHeldRefunds, sendRefund } from "./refunds.ts";
import type { RefundAlertLog } from "./refunds.ts";
import type { Services, Trx } from "../write-path.ts";
import type { Payments, StripeEvent } from "./stripe.ts";

export const STRIPE_WEBHOOK_PATH = "/api/stripe/webhook";

/**
 * The most bytes one delivery may send. Stripe's pages state no largest event that was found, and a Checkout session's
 * event is a few kilobytes, so 512 KiB leaves room without letting a stranger send the default megabyte.
 */
export const WEBHOOK_BODY_MOST = 512 * 1024;

/** The key in a refund's metadata at Stripe that names the app's own refund row (M4d-6 sets it). */
export const REFUND_METADATA_KEY = "credit_refund";

/** The events the app reads. The builder chooses these in Stripe; any other kind answers 200 and changes nothing. */
export const WEBHOOK_EVENTS = [
  "checkout.session.completed",
  "checkout.session.async_payment_succeeded",
  "checkout.session.expired",
  "refund.created",
  "refund.updated",
  "refund.failed",
  "charge.dispute.created",
  "charge.dispute.closed",
] as const;
type HandledType = (typeof WEBHOOK_EVENTS)[number];

/** Who started a refund: the person (M4d-6), Stripe's dashboard or Stripe itself, a dispute, or Delete account (M4d-6). */
export type RefundStarter = "person" | "stripe" | "dispute" | "deletion";
/**
 * A refund's state: asked (the app wrote it and Stripe hasn't answered; M4d-6), sent, or failed (its credits came
 * back, or stay taken for an erased account or an open dispute). A dispute's: open, won (its credits came back), or
 * lost. Only a dispute's row is ever open.
 */
export type RefundState = "asked" | "sent" | "failed" | "open" | "won" | "lost";

/** A refund's statuses at Stripe under which the money is going back, so the credits go too. */
const MONEY_GOING_BACK = new Set(["succeeded", "pending", "requires_action"]);

/** How long after Stripe made an event the app keeps asking Stripe to send it again (503) for a payment it doesn't know. */
export const RETRY_FOR_MS = 24 * 60 * 60_000;

/** The alert line: the event's ID and type when its signature checked out, and the reason. Never the body. */
export interface WebhookAlert {
  event: "stripe_webhook_refused";
  stripeEvent: string | null;
  stripeType: string | null;
  reason: string;
}
export type WebhookAlertLog = (line: WebhookAlert) => void;

/** Prints the alert as one JSON line, which Cloud Logging reads by its `event` (infra: ai_log alerts). */
export const printWebhookAlert: WebhookAlertLog = (line) =>
  console.log(JSON.stringify({ severity: "WARNING", message: "Steelman refused an event sent to Stripe's webhook.", ...line }));

/** What a delivery is answered: 200 when it is taken, 400 when its signature fails, and 503 to have Stripe send it again. */
export type WebhookAnswer = { status: 200 } | { status: 400 } | { status: 503; reason: string };

/** What handling one event came to. */
export type Outcome = { kind: "done" } | { kind: "nothing" } | { kind: "mismatch"; reason: string } | { kind: "retry"; reason: string };
const DONE: Outcome = { kind: "done" };
const NOTHING: Outcome = { kind: "nothing" };
const mismatch = (reason: string): Outcome => ({ kind: "mismatch", reason });
const retry = (reason: string): Outcome => ({ kind: "retry", reason });

/**
 * What the webhook is handed: the database, the clock, where IDs come from, Stripe, and where alert lines go. Without
 * `refundAlert`, the refund alert is printed as one JSON line.
 */
export type WebhookServices = Services & { ids: IdSource; stripe: Payments; alert: WebhookAlertLog; refundAlert?: RefundAlertLog };

/**
 * Takes one delivery: checks it, handles its event, and says what to answer. A database that fails throws, and the
 * route answers 503.
 */
export async function receiveStripeEvent(services: WebhookServices, delivery: { body: Uint8Array; signature: string | undefined }): Promise<WebhookAnswer> {
  const checked = services.stripe.verifyEvent(delivery.body, delivery.signature, services.clock.now().getTime());
  if (checked.status === "refused") {
    services.alert({ event: "stripe_webhook_refused", stripeEvent: null, stripeType: null, reason: checked.reason });
    return { status: 400 };
  }
  const event = checked.event;
  if (!(WEBHOOK_EVENTS as readonly string[]).includes(event.type)) return { status: 200 };
  let outcome = event.livemode !== (services.stripe.mode === "live") ? mismatch("wrong_mode") : await handle(services, event, event.type as HandledType);
  // Sent again only while the event is under a day old: after that it is for a payment the app will never know.
  if (outcome.kind === "retry" && event.created !== null && services.clock.now().getTime() - event.created * 1000 >= RETRY_FOR_MS) outcome = mismatch(`${outcome.reason}_after_a_day`);
  if (outcome.kind === "mismatch") services.alert({ event: "stripe_webhook_refused", stripeEvent: event.id, stripeType: event.type, reason: outcome.reason });
  if (outcome.kind === "retry") return { status: 503, reason: outcome.reason };
  return { status: 200 };
}

/** When a payment counts from: when Stripe made its event, or `now` when that is later or unknown. Never a time in the future. */
export function paidAtOf(event: Pick<StripeEvent, "created">, now: Date): Date {
  if (event.created === null) return now;
  const made = event.created * 1000;
  return made < now.getTime() ? new Date(made) : now;
}

function handle(services: WebhookServices, event: StripeEvent, type: HandledType): Promise<Outcome> {
  switch (type) {
    case "checkout.session.completed":
    case "checkout.session.async_payment_succeeded":
      return payment(services, event);
    case "checkout.session.expired":
      return expiry(services, event);
    case "refund.created":
    case "refund.updated":
    case "refund.failed":
      return refund(services, event);
    case "charge.dispute.created":
      return disputeOpened(services, event);
    case "charge.dispute.closed":
      return disputeClosed(services, event);
  }
}

/** A non-empty string, or null. */
const text = (value: unknown): string | null => (typeof value === "string" && value !== "" ? value : null);
/** A whole number of cents above zero, or null. */
const cents = (value: unknown): number | null => (typeof value === "number" && Number.isInteger(value) && value > 0 ? value : null);

type PurchaseRow = { id: string; buyer: string; credits: number; cents: number; state: string; stripe_session: string | null };
const PURCHASE_COLUMNS = ["id", "buyer", "credits", "cents", "state", "stripe_session"] as const;

/** Whether this event changed something here before. */
async function seen(trx: Trx, event: StripeEvent): Promise<boolean> {
  return (await trx.selectFrom("stripe_event").select("id").where("id", "=", event.id).executeTakeFirst()) !== undefined;
}
const recordEvent = (trx: Trx, event: StripeEvent, at: Date) => trx.insertInto("stripe_event").values({ id: event.id, type: event.type, received_at: at }).execute();

/**
 * A paid Checkout session: the purchase is marked paid and its credits added, once. For an account that was deleted,
 * the credits are added and taken back in the same transaction, a refund of all of it is written, and it is sent after
 * the commit.
 */
function payment(services: WebhookServices, event: StripeEvent): Promise<Outcome> {
  return sessionPaid(services, event.object, (now) => paidAtOf(event, now), event);
}

/**
 * Records a session Stripe says is paid, from its event, or from asking Stripe when the event never came (recover.ts,
 * with no event). `paidAtFrom` says when the payment counts from.
 */
export async function sessionPaid(services: WebhookServices, session: Record<string, unknown>, paidAtFrom: (now: Date) => Date, event: StripeEvent | null): Promise<Outcome> {
  const { db, clock, ids } = services;
  const reference = text(session.client_reference_id);
  const found = reference ? await db.selectFrom("credit_purchase").select(PURCHASE_COLUMNS).where("id", "=", reference).executeTakeFirst() : undefined;
  if (!found) return mismatch("unknown_purchase");
  if (found.stripe_session !== null && found.stripe_session !== session.id) return mismatch("wrong_session");
  if (session.amount_total !== found.cents) return mismatch("wrong_amount");
  if (session.currency !== "usd") return mismatch("wrong_currency");
  // Only a delayed payment method completes unpaid. Its later payment-succeeded event is paid.
  if (session.payment_status !== "paid") return NOTHING;
  const paymentId = text(session.payment_intent);
  if (!paymentId) return mismatch("no_payment");

  const done = await db.transaction().execute(async (trx): Promise<Outcome | { kind: "refund"; refund: string; cents: number }> => {
    const now = clock.now();
    // The account first, as Delete account locks it: a deletion and a payment take turns, so the deletion either sees
    // the purchase paid and writes its credits off, or this sees the account deleted.
    const account = await trx.selectFrom("account").select("deleted_at").where("id", "=", found.buyer).forShare().executeTakeFirstOrThrow();
    await lockCredits(trx, found.buyer, now);
    if (event && (await seen(trx, event))) return NOTHING;
    const purchase = await trx.selectFrom("credit_purchase").select(PURCHASE_COLUMNS).where("id", "=", found.id).executeTakeFirstOrThrow();
    // Paid already, by another delivery or the other payment event. An expired session can't be paid, but if Stripe
    // says the money came, the credits come too.
    if (purchase.state === "paid") return NOTHING;
    const paidAt = paidAtFrom(now);
    await trx
      .updateTable("credit_purchase")
      .set({ state: "paid", stripe_payment: paymentId, paid_at: paidAt, credits_expire_at: creditsExpireAt(paidAt), ...(purchase.stripe_session === null ? { stripe_session: String(session.id) } : {}) })
      .where("id", "=", purchase.id)
      .execute();
    await movePurchaseCredits(trx, { account: purchase.buyer, purchase: purchase.id, reason: "purchase", credits: purchase.credits, at: now });
    if (event) await recordEvent(trx, event, now);
    if (account.deleted_at === null) return DONE;
    // The account was deleted before the money came. Its credits are taken back at once, so the ledger shows the
    // purchase and its reversal and nothing is left to spend, and all of it is refunded, since the app keeps no
    // money for an account that no longer exists.
    const taken = await movePurchaseCredits(trx, { account: purchase.buyer, purchase: purchase.id, reason: "reversal", credits: purchase.credits, at: now });
    const refund = ids.itemId();
    await trx
      .insertInto("credit_refund")
      .values({
        id: refund,
        purchase_id: purchase.id,
        credits: purchase.credits,
        cents: purchase.cents,
        started_by: "deletion" satisfies RefundStarter,
        state: "asked" satisfies RefundState,
        taken_by: taken,
        created_at: now,
        updated_at: now,
      })
      .execute();
    return { kind: "refund", refund, cents: purchase.cents };
  });
  if (done.kind !== "refund") return done;
  const alerts = services.refundAlert ?? printRefundAlert;
  alerts(refundAfterDeletionAlert(done.refund));
  // After the commit, as a person's own refunds are sent. One that isn't answered is finished at the next start.
  await sendRefund({ db, clock }, { stripe: services.stripe, refundAlerts: alerts }, { refund: done.refund, payment: paymentId, cents: done.cents });
  return DONE;
}

/** A Checkout session that lapsed unpaid: a started purchase is marked expired. */
async function expiry({ db, clock }: WebhookServices, event: StripeEvent): Promise<Outcome> {
  const reference = text(event.object.client_reference_id);
  const found = reference ? await db.selectFrom("credit_purchase").select(PURCHASE_COLUMNS).where("id", "=", reference).executeTakeFirst() : undefined;
  if (!found) return mismatch("unknown_purchase");
  if (found.stripe_session !== null && found.stripe_session !== event.object.id) return mismatch("wrong_session");
  return db.transaction().execute(async (trx) => {
    const now = clock.now();
    if (await seen(trx, event)) return NOTHING;
    const moved = await trx.updateTable("credit_purchase").set({ state: "expired", expired_at: now }).where("id", "=", found.id).where("state", "=", "started").executeTakeFirst();
    if (moved.numUpdatedRows === 0n) return NOTHING;
    await recordEvent(trx, event, now);
    return DONE;
  });
}

/** The paid purchase a refund or a dispute is for, by its payment, asking Stripe for the charge's payment when only the charge is named. */
async function purchaseOfPayment({ db, stripe }: WebhookServices, object: Record<string, unknown>): Promise<PurchaseRow | Outcome> {
  let paymentId = text(object.payment_intent);
  if (!paymentId) {
    const charge = text(object.charge);
    if (!charge) return mismatch("no_payment");
    const answer = await stripe.paymentOfCharge(charge);
    if (answer.status === "failed") return retry("charge_unknown");
    if (!answer.payment) return mismatch("no_payment");
    paymentId = answer.payment;
  }
  const purchase = await db.selectFrom("credit_purchase").select(PURCHASE_COLUMNS).where("stripe_payment", "=", paymentId).executeTakeFirst();
  // A payment the app hasn't seen paid yet: its event may still be on its way.
  return purchase ?? retry("payment_not_seen");
}
const isOutcome = (value: PurchaseRow | Outcome): value is Outcome => "kind" in value;

/**
 * The credits already gone from a purchase that money at Stripe can't take again: those taken back by its refunds and
 * disputes and not given back (the person's own, asked or sent, a refund that failed while a dispute was open, and a
 * dispute open or lost), and by its expiry. The caller holds the buyer's credit account row.
 *
 * Spent credits are not counted here, on purpose. A refund or a dispute returns money for them too, so it takes them
 * back as a debt, which is why this is not creditLots (lots.ts), whose answer is what is left unspent.
 */
export async function creditsTakenBack(trx: Trx, purchase: string): Promise<number> {
  // A row's credits are gone until a row gives them back (returned_by): a refund that failed, or a dispute won.
  const rows = await trx.selectFrom("credit_refund").select(["credits", "returned_by"]).where("purchase_id", "=", purchase).execute();
  const taken = rows.filter((row) => row.returned_by === null).reduce((sum, row) => sum + row.credits, 0);
  const expired = await trx.selectFrom("credit_ledger").select("amount").where("purchase_id", "=", purchase).where("reason", "=", "expiry").executeTakeFirst();
  return taken + (expired ? -expired.amount : 0);
}

/** A refund's share of a purchase's credits: the same share as of its cents, rounded up, and never more than `left`. */
export function creditsForRefund(purchase: { credits: number; cents: number }, refundCents: number, left: number): number {
  return Math.max(0, Math.min(left, Math.ceil((purchase.credits * refundCents) / purchase.cents)));
}

/** A refund at Stripe: the app's own is only matched, and one the app didn't start takes its share of the credits. */
async function refund(services: WebhookServices, event: StripeEvent): Promise<Outcome> {
  const { db, clock, ids } = services;
  const object = event.object;
  const refundId = text(object.id);
  const amount = cents(object.amount);
  if (!refundId || amount === null) return mismatch("invalid_refund");
  const metadata = object.metadata;
  const own = typeof metadata === "object" && metadata !== null ? text((metadata as Record<string, unknown>)[REFUND_METADATA_KEY]) : null;

  if (own) {
    // The app's own refund (M4d-6): its credits were taken when it was asked, so it takes nothing here. A refund Stripe
    // says failed or was canceled gives them back once, and a repeat finds the row failed and changes nothing.
    const status = String(object.status);
    if (event.type === "refund.failed" || status === "failed" || status === "canceled") {
      const reason = text(object.failure_reason) ?? status;
      const gave = await db.transaction().execute(async (trx) => {
        const row = await trx.selectFrom("credit_refund").select(["id", "stripe_refund"]).where("id", "=", own).executeTakeFirst();
        if (!row) return mismatch("unknown_refund");
        if (row.stripe_refund !== null && row.stripe_refund !== refundId) return mismatch("wrong_refund");
        const now = clock.now();
        const done = await giveBackIn(trx, row.id, now);
        if (row.stripe_refund === null) await trx.updateTable("credit_refund").set({ stripe_refund: refundId, updated_at: now }).where("id", "=", row.id).execute();
        if (!(await seen(trx, event))) await recordEvent(trx, event, now);
        return done;
      });
      if (gave === null) return NOTHING;
      if ("kind" in gave) return gave;
      (services.refundAlert ?? printRefundAlert)(refundFailedAlert(own, reason, gave.gave));
      return DONE;
    }
    return db.transaction().execute(async (trx) => {
      const row = await trx.selectFrom("credit_refund").select(["id", "stripe_refund", "state"]).where("id", "=", own).forUpdate().executeTakeFirst();
      if (!row) return mismatch("unknown_refund");
      if (row.stripe_refund === refundId) return NOTHING;
      if (row.stripe_refund !== null) return mismatch("wrong_refund");
      // A refund the app marked failed and gave back, which Stripe now says it made: the builder looks.
      if (row.state === "failed" && MONEY_GOING_BACK.has(status)) return mismatch("refund_made_after_failure");
      const now = clock.now();
      await trx.updateTable("credit_refund").set({ stripe_refund: refundId, updated_at: now }).where("id", "=", row.id).execute();
      if (!(await seen(trx, event))) await recordEvent(trx, event, now);
      return DONE;
    });
  }

  const status = String(object.status);
  if (event.type === "refund.failed" || status === "failed" || status === "canceled") return dashboardRefundFailed(services, event, refundId, text(object.failure_reason) ?? status);
  if (!MONEY_GOING_BACK.has(status)) return NOTHING;
  if (object.currency !== "usd") return mismatch("wrong_currency");
  const found = await purchaseOfPayment(services, object);
  if (isOutcome(found)) return found;
  if (found.state !== "paid") return retry("payment_not_seen");

  return db.transaction().execute(async (trx) => {
    const now = clock.now();
    await lockCredits(trx, found.buyer, now);
    if (await seen(trx, event)) return NOTHING;
    if (await trx.selectFrom("credit_refund").select("id").where("stripe_refund", "=", refundId).executeTakeFirst()) return NOTHING;
    const take = creditsForRefund(found, amount, found.credits - (await creditsTakenBack(trx, found.id)));
    const taken = take > 0 ? await movePurchaseCredits(trx, { account: found.buyer, purchase: found.id, reason: "reversal", credits: take, at: now }) : null;
    await trx
      .insertInto("credit_refund")
      .values({
        id: ids.itemId(),
        purchase_id: found.id,
        credits: take,
        cents: amount,
        stripe_refund: refundId,
        started_by: "stripe" satisfies RefundStarter,
        state: "sent" satisfies RefundState,
        taken_by: taken,
        created_at: now,
        updated_at: now,
      })
      .execute();
    await recordEvent(trx, event, now);
    return DONE;
  });
}

/**
 * A refund made in Stripe's dashboard that failed or was canceled. One that took credits gives them back once, and is
 * marked failed with the alert, unless the purchase has an open dispute (giveBackIn). One the app never saw take credits
 * is recorded as failed with none, so its earlier event, if it comes late, takes nothing.
 */
async function dashboardRefundFailed(services: WebhookServices, event: StripeEvent, refundId: string, reason: string): Promise<Outcome> {
  const { db, clock, ids } = services;
  const known = await db.selectFrom("credit_refund").select(["id", "started_by"]).where("stripe_refund", "=", refundId).executeTakeFirst();
  if (known && known.started_by !== "stripe") return mismatch("wrong_refund");
  if (known) {
    const gave = await db.transaction().execute(async (trx) => {
      const now = clock.now();
      const done = await giveBackIn(trx, known.id, now);
      // The share it took when a dispute closed, if it took one then.
      await giveBackIn(trx, lateShareOf(known.id), now);
      if (!(await seen(trx, event))) await recordEvent(trx, event, now);
      return done;
    });
    if (gave === null) return NOTHING;
    (services.refundAlert ?? printRefundAlert)(refundFailedAlert(known.id, reason, gave.gave));
    return DONE;
  }
  const found = await purchaseOfPayment(services, event.object);
  if (isOutcome(found)) return found;
  return db.transaction().execute(async (trx) => {
    const now = clock.now();
    await lockCredits(trx, found.buyer, now);
    if (await seen(trx, event)) return NOTHING;
    if (await trx.selectFrom("credit_refund").select("id").where("stripe_refund", "=", refundId).executeTakeFirst()) return NOTHING;
    await trx
      .insertInto("credit_refund")
      .values({
        id: ids.itemId(),
        purchase_id: found.id,
        credits: 0,
        cents: cents(event.object.amount) ?? 0,
        stripe_refund: refundId,
        started_by: "stripe" satisfies RefundStarter,
        state: "failed" satisfies RefundState,
        created_at: now,
        updated_at: now,
      })
      .execute();
    await recordEvent(trx, event, now);
    return DONE;
  });
}

/** A dispute opened: what is left of the purchase's credits is taken back, and the purchase is marked disputed. */
async function disputeOpened(services: WebhookServices, event: StripeEvent): Promise<Outcome> {
  const { db, clock, ids } = services;
  const disputeId = text(event.object.id);
  if (!disputeId) return mismatch("invalid_dispute");
  const found = await purchaseOfPayment(services, event.object);
  if (isOutcome(found)) return found;
  if (found.state !== "paid") return retry("payment_not_seen");

  return db.transaction().execute(async (trx) => {
    const now = clock.now();
    await lockCredits(trx, found.buyer, now);
    if (await seen(trx, event)) return NOTHING;
    if (await trx.selectFrom("credit_refund").select("id").where("stripe_dispute", "=", disputeId).executeTakeFirst()) return NOTHING;
    const left = Math.max(0, found.credits - (await creditsTakenBack(trx, found.id)));
    const taken = left > 0 ? await movePurchaseCredits(trx, { account: found.buyer, purchase: found.id, reason: "reversal", credits: left, at: now }) : null;
    await trx
      .insertInto("credit_refund")
      .values({
        id: ids.itemId(),
        purchase_id: found.id,
        credits: left,
        cents: cents(event.object.amount) ?? 0,
        stripe_dispute: disputeId,
        started_by: "dispute" satisfies RefundStarter,
        state: "open" satisfies RefundState,
        taken_by: taken,
        created_at: now,
        updated_at: now,
      })
      .execute();
    await trx.updateTable("credit_purchase").set({ disputed_at: now }).where("id", "=", found.id).where("disputed_at", "is", null).execute();
    await recordEvent(trx, event, now);
    return DONE;
  });
}

/** The ID of the row that holds the credits a dashboard refund took late, when the dispute it was made during closed. */
const lateShareOf = (refund: string): string => `${refund}-late`;

/**
 * Takes the share of each refund made in Stripe's dashboard while a dispute was open. Its money went back, but the
 * dispute had already taken every credit, so it took none. The credits it takes now go on a row of their own with no
 * cents, because the app's role may not change the credits of a row already written, and the refund's own row already
 * counts the money. The caller holds the buyer's credit account row and has given the dispute's credits back.
 */
async function takeLateShares(trx: Trx, purchase: PurchaseRow, since: Date, now: Date): Promise<void> {
  const refunds = await trx
    .selectFrom("credit_refund")
    .select(["id", "credits", "cents"])
    .where("purchase_id", "=", purchase.id)
    .where("started_by", "=", "stripe" satisfies RefundStarter)
    .where("state", "=", "sent" satisfies RefundState)
    .where("cents", ">", 0)
    .where("created_at", ">=", since)
    .orderBy("created_at")
    .orderBy("id")
    .execute();
  for (const refund of refunds) {
    if (await trx.selectFrom("credit_refund").select("id").where("id", "=", lateShareOf(refund.id)).executeTakeFirst()) continue;
    const left = purchase.credits - (await creditsTakenBack(trx, purchase.id));
    // The whole share less what the refund took when it was made.
    const take = Math.min(left, creditsForRefund(purchase, refund.cents, purchase.credits) - refund.credits);
    if (take <= 0) continue;
    const taken = await movePurchaseCredits(trx, { account: purchase.buyer, purchase: purchase.id, reason: "reversal", credits: take, at: now });
    await trx
      .insertInto("credit_refund")
      .values({
        id: lateShareOf(refund.id),
        purchase_id: purchase.id,
        credits: take,
        cents: 0,
        started_by: "stripe" satisfies RefundStarter,
        state: "sent" satisfies RefundState,
        taken_by: taken,
        created_at: now,
        updated_at: now,
      })
      .execute();
  }
}

/**
 * A dispute closed. Won, or an inquiry that closed with no dispute: the credits it took come back once, less the share
 * of any dashboard refund made meanwhile, and so do those of the purchase's refunds that failed while it was open.
 * Lost: its row is marked lost, and nothing comes back. Closed any other way, nothing changes.
 */
async function disputeClosed(services: WebhookServices, event: StripeEvent): Promise<Outcome> {
  const { db, clock } = services;
  const disputeId = text(event.object.id);
  if (!disputeId) return mismatch("invalid_dispute");
  const status = event.object.status;
  // warning_closed: the bank's inquiry ended and never became a dispute, so the buyer's bank took no money back.
  if (status !== "won" && status !== "warning_closed" && status !== "lost") return NOTHING;
  const found = await purchaseOfPayment(services, event.object);
  if (isOutcome(found)) return found;

  return db.transaction().execute(async (trx) => {
    const now = clock.now();
    await lockCredits(trx, found.buyer, now);
    if (await seen(trx, event)) return NOTHING;
    const row = await trx.selectFrom("credit_refund").select(["id", "credits", "state", "created_at"]).where("stripe_dispute", "=", disputeId).executeTakeFirst();
    // The dispute's opening hasn't been handled yet: Stripe sends this again after it.
    if (!row) return retry("dispute_not_seen");
    // An inquiry that closed and then became a dispute after all: its credits are back with the buyer, so the builder looks.
    if (row.state === "won" && status === "lost") return mismatch("lost_after_it_closed");
    if (row.state !== "open") return NOTHING;
    if (status === "lost") {
      await trx.updateTable("credit_refund").set({ state: "lost" satisfies RefundState, updated_at: now }).where("id", "=", row.id).execute();
      await recordEvent(trx, event, now);
      return DONE;
    }
    const returned = row.credits > 0 ? await movePurchaseCredits(trx, { account: found.buyer, purchase: found.id, reason: "adjustment", credits: row.credits, at: now }) : null;
    await trx
      .updateTable("credit_refund")
      .set({ state: "won" satisfies RefundState, updated_at: now, ...(returned ? { returned_by: returned } : {}) })
      .where("id", "=", row.id)
      .execute();
    // The dispute no longer holds back the credits of a refund that failed while it was open.
    await returnHeldRefunds(trx, found, now);
    await takeLateShares(trx, found, row.created_at, now);
    await recordEvent(trx, event, now);
    return DONE;
  });
}

/** The date a payment's credits expire. The one function is creditsExpireAt (expiry.ts); this is the name M4d-4 gave it. */
export const twelveMonthsAfter = creditsExpireAt;
