import type { FastifyInstance } from "fastify";
import { afterAll, afterEach, beforeAll, describe, expect, test } from "vitest";
import { createFakeClock, createSeededIds } from "@steelman/shared/testing";
import { buildApp } from "../../src/app.ts";
import { createDatabase } from "../../src/db/database.ts";
import type { Db } from "../../src/db/database.ts";
import { finishStartedPurchases } from "../../src/payments/recover.ts";
import type { RecoveredAlert } from "../../src/payments/recover.ts";
import type { RefundAlert } from "../../src/payments/refunds.ts";
import { fakePayments, stripePayments } from "../../src/payments/stripe.ts";
import { STRIPE_WEBHOOK_PATH } from "../../src/payments/webhook.ts";
import type { WebhookAlert } from "../../src/payments/webhook.ts";
import { NOON, addAccount } from "../support/board.ts";
import { useTestDatabase } from "../support/database.ts";
import { WEBHOOK_SECRET, signed, stripeEvent } from "../support/stripe-events.ts";

// A payment whose message from Stripe never reached the service (K-04, the audit of December 16; payments/recover.ts).
// Credits come only from Stripe's webhook, so a lost one left a buyer charged with no credits and nobody told. Now the
// service asks Stripe about a purchase still started a minute later, when its buyer opens their purchases and when the
// service starts. Every session here is the fake's.

const DAY = 24 * 60 * 60_000;
const db = useTestDatabase({ migrated: true });
const ids = createSeededIds(6101);
const clock = createFakeClock(new Date(NOON));
const stripe = fakePayments({ webhookSecret: WEBHOOK_SECRET });
const recovered: RecoveredAlert[] = [];
const refused: WebhookAlert[] = [];
const refundAlerts: RefundAlert[] = [];
let app: FastifyInstance;
let kysely: Db;

beforeAll(async () => {
  app = buildApp({
    clock,
    ids: createSeededIds(6102),
    database: createDatabase(db.url),
    mode: "test",
    payments: { stripe, origin: "https://steelman.test", alerts: (line) => refused.push(line), refundAlerts: (line) => refundAlerts.push(line), recoveredAlerts: (line) => recovered.push(line) },
  });
  kysely = createDatabase(db.url);
  await app.ready();
});
afterAll(async () => {
  await app.close();
  await kysely.destroy();
});
afterEach(() => {
  stripe.failLookupsWith(null);
  recovered.length = refused.length = refundAlerts.length = 0;
});

/** A person and a purchase of the $10 pack (90 credits) they started. */
async function started(name: string) {
  const person = await addAccount(db.client, ids, name, { confirmed: true });
  const response = await app.inject({ method: "POST", url: "/api/account/purchases", headers: { "x-steelman-test-user": person }, payload: { pack: "pack10" } });
  const purchase: string = response.json().purchase;
  const session: string = (await db.client.query("select stripe_session from credit_purchase where id = $1", [purchase])).rows[0].stripe_session;
  return { person, purchase, session };
}
type Started = Awaited<ReturnType<typeof started>>;

/** What Stripe holds for the session: paid, unless a field says otherwise, and expiring a day after it was made. */
const hold = (b: Started, fields: Record<string, unknown> = {}) =>
  stripe.sessions.set(b.session, {
    id: b.session,
    client_reference_id: b.purchase,
    status: "complete",
    payment_status: "paid",
    amount_total: 1000,
    currency: "usd",
    payment_intent: `pi_test_${b.purchase}`,
    expires_at: Math.floor((clock.now().getTime() + DAY) / 1000),
    ...fields,
  });

const listOf = async (person: string) => (await app.inject({ method: "GET", url: "/api/account/purchases", headers: { "x-steelman-test-user": person } })).json().purchases as Record<string, unknown>[];
const balanceOf = async (person: string): Promise<number> => (await db.client.query("select balance from credit_account where account_id = $1", [person])).rows[0]?.balance ?? 0;
const purchaseRows = async (person: string) => (await db.client.query("select amount from credit_ledger where account_id = $1 and reason = 'purchase'", [person])).rows;
const atStart = () => finishStartedPurchases({ db: kysely, clock, ids: createSeededIds(6103) }, { stripe, alerts: (line) => refused.push(line), refundAlerts: (line) => refundAlerts.push(line), recoveredAlerts: (line) => recovered.push(line) });

