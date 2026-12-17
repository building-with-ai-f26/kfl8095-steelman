// A purchase of credits, from the Buy click to Stripe's page (K-04, M4d-3;
// plans/ai-buildout.md §7). The service's routes call these:
//
//   start   checks, in one transaction, that the person may buy and has
//           started fewer than 10 purchases in the last hour, and writes the
//           purchase as started. Only after that commits is Stripe asked for
//           a Checkout session, and the session's ID is stored after it
//           answers. So every session Stripe makes has its purchase already,
//           and a Stripe that fails leaves a purchase started, with no
//           session and no credits, which the answer says.
//   list    a person's own purchases, newest first.
//
// No credits move here. They arrive once, with Stripe's event that the
// payment went through (M4d-4), or, when that event is lost, when the service
// asks Stripe about the purchase (recover.ts).
//
// The hourly limit is counted from this table in Postgres, as the AI job's
// is (runner/jobs.ts), so it holds across the service's instances and
// restarts. It is counted while the person's credit account row is held,
// so two starts at once take turns and can't both be the tenth. The lock
// order is the one jobs.ts gives: the account row (FOR SHARE), then the
// credit account row.

import type { IdSource, PackView, PurchaseState, PurchaseView } from "@steelman/shared";
import { lockCredits } from "../credits.ts";
import { canStillRefund, lotsOf } from "./expiry.ts";
import { PACK_LIST, packById } from "./packs.ts";
import type { Services } from "../write-path.ts";
import type { CheckoutAnswer, Payments } from "./stripe.ts";
import { withOpenDisputes } from "./refunds.ts";
import type { RefundAlertLog } from "./refunds.ts";
import type { RecoveredAlertLog } from "./recover.ts";
import type { WebhookAlertLog } from "./webhook.ts";

/** How many purchases one person may start in an hour, whatever became of them. */
export const HOURLY_PURCHASES = 10;
const HOUR = 60 * 60_000;

/** The packs on sale, cheapest first, as the purchase list sends them (payments/packs.ts holds the list). */
export function packsOnSale(): PackView[] {
  return PACK_LIST.packs.map((pack) => ({ ...pack }));
}

/** What a purchase is handed: the database, the clock, and where IDs come from. */
export type PurchaseServices = Services & { ids: IdSource };

/** Stripe, and the service's own public address, which Stripe's page sends the person back to. */
export interface PaymentsDependencies {
  stripe: Payments;
  /** The site's address as the browser sees it (APP_ORIGIN), never taken from a request. */
  origin: string;
  /** Where the webhook's alert lines go (M4d-4). Without it, each is printed as one JSON line. Only the tests change it. */
  alerts?: WebhookAlertLog;
  /** Where a failed refund's alert lines go (M4d-6). Without it, each is printed as one JSON line. Only the tests change it. */
  refundAlerts?: RefundAlertLog;
  /** Where the alert line for a payment found without its webhook goes (recover.ts). Without it, each is printed as one JSON line. Only the tests change it. */
  recoveredAlerts?: RecoveredAlertLog;
}

/** A purchase's start as the routes answer it. */
export type StartPurchaseResult =
  | { status: "started"; purchase: string; url: string }
  | { status: "refused"; reason: "unknown_pack" }
  | { status: "refused"; reason: "signed_out" }
  | { status: "refused"; reason: "hourly_limit"; limit: number }
  | { status: "failed"; purchase: string; reason: string };

/**
 * Starts a purchase of a pack: writes it as started, then asks Stripe for its page. A deleted or suspended account is
 * no longer signed in, as everywhere else.
 */
export async function startPurchase(services: PurchaseServices, payments: PaymentsDependencies, request: { person: string; pack: string }): Promise<StartPurchaseResult> {
  const { db, clock, ids } = services;
  const pack = packById(request.pack);
  if (!pack) return { status: "refused", reason: "unknown_pack" };

  const written = await db.transaction().execute(async (trx): Promise<StartPurchaseResult | { status: "written"; purchase: string }> => {
    const now = clock.now();
    const account = await trx.selectFrom("account").select("id").where("id", "=", request.person).where("deleted_at", "is", null).where("suspended_at", "is", null).forShare().executeTakeFirst();
    if (!account) return { status: "refused", reason: "signed_out" };
    await lockCredits(trx, request.person, now);
    const lastHour = await trx
      .selectFrom("credit_purchase")
      .select((eb) => eb.fn.countAll<string>().as("n"))
      .where("buyer", "=", request.person)
      .where("created_at", ">", new Date(now.getTime() - HOUR))
      .executeTakeFirstOrThrow();
    if (Number(lastHour.n) >= HOURLY_PURCHASES) return { status: "refused", reason: "hourly_limit", limit: HOURLY_PURCHASES };
    const purchase = ids.itemId();
    await trx
      .insertInto("credit_purchase")
      .values({ id: purchase, buyer: request.person, pack: pack.id, credits: pack.credits, cents: pack.cents, price_version: PACK_LIST.version, state: "started" satisfies PurchaseState, created_at: now })
      .execute();
    return { status: "written", purchase };
  });
  if (written.status !== "written") return written;

  const { purchase } = written;
  const answer: CheckoutAnswer = await payments.stripe.createCheckout({
    purchase,
    cents: pack.cents,
    credits: pack.credits,
    successUrl: `${payments.origin}/account?purchase=${purchase}`,
    cancelUrl: `${payments.origin}/account`,
  });
  if (answer.status === "failed") return { status: "failed", purchase, reason: answer.reason };
  await db.updateTable("credit_purchase").set({ stripe_session: answer.session }).where("id", "=", purchase).where("stripe_session", "is", null).execute();
  return { status: "started", purchase, url: answer.url };
}

