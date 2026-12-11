import type { FastifyInstance } from "fastify";
import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createFakeClock, createSeededIds } from "@steelman/shared/testing";
import { buildApp } from "../../src/app.ts";
import { spendCredits } from "../../src/credits.ts";
import { createDatabase } from "../../src/db/database.ts";
import type { Db } from "../../src/db/database.ts";
import { fakePayments } from "../../src/payments/stripe.ts";
import { STRIPE_WEBHOOK_PATH } from "../../src/payments/webhook.ts";
import { NOON, addAccount } from "../support/board.ts";
import { useTestDatabase } from "../support/database.ts";
import { WEBHOOK_SECRET, signed, stripeEvent } from "../support/stripe-events.ts";

// What the account page reads about buying (K-04, M4d-7): the job list says
// whether credits can be bought here, so a short-credits hint can say where;
// the purchase list says what refunds of a purchase sent back, and whether
// it is disputed; and Download your data holds the person's purchases and
// their refunds, with no Stripe ID.

const ORIGIN = "https://steelman.test";
const db = useTestDatabase({ migrated: true });
const ids = createSeededIds(2711);
const clock = createFakeClock(new Date(NOON));
const stripe = fakePayments({ webhookSecret: WEBHOOK_SECRET });
let app: FastifyInstance;
let notBuying: FastifyInstance;
let kysely: Db;

beforeAll(async () => {
  app = buildApp({ clock, ids: createSeededIds(2712), database: createDatabase(db.url), mode: "test", payments: { stripe, origin: ORIGIN, alerts: () => {}, refundAlerts: () => {} } });
  notBuying = buildApp({ clock, ids: createSeededIds(2713), database: createDatabase(db.url), mode: "test" });
  kysely = createDatabase(db.url);
  await Promise.all([app.ready(), notBuying.ready()]);
});
afterAll(async () => {
  await Promise.all([app.close(), notBuying.close()]);
  await kysely.destroy();
});

async function call(method: "GET" | "POST", url: string, as: string, body?: unknown, to = app) {
  const response = await to.inject({ method, url, headers: { "x-steelman-test-user": as }, ...(body === undefined ? {} : { payload: body as object }) });
  return { status: response.statusCode, body: response.body ? response.json() : undefined };
}
async function deliver(body: string) {
  const response = await app.inject({ method: "POST", url: STRIPE_WEBHOOK_PATH, headers: { "content-type": "application/json; charset=utf-8", "stripe-signature": signed(body, clock.now()) }, payload: body });
  expect(response.statusCode).toBe(200);
}
/** A purchase of the $10 pack (90 credits) that Stripe has said is paid. */
async function paid(person: string) {
  const started = await call("POST", "/api/account/purchases", person, { pack: "pack10" });
  const purchase: string = started.body.purchase;
  const session: string = (await db.client.query("select stripe_session from credit_purchase where id = $1", [purchase])).rows[0].stripe_session;
  const payment = `pi_test_${purchase}`;
  await deliver(stripeEvent("checkout.session.completed", { object: { id: session, client_reference_id: purchase, payment_intent: payment } }));
  return { purchase, session, payment };
}
const spend = (person: string, price: number) =>
  kysely.transaction().execute(async (trx) => {
    await sql`set local role steelman_app`.execute(trx);
    return spendCredits(trx, { account: person, price, at: clock.now() });
  });

