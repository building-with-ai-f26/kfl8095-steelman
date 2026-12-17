import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createFakeClock, createSeededIds } from "@steelman/shared/testing";
import { buildApp } from "../../src/app.ts";
import { START_CREDITS, giveStartCredits, refundSpend, spendCredits } from "../../src/credits.ts";
import { createDatabase } from "../../src/db/database.ts";
import type { Db } from "../../src/db/database.ts";
import { expireCredits, lotsOf } from "../../src/payments/expiry.ts";
import { fakePayments } from "../../src/payments/stripe.ts";
import { STRIPE_WEBHOOK_PATH } from "../../src/payments/webhook.ts";
import { NOON, addAccount } from "../support/board.ts";
import { useTestDatabase } from "../support/database.ts";
import { WEBHOOK_SECRET, signed, stripeEvent } from "../support/stripe-events.ts";

// Starting credits beside bought ones (K-04, the builder's decision of
// December 17; plans/ai-buildout.md §7): they are spent first, as the builder's
// grants are, they never turn into money, and money going back for a purchase
// never takes them while the purchase's own credits are there.

const db = useTestDatabase({ migrated: true });
const ids = createSeededIds(3631);
const clock = createFakeClock(new Date(NOON));
const stripe = fakePayments({ webhookSecret: WEBHOOK_SECRET });
let app: FastifyInstance;
let kysely: Db;

beforeAll(async () => {
  app = buildApp({ clock, ids: createSeededIds(3632), database: createDatabase(db.url), mode: "test", payments: { stripe, origin: "https://steelman.test", alerts: () => {}, refundAlerts: () => {} } });
  kysely = createDatabase(db.url);
  await app.ready();
});
afterAll(async () => {
  await app.close();
  await kysely.destroy();
});

const call = async (method: "GET" | "POST", url: string, as: string, body?: object) => {
  const response = await app.inject({ method, url, headers: { "x-steelman-test-user": as }, ...(body ? { payload: body } : {}) });
  return { status: response.statusCode, body: response.json() };
};
const deliver = async (body: string) =>
  (await app.inject({ method: "POST", url: STRIPE_WEBHOOK_PATH, headers: { "content-type": "application/json; charset=utf-8", "stripe-signature": signed(body, clock.now()) }, payload: body })).statusCode;

/** A person with their starting credits. */
async function starter(name: string): Promise<string> {
  const person = await addAccount(db.client, ids, name, { confirmed: true });
  await giveStartCredits(kysely, person, clock.now());
  return person;
}
/** Buys the $10 pack (90 credits), which Stripe says is paid. */
async function buy(person: string) {
  const purchase: string = (await call("POST", "/api/account/purchases", person, { pack: "pack10" })).body.purchase;
  const session: string = (await db.client.query("select stripe_session from credit_purchase where id = $1", [purchase])).rows[0].stripe_session;
  const payment = `pi_test_${purchase}`;
  expect(await deliver(stripeEvent("checkout.session.completed", { object: { id: session, client_reference_id: purchase, payment_intent: payment } }))).toBe(200);
  return { purchase, payment };
}
const spend = async (person: string, price: number) => {
  const result = await kysely.transaction().execute((trx) => spendCredits(trx, { account: person, price, at: clock.now() }));
  if (result.status !== "spent") throw new Error("The spend was refused");
  return result.entry;
};
const refund = (person: string, purchase: string) => call("POST", `/api/account/purchases/${purchase}/refund`, person);
const balanceOf = async (person: string) => (await call("GET", "/api/account/credits", person)).body.balance;

describe("starting credits beside bought ones", () => {
  test("K-04: they are spent first, and a refund sends back the bought share only", async () => {
    const ada = await starter("sm_ada");
    const { purchase } = await buy(ada);
    await spend(ada, 34); // The 25 starting credits, then 9 of the 90 bought.

    expect(await refund(ada, purchase)).toEqual({ status: 200, body: { status: "refunded", credits: 81, cents: 900 } });
    expect(await balanceOf(ada)).toBe(0);
  });

  test("K-04: a refund of an unused purchase leaves the starting credits alone, and a person with only those has nothing to refund", async () => {
    const ben = await starter("sm_ben");
    const { purchase } = await buy(ben);
    expect(await refund(ben, purchase)).toEqual({ status: 200, body: { status: "refunded", credits: 90, cents: 1000 } });
    expect(await balanceOf(ben)).toBe(START_CREDITS);
    expect(await refund(ben, purchase)).toEqual({ status: 409, body: { status: "refused", reason: "nothing_unused" } });
  });

  test("K-04: a failed job's credits go back where they came from, so a refund afterwards isn't larger", async () => {
    const cal = await starter("sm_cal");
    const { purchase } = await buy(cal);
    const job = await spend(cal, 30); // 25 starting, 5 bought.
    await kysely.transaction().execute((trx) => refundSpend(trx, { spend: job, at: clock.now() }));
    expect(await lotsOf(kysely, cal)).toMatchObject({ granted: 25, purchases: [{ purchase, left: 90 }], debt: 0 });
    expect((await refund(cal, purchase)).body).toEqual({ status: "refunded", credits: 90, cents: 1000 });
    expect(await balanceOf(cal)).toBe(25);
  });

  test("K-04: a dispute takes back the purchase's own credits, and leaves the starting credits while those cover it", async () => {
    const dee = await starter("sm_dee");
    const { payment } = await buy(dee);
    await spend(dee, 5);
    expect(await deliver(stripeEvent("charge.dispute.created", { object: { id: "dp_sm_dee", amount: 1000, payment_intent: payment } }))).toBe(200);
    expect(await balanceOf(dee)).toBe(20);
    expect(await lotsOf(kysely, dee)).toMatchObject({ granted: 20, debt: 0 });
  });

  test("K-04: a dispute of credits already spent leaves a debt, and starting credits spent before it aren't owed", async () => {
    const eve = await starter("sm_eve");
    const { payment } = await buy(eve);
    await spend(eve, 40); // 25 starting, 15 bought.
    expect(await deliver(stripeEvent("charge.dispute.created", { object: { id: "dp_sm_eve", amount: 1000, payment_intent: payment } }))).toBe(200);
    expect(await balanceOf(eve)).toBe(-15);
  });

  test("K-04: a year later the bought credits expire and the starting ones don't", async () => {
    const fay = await starter("sm_fay");
    await buy(fay);
    clock.advance(370 * 24 * 60 * 60_000);
    await expireCredits({ db: kysely, clock });
    expect(await balanceOf(fay)).toBe(25);
  });
});
