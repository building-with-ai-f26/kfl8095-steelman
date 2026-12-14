import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createFakeClock, createSeededIds } from "@steelman/shared/testing";
import { buildApp } from "../../src/app.ts";
import { createDatabase } from "../../src/db/database.ts";
import { HOURLY_PURCHASES } from "../../src/payments/purchases.ts";
import { fakePayments } from "../../src/payments/stripe.ts";
import { NOON, addAccount } from "../support/board.ts";
import { useTestDatabase } from "../support/database.ts";

// A purchase, from the Buy click to Stripe's page (K-04, M4d-3;
// plans/ai-buildout.md §7). POST /api/account/purchases takes a pack's ID,
// writes the purchase as started, asks Stripe (here the fake) for a Checkout
// session, and answers the address of Stripe's page. GET
// /api/account/purchases answers whether buying is on, the packs, and the
// asker's purchases. Without Stripe's settings the first route isn't there and
// the list says buying is off. No credits move here: they arrive with Stripe's
// event (M4d-4).

const ORIGIN = "https://steelman.test";
const db = useTestDatabase({ migrated: true });
const ids = createSeededIds(2531);
const clock = createFakeClock(new Date(NOON));
const stripe = fakePayments();
let buying: FastifyInstance;
let notBuying: FastifyInstance;

beforeAll(async () => {
  buying = buildApp({ clock, ids: createSeededIds(2532), database: createDatabase(db.url), mode: "test", payments: { stripe, origin: ORIGIN } });
  notBuying = buildApp({ clock, ids: createSeededIds(2533), database: createDatabase(db.url), mode: "test" });
  await Promise.all([buying.ready(), notBuying.ready()]);
});
afterAll(async () => {
  await Promise.all([buying.close(), notBuying.close()]);
});

async function call(app: FastifyInstance, method: "GET" | "POST", as?: string, body?: unknown) {
  const response = await app.inject({ method, url: "/api/account/purchases", headers: as ? { "x-steelman-test-user": as } : {}, ...(body === undefined ? {} : { payload: body as object }) });
  return { status: response.statusCode, body: response.body ? response.json() : undefined };
}
const buy = (as: string | undefined, pack: unknown = "pack10", app = buying) => call(app, "POST", as, { pack });
const list = (as?: string, app = buying) => call(app, "GET", as);

const purchasesOf = async (person: string) =>
  (await db.client.query("select id, buyer, pack, credits, cents, price_version, state, stripe_session, stripe_payment, paid_at, created_at from credit_purchase where buyer = $1 order by id", [person])).rows;
const ledgerOf = async (person: string) => (await db.client.query("select * from credit_ledger where account_id = $1", [person])).rows;
const balanceOf = async (person: string): Promise<number> => (await db.client.query("select balance from credit_account where account_id = $1", [person])).rows[0]?.balance ?? 0;
const personRow = async (person: string) => (await db.client.query("select username, email from account where id = $1", [person])).rows[0] as { username: string; email: string };

const PACKS = [
  { id: "pack10", cents: 1000, credits: 90 },
  { id: "pack25", cents: 2500, credits: 235 },
  { id: "pack50", cents: 5000, credits: 495 },
];