describe("the account page's reads", () => {
  test("M4d-7, K-04: the job list says whether credits can be bought here", async () => {
    const ada = await addAccount(db.client, ids, "pp_ada", { confirmed: true });

    expect((await call("GET", "/api/account/jobs", ada)).body).toMatchObject({ canBuy: true });
    expect((await call("GET", "/api/account/jobs", ada, undefined, notBuying)).body).toMatchObject({ canBuy: false });
  });

  test("M4d-7, K-04: after a refund the purchase list says what was taken back and sent to the card, and a disputed purchase says so", async () => {
    const ben = await addAccount(db.client, ids, "pp_ben", { confirmed: true });
    const first = await paid(ben);
    await spend(ben, 30);
    const refunded = await call("POST", `/api/account/purchases/${first.purchase}/refund`, ben);
    expect(refunded.body).toEqual({ status: "refunded", credits: 60, cents: 666 });
    const second = await paid(ben);
    await deliver(stripeEvent("charge.dispute.created", { object: { id: "du_test_pp_ben", payment_intent: second.payment, amount: 1000 } }));

    const { purchases } = (await call("GET", "/api/account/purchases", ben)).body;

    expect(purchases.find((p: { purchase: string }) => p.purchase === first.purchase)).toMatchObject({ unused: 0, refundable: false, refunded: { credits: 60, cents: 666 } });
    expect(purchases.find((p: { purchase: string }) => p.purchase === first.purchase).disputed).toBeUndefined();
    expect(purchases.find((p: { purchase: string }) => p.purchase === second.purchase)).toMatchObject({ disputed: true, refundable: false });
    expect(purchases.find((p: { purchase: string }) => p.purchase === second.purchase).refunded).toBeUndefined();
  });

  test("M4d-7, K-04: a refund Stripe hasn't answered yet is told apart from one Stripe accepted", async () => {
    const eli = await addAccount(db.client, ids, "pp_eli", { confirmed: true });
    const sent = await paid(eli);
    await spend(eli, 30);
    expect((await call("POST", `/api/account/purchases/${sent.purchase}/refund`, eli)).status).toBe(200);
    const waiting = await paid(eli);
    stripe.failRefundsWith("api_connection_error", "unanswered");
    try {
      expect((await call("POST", `/api/account/purchases/${waiting.purchase}/refund`, eli)).body).toEqual({ status: "failed", reason: "stripe_unanswered", credits: 90 });
    } finally {
      stripe.failRefundsWith(null);
    }

    const { purchases } = (await call("GET", "/api/account/purchases", eli)).body;

    expect(purchases.find((p: { purchase: string }) => p.purchase === waiting.purchase).refunded).toEqual({ credits: 90, cents: 1000, unanswered: true });
    expect(purchases.find((p: { purchase: string }) => p.purchase === sent.purchase).refunded).toEqual({ credits: 60, cents: 666 });
  });
});

describe("Download your data", () => {
  test("M4d-7, K-04: the export holds each purchase and its refunds, oldest first, with no Stripe ID", async () => {
    const cam = await addAccount(db.client, ids, "pp_cam", { confirmed: true });
    const other = await addAccount(db.client, ids, "pp_other", { confirmed: true });
    const startedAt = clock.now().toISOString();
    const bought = await paid(cam);
    await spend(cam, 30);
    clock.advance(60_000);
    const refundedAt = clock.now().toISOString();
    expect((await call("POST", `/api/account/purchases/${bought.purchase}/refund`, cam)).status).toBe(200);
    clock.advance(60_000);
    const unpaidAt = clock.now().toISOString();
    const unpaid = (await call("POST", "/api/account/purchases", cam, { pack: "pack25" })).body.purchase as string;
    await paid(other);

    const { status, body } = await call("GET", "/api/account/data", cam);

    expect(status).toBe(200);
    expect(body.purchases).toEqual([
      {
        purchase: bought.purchase,
        pack: "pack10",
        credits: 90,
        cents: 1000,
        state: "paid",
        started: startedAt,
        paid: startedAt,
        creditsExpire: "2027-11-16T12:00:00.000Z",
        refunds: [{ at: refundedAt, credits: 60, cents: 666, startedBy: "person", state: "sent" }],
      },
      { purchase: unpaid, pack: "pack25", credits: 235, cents: 2500, state: "started", started: unpaidAt, paid: null, creditsExpire: null, refunds: [] },
    ]);
    const text = JSON.stringify(body);
    for (const stripeId of [bought.session, bought.payment, "re_fake_", "cs_fake_", "pi_test_"]) expect(text).not.toContain(stripeId);
  });

  test("M4d-7, K-04: a person who never bought exports no purchases", async () => {
    const dee = await addAccount(db.client, ids, "pp_dee", { confirmed: true });

    expect((await call("GET", "/api/account/data", dee)).body.purchases).toEqual([]);
  });
});
