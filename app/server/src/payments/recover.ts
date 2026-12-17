// A payment whose webhook never came (K-04, the audit of December 16;
// plans/ai-buildout.md §7, decision record 008). Credits arrive with Stripe's
// event. If the events stop reaching the service (the endpoint turned off in
// Stripe, or an outage longer than Stripe's retries), a buyer is charged and
// gets nothing. So the service asks Stripe about each purchase still started
// more than a minute after it was made:
//
//   * for one person, when they open their purchases;
//   * for everyone, when the service starts.
//
// A session Stripe says is paid goes through the webhook's own code
// (sessionPaid), which checks its amount and currency and adds the credits
// once, under the buyer's credit account lock, so an event that comes late
// adds nothing. The alert line stripe_payment_recovered says the webhook
// missed one. A session that ended unpaid marks its purchase expired, so it
// isn't asked about again. An open one, or a lookup that fails, is left for
// the next time, and one log line a look, stripe_lookup_failed, gives the
// reason, such as a key that may not read sessions.
//
// The payment counts from when its charge was made. One made under a minute
// ago is left to the webhook, so a person slow on Stripe's page sets off no
// alert. A payment already refunded or disputed at Stripe, in whole or in
// part, adds nothing, because its refund's or dispute's event was lost too:
// the alert asks the builder to settle it.
//
// A person's list waits for these lookups, so each waits 4 seconds at most
// and isn't tried again (stripe.ts), and all of a person's go at once.

import type { IdSource, PurchaseState } from "@steelman/shared";
import type { Services } from "../write-path.ts";
import type { RefundAlertLog } from "./refunds.ts";
import type { FoundCheckout, Payments } from "./stripe.ts";
import { printWebhookAlert, sessionPaid } from "./webhook.ts";
import type { WebhookAlertLog } from "./webhook.ts";

/** How old a started purchase is before Stripe is asked about it, and how old its payment is before it is recorded here, so a webhook on its way comes first. */
export const ASK_AFTER_MS = 60_000;
/** How old a purchase may be and still be asked about. A session ends after a day, so one this old is settled. */
const ASK_WITHIN_MS = 30 * 24 * 60 * 60_000;
/** The most purchases one look asks about, newest first: a person's, and everyone's at the service's start. */
const MOST_FOR_ONE = 5;
const MOST_FOR_ALL = 100;
/** How many sessions are looked up at once. */
const AT_ONCE = 5;

/** The alert line for a payment found by asking Stripe, because its webhook hadn't come. It names no person. */
export interface RecoveredAlert {
  event: "stripe_payment_recovered";
  purchase: string;
  message: string;
}
export type RecoveredAlertLog = (line: RecoveredAlert) => void;

/** Prints the alert as one JSON line, which Cloud Logging reads by its `event` (infra: ai_log alerts). */
export const printRecoveredAlert: RecoveredAlertLog = (line) => console.log(JSON.stringify({ severity: "WARNING", ...line }));

/** The line for a look in which Stripe couldn't be asked: how many purchases, and the first reason. It names none of them. */
export interface LookupFailure {
  event: "stripe_lookup_failed";
  purchases: number;
  reason: string;
  message: string;
}
export type LookupFailureLog = (line: LookupFailure) => void;

/** Prints the line as one JSON line in the service's log. */
export const printLookupFailure: LookupFailureLog = (line) => console.log(JSON.stringify({ severity: "WARNING", ...line }));

/** What one look did: payments recorded, purchases expired, and those left for later. */
export interface FinishedPurchases {
  paid: number;
  expired: number;
  left: number;
}