describe("starting a purchase", () => {
  test("M4d-3, K-04: a signed-in person starts a purchase and gets Stripe's address, the purchase is written once, and Stripe is told only the price and the purchase's ID", async () => {
    const ada = await addAccount(db.client, ids, "pu_ada", { confirmed: true });
    const before = stripe.requests.length;

    const { status, body } = await buy(ada, "pack25");

    expect(status).toBe(200);
    expect(body).toEqual({ status: "started", purchase: expect.any(String), url: expect.stringMatching(/^https:\/\/checkout\.stripe\.test\/pay\/cs_fake_\d+$/) });
    const session = body.url.slice("https://checkout.stripe.test/pay/".length);
    expect(await purchasesOf(ada)).toEqual([
      {
        id: body.purchase,
        buyer: ada,
        pack: "pack25",
        credits: 235,
        cents: 2500,
        price_version: "2026-12-11-placeholder",
        state: "started",
        stripe_session: session,
        stripe_payment: null,
        paid_at: null,
        created_at: clock.now(),
      },
    ]);
    // The whole request Stripe was sent: the cents, the purchase's ID, and the service's own addresses, and nothing
    // about the person.
    const sent = stripe.requests.slice(before);
    expect(sent).toEqual([{ purchase: body.purchase, cents: 2500, credits: 235, successUrl: `${ORIGIN}/account?purchase=${body.purchase}`, cancelUrl: `${ORIGIN}/account` }]);
    const { username, email } = await personRow(ada);
    for (const told of [username, email, ada]) expect(JSON.stringify(sent)).not.toContain(told);
    // No credits move until Stripe says the payment went through (M4d-4).
    expect(await ledgerOf(ada)).toEqual([]);
    expect(await balanceOf(ada)).toBe(0);
  });

  test("M4d-3, K-04: signed out, both routes answer 401 and nothing is written", async () => {
    const before = stripe.requests.length;

    expect(await buy(undefined)).toEqual({ status: 401, body: { status: "refused", reason: "signed_out" } });
    expect(await list()).toEqual({ status: 401, body: { status: "refused", reason: "signed_out" } });
    expect(stripe.requests.length).toBe(before);
  });

  test("M4d-3, K-04: an unknown pack, or a body that isn't one pack's ID, answers 400 and writes nothing", async () => {
    const ben = await addAccount(db.client, ids, "pu_ben", { confirmed: true });
    const before = stripe.requests.length;

    expect(await buy(ben, "pack1000")).toEqual({ status: 400, body: { status: "refused", reason: "unknown_pack" } });
    expect((await buy(ben, 10)).status).toBe(400);
    expect((await call(buying, "POST", ben, { pack: "pack10", cents: 1 })).status).toBe(400);
    expect(await purchasesOf(ben)).toEqual([]);
    expect(stripe.requests.length).toBe(before);
  });

  test("M4d-3, K-04, J-06: a suspended person is refused as signed out, as everywhere else, and nothing is written", async () => {
    const cam = await addAccount(db.client, ids, "pu_cam", { confirmed: true });
    await db.client.query("update account set suspended_at = $2 where id = $1", [cam, clock.now()]);
    const before = stripe.requests.length;

    expect(await buy(cam)).toEqual({ status: 401, body: { status: "refused", reason: "signed_out" } });
    expect(await purchasesOf(cam)).toEqual([]);
    expect(stripe.requests.length).toBe(before);
  });

  test("M4d-3, K-04: a person may start 10 purchases an hour; the eleventh is refused, and an hour later they may start again", async () => {
    const dev = await addAccount(db.client, ids, "pu_dev", { confirmed: true });
    const start = clock.now();

    for (let n = 0; n < HOURLY_PURCHASES; n++) {
      if (n > 0) clock.advance(60_000);
      expect((await buy(dev)).status, `start ${n + 1}`).toBe(200);
    }
    const before = stripe.requests.length;
    expect(await buy(dev)).toEqual({ status: 429, body: { status: "refused", reason: "hourly_limit", limit: 10 } });
    expect(stripe.requests.length).toBe(before);
    expect(await purchasesOf(dev)).toHaveLength(10);

    // The first start leaves the hour: one more is allowed.
    clock.set(new Date(start.getTime() + 60 * 60_000 + 1));
    expect((await buy(dev)).status).toBe(200);
    expect(await buy(dev)).toMatchObject({ status: 429 });
  });

  test("M4d-3, K-04: Stripe failing answers 502 and leaves the purchase started, with no session and no credits", async () => {
    const eve = await addAccount(db.client, ids, "pu_eve", { confirmed: true });
    stripe.failWith("api_error");
    let answer;
    try {
      answer = await buy(eve, "pack50");
    } finally {
      stripe.failWith(null);
    }

    expect(answer).toEqual({ status: 502, body: { status: "failed", reason: "stripe_failed", purchase: expect.any(String) } });
    expect(await purchasesOf(eve)).toMatchObject([{ id: answer.body.purchase, pack: "pack50", cents: 5000, credits: 495, state: "started", stripe_session: null }]);
    expect(await ledgerOf(eve)).toEqual([]);
    expect(await balanceOf(eve)).toBe(0);
  });
});

describe("reading your purchases", () => {
  test("M4d-3, K-04: with Stripe set up, the list says buying is on, has the three packs, and holds the asker's own purchases, newest first", async () => {
    const fay = await addAccount(db.client, ids, "pu_fay", { confirmed: true });
    const gus = await addAccount(db.client, ids, "pu_gus", { confirmed: true });
    const firstAt = clock.now().toISOString();
    const first = (await buy(fay, "pack10")).body.purchase;
    clock.advance(60_000);
    const secondAt = clock.now().toISOString();
    const second = (await buy(fay, "pack50")).body.purchase;
    await buy(gus, "pack25");

    const { status, body } = await list(fay);

    expect(status).toBe(200);
    expect(body).toEqual({
      canBuy: true,
      packs: PACKS,
      purchases: [
        { purchase: second, pack: "pack50", credits: 495, cents: 5000, state: "started", createdAt: secondAt, paidAt: null },
        { purchase: first, pack: "pack10", credits: 90, cents: 1000, state: "started", createdAt: firstAt, paidAt: null },
      ],
    });
  });

  test("M4d-3, K-04: without Stripe's settings, starting a purchase isn't there, and the list says buying is off with no packs", async () => {
    const hal = await addAccount(db.client, ids, "pu_hal", { confirmed: true });

    expect(await buy(hal, "pack10", notBuying)).toEqual({ status: 404, body: { reason: "not_found" } });
    expect(await list(hal, notBuying)).toEqual({ status: 200, body: { canBuy: false, packs: [], purchases: [] } });
    expect(await purchasesOf(hal)).toEqual([]);
  });
});
