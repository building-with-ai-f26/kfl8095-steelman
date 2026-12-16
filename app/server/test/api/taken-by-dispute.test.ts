import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createFakeClock, createSeededIds } from "@steelman/shared/testing";
import { buildApp } from "../../src/app.ts";
import { createDatabase } from "../../src/db/database.ts";
import type { Db } from "../../src/db/database.ts";
import { fakePayments } from "../../src/payments/stripe.ts";
import { STRIPE_WEBHOOK_PATH } from "../../src/payments/webhook.ts";
import { NOON, addAccount } from "../support/board.ts";
import { useTestDatabase } from "../support/database.ts";
import { WEBHOOK_SECRET, signed, stripeEvent } from "../support/stripe-events.ts";

// What a purchase says its disputes took back (K-04, the second reader's
// findings of Dec 16): takenByDispute counts the credits of a dispute that is
// open or lost, sums two disputes on one payment, and leaves out a dispute
// that was won (its credits came back) and a refund the person asked for.

const ORIGIN = "https://steelman.test";
const db = useTestDatabase({ migrated: true });
const ids = createSeededIds(9171);
const clock = createFakeClock(new Date(NOON));
const stripe = fakePayments({ webhookSecret: WEBHOOK_SECRET });
let app: FastifyInstance;
let kysely: Db;

beforeAll(async () => {
  app = buildApp({ clock, ids: createSeededIds(9172), database: createDatabase(db.url), mode: "test", payments: { stripe, origin: ORIGIN, alerts: () => {}, refundAlerts: () => {} } });
  kysely = createDatabase(db.url);
  await app.ready();
});
afterAll(async () => {
  await app.close();
  await kysely.destroy();
});

async function get(url: string, as: string) {
  const response = await app.inject({ method: "GET", url, headers: { "x-steelman-test-user": as } });
  return response.json();
}
async function deliver(body: string) {
  const response = await app.inject({ method: "POST", url: STRIPE_WEBHOOK_PATH, headers: { "content-type": "application/json; charset=utf-8", "stripe-signature": signed(body, clock.now()) }, payload: body });
  expect(response.statusCode).toBe(200);
}
/** A purchase of the $10 pack (90 credits) that Stripe has said is paid. */
async function paid(person: string) {
  const started = await app.inject({ method: "POST", url: "/api/account/purchases", headers: { "x-steelman-test-user": person }, payload: { pack: "pack10" } });
  const purchase: string = started.json().purchase;
  const session: string = (await db.client.query("select stripe_session from credit_purchase where id = $1", [purchase])).rows[0].stripe_session;
  const payment = `pi_test_${purchase}`;
  await deliver(stripeEvent("checkout.session.completed", { object: { id: session, client_reference_id: purchase, payment_intent: payment } }));
  return { purchase, payment };
}
const purchaseOf = async (person: string, purchase: string) => (await get("/api/account/purchases", person)).purchases.find((p: { purchase: string }) => p.purchase === purchase);
const dispute = (payment: string, kind: "charge.dispute.created" | "charge.dispute.closed", id: string, object: Record<string, unknown> = {}) =>
  stripeEvent(kind, { object: { id, payment_intent: payment, amount: 1000, ...object } });

describe("takenByDispute", () => {
  test("K-04: a dispute that was won gave its credits back, so the purchase names none", async () => {
    const ada = await addAccount(db.client, ids, "tbd_won", { confirmed: true });
    const bought = await paid(ada);
    await deliver(dispute(bought.payment, "charge.dispute.created", "du_test_tbd_won"));
    await deliver(dispute(bought.payment, "charge.dispute.closed", "du_test_tbd_won", { status: "won" }));

    const purchase = await purchaseOf(ada, bought.purchase);
    expect(purchase).toMatchObject({ unused: 90 });
    expect(purchase).not.toHaveProperty("takenByDispute");
  });

  test("K-04: a refund the person asked for isn't a dispute, so the purchase names none", async () => {
    const ben = await addAccount(db.client, ids, "tbd_refund", { confirmed: true });
    const bought = await paid(ben);
    const refunded = await app.inject({ method: "POST", url: `/api/account/purchases/${bought.purchase}/refund`, headers: { "x-steelman-test-user": ben } });
    expect(refunded.json()).toMatchObject({ status: "refunded", credits: 90 });

    const purchase = await purchaseOf(ben, bought.purchase);
    expect(purchase).toMatchObject({ refunded: { credits: 90 } });
    expect(purchase).not.toHaveProperty("takenByDispute");
  });

  test("K-04: a dispute that was lost keeps its credits, so the purchase names them", async () => {
    const cal = await addAccount(db.client, ids, "tbd_lost", { confirmed: true });
    const bought = await paid(cal);
    await deliver(dispute(bought.payment, "charge.dispute.created", "du_test_tbd_lost"));
    await deliver(dispute(bought.payment, "charge.dispute.closed", "du_test_tbd_lost", { status: "lost" }));

    expect(await purchaseOf(cal, bought.purchase)).toMatchObject({ takenByDispute: 90 });
  });

  test("K-04: two disputes on one payment are summed", async () => {
    const dee = await addAccount(db.client, ids, "tbd_two", { confirmed: true });
    const bought = await paid(dee);
    // Written straight to the table: Stripe's events take back everything left on the first, so two that each took
    // some can't come from the events alone.
    for (const [id, credits, state] of [["tbd-one", 30, "lost"], ["tbd-two", 60, "open"]] as const) {
      await db.client.query("insert into credit_refund (id, purchase_id, credits, cents, stripe_dispute, started_by, state, created_at, updated_at) values ($1, $2, $3, 500, $4, 'dispute', $5, $6, $6)", [
        id,
        bought.purchase,
        credits,
        `du_test_${id}`,
        state,
        clock.now(),
      ]);
    }

    expect(await purchaseOf(dee, bought.purchase)).toMatchObject({ takenByDispute: 90 });
  });
});