/**
 * A person's own purchases, newest first. A paid one also says how many of its credits are unused (M4d-5, from the
 * person's ledger by creditLots), when they expire, and whether it can still be refunded.
 */
export async function purchasesOf(services: Pick<Services, "db" | "clock">, person: string): Promise<PurchaseView[]> {
  const rows = await services.db
    .selectFrom("credit_purchase")
    .select(["id", "pack", "credits", "cents", "state", "created_at", "paid_at", "credits_expire_at", "disputed_at"])
    .where("buyer", "=", person)
    .orderBy("created_at", "desc")
    .orderBy("id", "desc")
    .execute();
  const lots = rows.some((row) => row.state === "paid") ? await lotsOf(services.db, person) : null;
  const refunded = await refundedOf(services.db, rows.filter((row) => row.state === "paid").map((row) => row.id));
  // Disputed only while a dispute is open (refunds.ts); disputed_at stays as the record of when one opened.
  const disputed = lots === null ? new Set<string>() : await withOpenDisputes(services.db, rows.filter((row) => row.state === "paid").map((row) => row.id));
  const takenByDispute = await takenByDisputes(services.db, rows.filter((row) => row.state === "paid").map((row) => row.id));
  const now = services.clock.now();
  return rows.map((row) => {
    const view: PurchaseView = {
      purchase: row.id,
      pack: row.pack,
      credits: row.credits,
      cents: row.cents,
      state: row.state as PurchaseState,
      createdAt: row.created_at.toISOString(),
      paidAt: row.paid_at?.toISOString() ?? null,
    };
    if (row.state !== "paid" || row.paid_at === null || lots === null) return view;
    const unused = lots.purchases.find((lot) => lot.purchase === row.id)?.left ?? 0;
    const back = refunded.get(row.id);
    return {
      ...view,
      unused,
      creditsExpireAt: row.credits_expire_at?.toISOString() ?? null,
      refundable: canStillRefund({ paidAt: row.paid_at, unused, creditsExpireAt: row.credits_expire_at, disputedAt: disputed.has(row.id) ? (row.disputed_at ?? now) : null }, now),
      // What refunds sent back (M4d-7), and an open dispute, only when there is one, so a purchase without keeps its shape.
      ...(back ? { refunded: back } : {}),
      ...(disputed.has(row.id) ? { disputed: true as const } : {}),
      // What disputes took back, so the page doesn't say the person used those credits (K-04, Dec 16).
      ...(takenByDispute.has(row.id) ? { takenByDispute: takenByDispute.get(row.id)! } : {}),
    };
  });
}

/**
 * The credits that disputes of each purchase took back and haven't given back (a dispute open or lost, not won), as
 * creditsTakenBack counts a dispute's (webhook.ts). A purchase whose disputes took nothing isn't in the map.
 */
async function takenByDisputes(db: Services["db"], purchases: string[]): Promise<Map<string, number>> {
  const totals = new Map<string, number>();
  if (purchases.length === 0) return totals;
  const rows = await db
    .selectFrom("credit_refund")
    .select(["purchase_id", "credits"])
    .where("purchase_id", "in", purchases)
    .where("stripe_dispute", "is not", null)
    .where("returned_by", "is", null)
    .where("credits", ">", 0)
    .execute();
  for (const row of rows) totals.set(row.purchase_id, (totals.get(row.purchase_id) ?? 0) + row.credits);
  return totals;
}

/**
 * The credits and cents that refunds of each purchase took back and asked Stripe to send, whoever started them: the
 * rows that are asked or sent, as refundCents counts them (refunds.ts). A failed one sent nothing, and a dispute isn't one.
 * `unanswered` marks a purchase with a refund Stripe hasn't answered yet (still asked), so the page doesn't call it done.
 */
async function refundedOf(db: Services["db"], purchases: string[]): Promise<Map<string, { credits: number; cents: number; unanswered?: true }>> {
  const totals = new Map<string, { credits: number; cents: number; unanswered?: true }>();
  if (purchases.length === 0) return totals;
  const rows = await db.selectFrom("credit_refund").select(["purchase_id", "credits", "cents", "state"]).where("purchase_id", "in", purchases).where("state", "in", ["asked", "sent"]).execute();
  for (const row of rows) {
    const total = totals.get(row.purchase_id) ?? { credits: 0, cents: 0 };
    totals.set(row.purchase_id, { ...total, credits: total.credits + row.credits, cents: total.cents + row.cents, ...(row.state === "asked" ? { unanswered: true as const } : {}) });
  }
  return totals;
}
