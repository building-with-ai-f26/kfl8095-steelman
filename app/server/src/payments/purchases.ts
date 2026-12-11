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
// payment went through (M4d-4).
//
// The hourly limit is counted from this table in Postgres, as the AI job's
// is (runner/jobs.ts), so it holds across the service's instances and
// restarts. It is counted while the person's credit account row is held,
// so two starts at once take turns and can't both be the tenth. The lock
// order is the one jobs.ts gives: the account row (FOR SHARE), then the
// credit account row.

import type { IdSource, PackView, PurchaseState, PurchaseView } from "@steelman/shared";
import { lockCredits } from "../credits.ts";
import type { Services } from "../write-path.ts";
import type { CheckoutAnswer, Payments } from "./stripe.ts";

/** How many purchases one person may start in an hour, whatever became of them. */
export const HOURLY_PURCHASES = 10;
const HOUR = 60 * 60_000;

// The packs on sale. Placeholders until Phase 0's costs set the real ones (plans/build-plan.md, M4d). M4d-2's
// payments/packs.ts replaces these three and packById with its own list and version.
const PACKS: readonly PackView[] = [
  { id: "pack10", cents: 1000, credits: 90 },
  { id: "pack25", cents: 2500, credits: 235 },
  { id: "pack50", cents: 5000, credits: 495 },
];
/** The pack list's version, written with each purchase. */
export const PACKS_VERSION = "2026-12-11-placeholder";

/** A pack by its ID, or undefined when no pack has it. */
export function packById(id: string): PackView | undefined {
  return PACKS.find((pack) => pack.id === id);
}

/** The packs on sale, cheapest first. */
export function packsOnSale(): PackView[] {
  return PACKS.map((pack) => ({ ...pack }));
}

/** What a purchase is handed: the database, the clock, and where IDs come from. */
export type PurchaseServices = Services & { ids: IdSource };

/** Stripe, and the service's own public address, which Stripe's page sends the person back to. */
export interface PaymentsDependencies {
  stripe: Payments;
  /** The site's address as the browser sees it (APP_ORIGIN), never taken from a request. */
  origin: string;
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
      .values({ id: purchase, buyer: request.person, pack: pack.id, credits: pack.credits, cents: pack.cents, price_version: PACKS_VERSION, state: "started" satisfies PurchaseState, created_at: now })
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

/** A person's own purchases, newest first. */
export async function purchasesOf(services: Pick<Services, "db">, person: string): Promise<PurchaseView[]> {
  const rows = await services.db
    .selectFrom("credit_purchase")
    .select(["id", "pack", "credits", "cents", "state", "created_at", "paid_at"])
    .where("buyer", "=", person)
    .orderBy("created_at", "desc")
    .orderBy("id", "desc")
    .execute();
  return rows.map((row) => ({
    purchase: row.id,
    pack: row.pack,
    credits: row.credits,
    cents: row.cents,
    state: row.state as PurchaseState,
    createdAt: row.created_at.toISOString(),
    paidAt: row.paid_at?.toISOString() ?? null,
  }));
}