describe("a payment whose webhook was lost", () => {
  test("K-04: opening your purchases a minute later adds the credits once, dates the payment, and alerts the builder", async () => {
    const b = await started("lp_ada");
    hold(b);
    expect(await listOf(b.person)).toMatchObject([{ state: "started" }]);
    clock.advance(60_001);

    expect(await listOf(b.person)).toMatchObject([{ state: "paid", unused: 90, paidAt: clock.now().toISOString(), refundable: true }]);

    expect(await balanceOf(b.person)).toBe(90);
    expect(recovered).toMatchObject([{ event: "stripe_payment_recovered", purchase: b.purchase }]);
    await Promise.all([listOf(b.person), listOf(b.person)]);
    expect(await purchaseRows(b.person)).toEqual([{ amount: 90 }]);
    expect(recovered).toHaveLength(1);
  });

  test("K-04: two lists at once add the credits once, and the webhook that comes late after all adds nothing", async () => {
    const b = await started("lp_ben");
    hold(b);
    clock.advance(60_001);

    await Promise.all(Array.from({ length: 4 }, () => listOf(b.person)));
    const body = stripeEvent("checkout.session.completed", { object: { id: b.session, client_reference_id: b.purchase, payment_intent: `pi_test_${b.purchase}` } });
    const late = await app.inject({ method: "POST", url: STRIPE_WEBHOOK_PATH, headers: { "content-type": "application/json", "stripe-signature": signed(body, clock.now()) }, payload: body });

    expect(late.statusCode).toBe(200);
    expect(await purchaseRows(b.person)).toEqual([{ amount: 90 }]);
    expect(recovered).toHaveLength(1);
  });

  test("K-04: a payment found days later counts from when its session ended, so the refund window isn't stretched", async () => {
    const b = await started("lp_cal");
    hold(b);
    const ended = Math.floor((clock.now().getTime() + DAY) / 1000) * 1000;
    clock.advance(20 * DAY);

    expect(await listOf(b.person)).toMatchObject([{ state: "paid", paidAt: new Date(ended).toISOString(), refundable: false }]);
  });

  test("K-04: the service's start finds everyone's, and a second start finds nothing more", async () => {
    const one = await started("lp_dee");
    const two = await started("lp_eli");
    hold(one);
    hold(two);
    clock.advance(60_001);

    expect(await atStart()).toMatchObject({ paid: 2 });
    expect(await atStart()).toMatchObject({ paid: 0 });

    expect([await balanceOf(one.person), await balanceOf(two.person)]).toEqual([90, 90]);
  });

  test("K-04: a payment found for an account deleted meanwhile is refunded in full, as the webhook does", async () => {
    const b = await started("lp_fay");
    hold(b);
    await db.client.query("update account set deleted_at = $2 where id = $1", [b.person, clock.now()]);
    clock.advance(60_001);

    await atStart();

    expect(await balanceOf(b.person)).toBe(0);
    expect(stripe.refundRequests.filter((request) => request.payment === `pi_test_${b.purchase}`)).toMatchObject([{ cents: 1000 }]);
    expect(refundAlerts).toMatchObject([{ event: "credit_refund_after_deletion" }]);
  });
});

describe("a purchase that wasn't paid", () => {
  test("K-04: one whose session ended unpaid is marked expired and not asked about again, and one still open is left started", async () => {
    const ended = await started("lp_gus");
    const open = await started("lp_hal");
    hold(ended, { status: "expired", payment_status: "unpaid", payment_intent: null });
    hold(open, { status: "open", payment_status: "unpaid", payment_intent: null });
    clock.advance(60_001);

    expect(await listOf(ended.person)).toMatchObject([{ state: "expired" }]);
    expect(await listOf(open.person)).toMatchObject([{ state: "started" }]);
    const asked = stripe.lookups.length;
    await listOf(ended.person);

    expect(stripe.lookups).toHaveLength(asked);
    expect([await balanceOf(ended.person), await balanceOf(open.person)]).toEqual([0, 0]);
    expect(recovered).toEqual([]);
  });

  test("K-04: a session paid for another amount adds nothing and alerts the builder", async () => {
    const b = await started("lp_ida");
    hold(b, { amount_total: 100 });
    clock.advance(60_001);

    expect(await listOf(b.person)).toMatchObject([{ state: "started" }]);

    expect(refused).toMatchObject([{ event: "stripe_webhook_refused", reason: "wrong_amount" }]);
    expect(await balanceOf(b.person)).toBe(0);
  });

  test("K-04: Stripe failing to answer still shows the list, with the purchase started", async () => {
    const b = await started("lp_jo");
    hold(b);
    clock.advance(60_001);
    stripe.failLookupsWith("api_connection_error");

    expect(await listOf(b.person)).toMatchObject([{ state: "started" }]);
  });
});

describe("the real client", () => {
  test("K-04: a lookup reads the session by its ID and answers a failure by its type only", async () => {
    const urls: string[] = [];
    let status = 200;
    const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      urls.push(`${init?.method ?? "GET"} ${input instanceof Request ? input.url : String(input)}`);
      const body = status === 200 ? { id: "cs_test_1", object: "checkout.session", status: "complete" } : { error: { type: "invalid_request_error", message: "No such session: cs_test_1" } };
      return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
    }) as typeof globalThis.fetch;
    const real = stripePayments(["sk", "test", "standin"].join("_"), { fetch });

    expect(await real.findCheckout!("cs_test_1")).toMatchObject({ status: "found", session: { id: "cs_test_1", status: "complete" } });
    status = 404;
    expect(await real.findCheckout!("cs_test_1")).toEqual({ status: "failed", reason: "invalid_request_error" });
    expect(urls[0]).toBe("GET https://api.stripe.com/v1/checkout/sessions/cs_test_1");
  });
});