/** Asks Stripe about started purchases more than a minute old: one person's, or everyone's, and records what it says. */
export async function finishStartedPurchases(
  services: Services & { ids: IdSource },
  payments: { stripe: Payments; alerts?: WebhookAlertLog; refundAlerts?: RefundAlertLog; recoveredAlerts?: RecoveredAlertLog; lookupFailures?: LookupFailureLog },
  options: { person?: string } = {},
): Promise<FinishedPurchases> {
  const { db, clock } = services;
  const finished: FinishedPurchases = { paid: 0, expired: 0, left: 0 };
  const lookUp = payments.stripe.findCheckout?.bind(payments.stripe);
  if (!lookUp) return finished;
  const now = clock.now();
  let query = db
    .selectFrom("credit_purchase")
    .select(["id", "stripe_session"])
    .where("state", "=", "started" satisfies PurchaseState)
    .where("stripe_session", "is not", null)
    .where("created_at", "<=", new Date(now.getTime() - ASK_AFTER_MS))
    .where("created_at", ">", new Date(now.getTime() - ASK_WITHIN_MS));
  if (options.person !== undefined) query = query.where("buyer", "=", options.person);
  const rows = await query
    .orderBy("created_at", "desc")
    .orderBy("id", "desc")
    .limit(options.person === undefined ? MOST_FOR_ALL : MOST_FOR_ONE)
    .execute();

  const failures: string[] = [];
  for (let start = 0; start < rows.length; start += AT_ONCE) {
    const outcomes = await Promise.all(
      rows.slice(start, start + AT_ONCE).map(async (row) => {
        const found = await lookUp(row.stripe_session!);
        if (found.status === "failed") failures.push(found.reason);
        return finishOne(services, payments, row.id, found);
      }),
    );
    for (const outcome of outcomes) finished[outcome] += 1;
  }
  if (failures.length > 0) {
    const reason = failures[0]!;
    (payments.lookupFailures ?? printLookupFailure)({
      event: "stripe_lookup_failed",
      purchases: failures.length,
      reason,
      message: `Steelman couldn't ask Stripe about ${failures.length} ${failures.length === 1 ? "purchase" : "purchases"} left started (${reason}). It asks again when the buyer next opens their purchases and at the service's next start.`,
    });
  }
  return finished;
}

/** Records what Stripe said of one purchase's session. */
async function finishOne(
  services: Services & { ids: IdSource },
  payments: Parameters<typeof finishStartedPurchases>[1],
  purchase: string,
  found: FoundCheckout,
): Promise<keyof FinishedPurchases> {
  const { db, clock } = services;
  const alert = payments.alerts ?? printWebhookAlert;
  if (found.status === "failed") return "left";
  if (found.session.payment_status === "paid") {
    const charge = found.charge;
    if (!charge || clock.now().getTime() - charge.paidAt.getTime() < ASK_AFTER_MS) return "left";
    const recovered = payments.recoveredAlerts ?? printRecoveredAlert;
    if (charge.refundedCents > 0 || charge.disputed) {
      recovered({
        event: "stripe_payment_recovered",
        purchase,
        message: `Stripe's webhook hadn't said the purchase ${purchase} was paid, and Stripe has since refunded or disputed the payment, so Steelman added no credits. Check the webhook endpoint in Stripe, and grant the buyer any credits the payment still covers.`,
      });
      return "left";
    }
    const paidAt = (at: Date) => (charge.paidAt < at ? charge.paidAt : at);
    const outcome = await sessionPaid({ ...services, stripe: payments.stripe, alert, ...(payments.refundAlerts ? { refundAlert: payments.refundAlerts } : {}) }, found.session, paidAt, null);
    if (outcome.kind === "mismatch") alert({ event: "stripe_webhook_refused", stripeEvent: null, stripeType: null, reason: outcome.reason });
    if (outcome.kind !== "done") return "left";
    recovered({
      event: "stripe_payment_recovered",
      purchase,
      message: `Stripe's webhook hadn't said the purchase ${purchase} was paid, so Steelman asked Stripe and recorded the payment. Check the webhook endpoint in Stripe.`,
    });
    return "paid";
  }
  if (found.session.status !== "expired") return "left";
  await db.updateTable("credit_purchase").set({ state: "expired" satisfies PurchaseState, expired_at: clock.now() }).where("id", "=", purchase).where("state", "=", "started" satisfies PurchaseState).execute();
  return "expired";
}
