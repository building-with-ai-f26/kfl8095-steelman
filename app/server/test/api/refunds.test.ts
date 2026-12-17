import type { FastifyInstance } from "fastify";
import { sql } from "kysely";
import { afterAll, afterEach, beforeAll, describe, expect, test } from "vitest";
import { createFakeClock, createSeededIds } from "@steelman/shared/testing";
import { buildApp } from "../../src/app.ts";
import { grantCredits, spendCredits } from "../../src/credits.ts";
import { createDatabase } from "../../src/db/database.ts";
import type { Db } from "../../src/db/database.ts";
import { HOURLY_REFUNDS, MONTHLY_REFUNDS, finishUnansweredRefunds } from "../../src/payments/refunds.ts";
import type { RefundAlert } from "../../src/payments/refunds.ts";
import { fakePayments } from "../../src/payments/stripe.ts";
import { STRIPE_WEBHOOK_PATH } from "../../src/payments/webhook.ts";
import type { WebhookAlert } from "../../src/payments/webhook.ts";
import type { Trx } from "../../src/write-path.ts";
import { NOON, addAccount } from "../support/board.ts";
import { useTestDatabase } from "../support/database.ts";
import { WEBHOOK_SECRET, signed, stripeEvent } from "../support/stripe-events.ts";

// A refund the person asks for, and what deleting an account does to bought
// credits (K-04, M4d-6; plans/ai-buildout.md §7, "Expiry and refunds", and decision record
// 008). POST /api/account/purchases/:purchase/refund takes back what is
// unused of one of the person's own purchases, in one transaction, and only
// after the commit asks Stripe (here the fake) to send back the unused share
// of the cents, with the refund row's ID as the idempotency key. Stripe
// refusing gives the credits back once. A refund left unanswered is finished
// at the service's start and when the person opens their purchases. Deleting
// an account refunds nothing: its unused bought credits are written off with
// the granted ones (the builder's decision of December 12). Purchases are paid through the webhook, with
// events signed by the library's own helper.

const ORIGIN = "https://steelman.test";
const DAY = 24 * 60 * 60_000;
const db = useTestDatabase({ migrated: true });
const ids = createSeededIds(2611);
const clock = createFakeClock(new Date(NOON));
const stripe = fakePayments({ webhookSecret: WEBHOOK_SECRET });
const refundAlerts: RefundAlert[] = [];
const webhookAlerts: WebhookAlert[] = [];
let app: FastifyInstance;
let notBuying: FastifyInstance;
let kysely: Db;

beforeAll(async () => {
  app = buildApp({
    clock,
    ids: createSeededIds(2612),
    database: createDatabase(db.url),
    mode: "test",
    payments: { stripe, origin: ORIGIN, alerts: (line) => webhookAlerts.push(line), refundAlerts: (line) => refundAlerts.push(line) },
  });
  notBuying = buildApp({ clock, ids: createSeededIds(2613), database: createDatabase(db.url), mode: "test" });
  kysely = createDatabase(db.url);
  await Promise.all([app.ready(), notBuying.ready()]);
});
afterAll(async () => {
  await Promise.all([app.close(), notBuying.close()]);
  await kysely.destroy();
});
afterEach(() => {
  stripe.failRefundsWith(null);
  stripe.failFindsWith(null);
});

async function call(method: "GET" | "POST", url: string, as?: string, body?: unknown, to = app) {
  const response = await to.inject({ method, url, headers: as ? { "x-steelman-test-user": as } : {}, ...(body === undefined ? {} : { payload: body as object }) });
  return { status: response.statusCode, body: response.body ? response.json() : undefined };
}
const refund = (as: string | undefined, purchase: string, to = app) => call("POST", `/api/account/purchases/${purchase}/refund`, as, undefined, to);
const listOf = async (as: string) => (await call("GET", "/api/account/purchases", as)).body.purchases as Record<string, unknown>[];

/** Sends a body to the webhook, signed now by the app's clock. */
async function deliver(body: string) {
  const response = await app.inject({
    method: "POST",
    url: STRIPE_WEBHOOK_PATH,
    headers: { "content-type": "application/json; charset=utf-8", "stripe-signature": signed(body, clock.now()) },
    payload: body,
  });
  return response.statusCode;
}

/** A person whose purchase of the $10 pack (90 credits, 1000 cents) Stripe has said is paid. */
async function paid(name: string, person?: string) {
  const buyer = person ?? (await addAccount(db.client, ids, name, { confirmed: true }));
  const started = await call("POST", "/api/account/purchases", buyer, { pack: "pack10" });
  expect(started.status).toBe(200);
  const purchase: string = started.body.purchase;
  const session: string = (await db.client.query("select stripe_session from credit_purchase where id = $1", [purchase])).rows[0].stripe_session;
  const payment = `pi_test_${purchase}`;
  expect(await deliver(stripeEvent("checkout.session.completed", { object: { id: session, client_reference_id: purchase, payment_intent: payment } }))).toBe(200);
  return { person: buyer, purchase, payment };
}
type Bought = Awaited<ReturnType<typeof paid>>;

const asApp = <T>(work: (trx: Trx) => Promise<T>) =>
  kysely.transaction().execute(async (trx) => {
    await sql`set local role steelman_app`.execute(trx);
    return work(trx);
  });
const spend = (person: string, price: number) => asApp((trx) => spendCredits(trx, { account: person, price, at: clock.now() }));
const grant = (person: string, amount: number) => asApp((trx) => grantCredits(trx, { account: person, amount, causedBy: null, at: clock.now() }));

const ledgerOf = async (person: string) =>
  (await db.client.query("select reason, amount, purchase_id from credit_ledger where account_id = $1 order by id", [person])).rows as { reason: string; amount: number; purchase_id: string | null }[];
const balanceOf = async (person: string): Promise<number> => (await db.client.query("select balance from credit_account where account_id = $1", [person])).rows[0]?.balance ?? 0;
const refundsOf = async (purchase: string) =>
  (
    await db.client.query(
      "select id, credits, cents, stripe_refund, started_by, state, taken_by is not null as took, returned_by is not null as returned from credit_refund where purchase_id = $1 order by created_at, id",
      [purchase],
    )
  ).rows;
const requestsFor = (purchase: Bought) => stripe.refundRequests.filter((request) => request.payment === purchase.payment);
const refundEvent = (b: Bought, id: string, amount: number, object: Record<string, unknown> = {}, type?: string) =>
  stripeEvent("refund.created", { ...(type ? { type } : {}), object: { id, amount, payment_intent: b.payment, ...object } });
const services = () => ({ db: kysely, clock });
/** Stripe and the test's own collector of refund alerts, as the service is handed them. */
const refunding = { stripe, refundAlerts: (line: RefundAlert) => refundAlerts.push(line) };

describe("a refund the person asks for", () => {
  test("M4d-6, K-04: a refund of a part-used purchase takes back exactly the unused credits and asks the fake for the right cents once", async () => {
    const b = await paid("rf_ada");
    expect((await spend(b.person, 30)).status).toBe("spent");

    expect(await refund(b.person, b.purchase)).toEqual({ status: 200, body: { status: "refunded", credits: 60, cents: 666 } });

    const [row] = await refundsOf(b.purchase);
    expect(await refundsOf(b.purchase)).toEqual([{ id: row.id, credits: 60, cents: 666, stripe_refund: expect.stringMatching(/^re_fake_\d+$/), started_by: "person", state: "sent", took: true, returned: false }]);
    expect(requestsFor(b)).toEqual([{ refund: row.id, payment: b.payment, cents: 666 }]);
    expect(await ledgerOf(b.person)).toEqual([
      { reason: "purchase", amount: 90, purchase_id: b.purchase },
      { reason: "spend", amount: -30, purchase_id: null },
      { reason: "reversal", amount: -60, purchase_id: b.purchase },
    ]);
    expect(await balanceOf(b.person)).toBe(0);
    // Nothing is left to refund, and the list says so.
    expect(await refund(b.person, b.purchase)).toEqual({ status: 409, body: { status: "refused", reason: "nothing_unused" } });
    expect((await listOf(b.person)).find((p) => p.purchase === b.purchase)).toMatchObject({ unused: 0, refundable: false });
    expect(requestsFor(b)).toHaveLength(1);
  });

  test("M4d-6, K-04: Stripe refusing returns the credits once with one adjustment, says so with 502, and alerts with the refund's ID and the reason only", async () => {
    const b = await paid("rf_ben");
    expect((await spend(b.person, 30)).status).toBe("spent");
    stripe.failRefundsWith("invalid_request_error");
    const alertsBefore = refundAlerts.length;

    expect(await refund(b.person, b.purchase)).toEqual({ status: 502, body: { status: "failed", reason: "stripe_failed", credits: 60 } });

    const [row] = await refundsOf(b.purchase);
    expect(row).toMatchObject({ credits: 60, cents: 666, stripe_refund: null, started_by: "person", state: "failed", took: true, returned: true });
    expect(await ledgerOf(b.person)).toEqual([
      { reason: "purchase", amount: 90, purchase_id: b.purchase },
      { reason: "spend", amount: -30, purchase_id: null },
      { reason: "reversal", amount: -60, purchase_id: b.purchase },
      { reason: "adjustment", amount: 60, purchase_id: b.purchase },
    ]);
    expect(await balanceOf(b.person)).toBe(60);
    const alerts = refundAlerts.slice(alertsBefore);
    expect(alerts).toEqual([{ event: "credit_refund_failed", refund: row.id, reason: "invalid_request_error", message: expect.stringContaining(row.id) }]);
    expect(alerts[0]!.message).toMatch(/^[A-Z].*\.$/);
    for (const told of [b.person, b.purchase]) expect(JSON.stringify(alerts)).not.toContain(told);

    // Finishing unanswered refunds later returns nothing a second time, and the purchase can still be refunded.
    clock.advance(2 * 60_000);
    await finishUnansweredRefunds(services(), refunding);
    expect(await balanceOf(b.person)).toBe(60);
    expect((await listOf(b.person)).find((p) => p.purchase === b.purchase)).toMatchObject({ unused: 60, refundable: true });
    stripe.failRefundsWith(null);
    expect(await refund(b.person, b.purchase)).toEqual({ status: 200, body: { status: "refunded", credits: 60, cents: 666 } });
  });

  test("M4d-6, K-04: a Stripe that can't be reached leaves the credits taken and the refund asked, to be finished later", async () => {
    const b = await paid("rf_cal");
    stripe.failRefundsWith("api_connection_error", "unanswered");

    expect(await refund(b.person, b.purchase)).toEqual({ status: 502, body: { status: "failed", reason: "stripe_unanswered", credits: 90 } });

    expect(await refundsOf(b.purchase)).toMatchObject([{ credits: 90, cents: 1000, state: "asked", took: true, returned: false }]);
    expect(await balanceOf(b.person)).toBe(0);
  });

  test("M4d-6, K-04: a refund Stripe later reports as failed returns the credits once, and a repeat of the event changes nothing", async () => {
    const b = await paid("rf_dot");
    expect((await refund(b.person, b.purchase)).status).toBe(200);
    const [row] = await refundsOf(b.purchase);
    const failed = refundEvent(b, row.stripe_refund, 1000, { status: "failed", failure_reason: "expired_or_canceled_card", metadata: { credit_refund: row.id } }, "refund.failed");
    const alertsBefore = refundAlerts.length;

    expect(await deliver(failed)).toBe(200);
    expect(await deliver(failed)).toBe(200);
    // Stripe's update to the same refund, a new event, changes nothing more either.
    expect(await deliver(refundEvent(b, row.stripe_refund, 1000, { status: "failed", metadata: { credit_refund: row.id } }, "refund.updated"))).toBe(200);

    expect(await refundsOf(b.purchase)).toMatchObject([{ id: row.id, state: "failed", took: true, returned: true }]);
    expect((await ledgerOf(b.person)).map((entry) => [entry.reason, entry.amount])).toEqual([
      ["purchase", 90],
      ["reversal", -90],
      ["adjustment", 90],
    ]);
    expect(await balanceOf(b.person)).toBe(90);
    expect(refundAlerts.slice(alertsBefore)).toEqual([{ event: "credit_refund_failed", refund: row.id, reason: "expired_or_canceled_card", message: expect.any(String) }]);
  });

  test("M4d-6, K-04: Stripe's event for the app's own refund changes nothing, and one for a refund made in Stripe's dashboard takes its share", async () => {
    const b = await paid("rf_eli");
    expect((await spend(b.person, 30)).status).toBe("spent");
    expect((await refund(b.person, b.purchase)).status).toBe(200);
    const [row] = await refundsOf(b.purchase);
    const ledger = await ledgerOf(b.person);

    expect(await deliver(refundEvent(b, row.stripe_refund, 666, { metadata: { credit_refund: row.id } }))).toBe(200);
    expect(await deliver(refundEvent(b, row.stripe_refund, 666, { metadata: { credit_refund: row.id } }, "refund.updated"))).toBe(200);
    expect(await ledgerOf(b.person)).toEqual(ledger);
    expect(await refundsOf(b.purchase)).toEqual([row]);

    // The builder refunds the rest from the dashboard: 334 cents is 30.06 of 90 credits, rounded up to 31, but only 30
    // are left of the purchase once the spent 30 and the refunded 60 are counted.
    expect(await deliver(refundEvent(b, "re_test_dashboard_eli", 334))).toBe(200);
    expect((await refundsOf(b.purchase)).map((r) => [r.started_by, r.credits, r.cents]).sort()).toEqual([
      ["person", 60, 666],
      ["stripe", 30, 334],
    ]);
    expect(await balanceOf(b.person)).toBe(-30);
  });

  test("M4d-6, K-04: a dashboard refund taken first leaves the person's refund only the share Stripe still holds", async () => {
    const b = await paid("rf_fin");
    expect(await deliver(refundEvent(b, "re_test_dashboard_fin", 400))).toBe(200);
    expect(await balanceOf(b.person)).toBe(54);

    expect(await refund(b.person, b.purchase)).toEqual({ status: 200, body: { status: "refunded", credits: 54, cents: 600 } });
  });
});

describe("each refusal", () => {
  test("M4d-6, K-04: another person's purchase and an unknown one answer 404, signed out answers 401, and with buying off the route answers 404", async () => {
    const b = await paid("rf_gus");
    const other = await addAccount(db.client, ids, "rf_gus_other", { confirmed: true });

    expect(await refund(other, b.purchase)).toEqual({ status: 404, body: { reason: "not_found" } });
    expect(await refund(other, "AAAAAAAAAAAAAAAAAAAA")).toEqual({ status: 404, body: { reason: "not_found" } });
    expect(await refund(undefined, b.purchase)).toEqual({ status: 401, body: { status: "refused", reason: "signed_out" } });
    expect(await refund(b.person, b.purchase, notBuying)).toEqual({ status: 404, body: { reason: "not_found" } });
    expect(await refundsOf(b.purchase)).toEqual([]);
    expect(requestsFor(b)).toEqual([]);
  });

  test("M4d-6, K-04: a purchase not yet paid, one disputed, and one with nothing unused each have their own reason and 409", async () => {
    const hal = await addAccount(db.client, ids, "rf_hal", { confirmed: true });
    const started = await call("POST", "/api/account/purchases", hal, { pack: "pack10" });
    expect(await refund(hal, started.body.purchase)).toEqual({ status: 409, body: { status: "refused", reason: "not_paid" } });

    const disputed = await paid("rf_ivy");
    expect(await deliver(stripeEvent("charge.dispute.created", { object: { id: "du_test_ivy", payment_intent: disputed.payment } }))).toBe(200);
    // The dispute took the credits, so a grant gives the person something; the purchase still can't be refunded.
    await grant(disputed.person, 5);
    expect(await refund(disputed.person, disputed.purchase)).toEqual({ status: 409, body: { status: "refused", reason: "disputed" } });

    const spent = await paid("rf_jo");
    expect((await spend(spent.person, 90)).status).toBe("spent");
    expect(await refund(spent.person, spent.purchase)).toEqual({ status: 409, body: { status: "refused", reason: "nothing_unused" } });
    expect([...requestsFor(disputed), ...requestsFor(spent)]).toEqual([]);
  });

  test("M4d-6, K-04: a purchase paid 14 days ago or more answers too_late, and one paid a moment later can still be refunded", async () => {
    const late = await paid("rf_kai");
    clock.advance(1);
    const fine = await paid("rf_lou");
    clock.advance(14 * DAY - 1);

    expect(await refund(late.person, late.purchase)).toEqual({ status: 409, body: { status: "refused", reason: "too_late" } });
    expect((await refund(fine.person, fine.purchase)).status).toBe(200);
  });

  test("M4d-6, K-04: a person may ask for 10 refunds in an hour, and the eleventh is refused with 429", async () => {
    const b = await paid("rf_max");
    stripe.failRefundsWith("invalid_request_error");
    for (let n = 0; n < HOURLY_REFUNDS; n++) expect((await refund(b.person, b.purchase)).status).toBe(502);

    expect(await refund(b.person, b.purchase)).toEqual({ status: 429, body: { status: "refused", reason: "hourly_limit", limit: HOURLY_REFUNDS } });
    expect(requestsFor(b)).toHaveLength(HOURLY_REFUNDS);
    expect(await balanceOf(b.person)).toBe(90);

    clock.advance(60 * 60_000 + 1);
    stripe.failRefundsWith(null);
    expect((await refund(b.person, b.purchase)).status).toBe(200);
  });

  test("K-04: a person gets 3 refunds in 30 days, the fourth is refused with its credits kept, and one that failed doesn't count", async () => {
    const person = await addAccount(db.client, ids, "rf_loop", { confirmed: true });
    const failing = await paid("rf_loop", person);
    stripe.failRefundsWith("invalid_request_error");
    expect((await refund(person, failing.purchase)).status).toBe(502);
    stripe.failRefundsWith(null);
    expect((await refund(person, failing.purchase)).status).toBe(200);
    for (let n = 1; n < MONTHLY_REFUNDS; n++) expect((await refund(person, (await paid("rf_loop", person)).purchase)).status).toBe(200);

    const fourth = await paid("rf_loop", person);
    expect(await refund(person, fourth.purchase)).toEqual({ status: 429, body: { status: "refused", reason: "monthly_limit", limit: 3 } });
    expect(requestsFor(fourth)).toHaveLength(0);
    expect(await balanceOf(person)).toBe(90);

    clock.advance(30 * DAY + 1);
    expect((await refund(person, (await paid("rf_loop", person)).purchase)).status).toBe(200);
  });
});

describe("a refund left unanswered", () => {
  /** A refund asked of a Stripe that couldn't be reached, so its row is left asked with the credits taken. */
  async function unanswered(name: string) {
    const b = await paid(name);
    stripe.failRefundsWith("api_connection_error", "unanswered");
    expect((await refund(b.person, b.purchase)).body.reason).toBe("stripe_unanswered");
    stripe.failRefundsWith(null);
    const [row] = await refundsOf(b.purchase);
    return { ...b, row: row.id as string };
  }

  test("M4d-6, K-04: at the next start, one that Stripe already holds is only recorded, one it doesn't hold is sent again with the same key, and one more than a day old is marked failed", async () => {
    const old = await unanswered("rf_nia");
    clock.advance(DAY);
    const held = await unanswered("rf_oto");
    const missing = await unanswered("rf_pam");
    stripe.holdRefund(held.row, { payment: held.payment, stripeRefund: "re_test_held_oto", state: "succeeded" });
    clock.advance(2 * 60_000);
    // Under a minute old, this one may still be waiting for Stripe's answer, so it is left alone.
    const fresh = await unanswered("rf_quinn");
    const alertsBefore = refundAlerts.length;

    await finishUnansweredRefunds(services(), refunding);

    expect(await refundsOf(held.purchase)).toMatchObject([{ state: "sent", stripe_refund: "re_test_held_oto", returned: false }]);
    expect(requestsFor(held)).toHaveLength(1);
    expect(await refundsOf(missing.purchase)).toMatchObject([{ state: "sent", stripe_refund: expect.stringMatching(/^re_fake_/), returned: false }]);
    expect(requestsFor(missing)).toEqual([
      { refund: missing.row, payment: missing.payment, cents: 1000 },
      { refund: missing.row, payment: missing.payment, cents: 1000 },
    ]);
    expect(await refundsOf(old.purchase)).toMatchObject([{ state: "failed", took: true, returned: true }]);
    expect(requestsFor(old)).toHaveLength(1);
    expect(await balanceOf(old.person)).toBe(90);
    expect(await refundsOf(fresh.purchase)).toMatchObject([{ state: "asked" }]);
    expect(requestsFor(fresh)).toHaveLength(1);
    // Only the day-old one alerts. (An earlier test's unanswered refund, now a day old too, may also be failed here.)
    const alerted = refundAlerts.slice(alertsBefore).map((alert) => alert.refund);
    expect(alerted).toContain(old.row);
    for (const quiet of [held.row, missing.row, fresh.row]) expect(alerted).not.toContain(quiet);

    // Run again, nothing changes.
    await finishUnansweredRefunds(services(), refunding);
    expect(await balanceOf(old.person)).toBe(90);
    expect(await balanceOf(held.person)).toBe(0);
    expect(requestsFor(missing)).toHaveLength(2);
  });

  test("M4d-6, K-04: opening the purchases finishes the asker's own unanswered refunds and no one else's", async () => {
    const mine = await unanswered("rf_sam");
    const theirs = await unanswered("rf_tia");
    clock.advance(2 * 60_000);

    const list = await listOf(mine.person);

    expect(await refundsOf(mine.purchase)).toMatchObject([{ state: "sent" }]);
    expect(list.find((p) => p.purchase === mine.purchase)).toMatchObject({ unused: 0, refundable: false });
    expect(await refundsOf(theirs.purchase)).toMatchObject([{ state: "asked" }]);
  });
});

describe("deleting an account", () => {
  const usernameOf = async (person: string): Promise<string> => (await db.client.query("select username from account where id = $1", [person])).rows[0].username;

  test("M4d-6, K-04, M-07: deleting an account with a part-used purchase refunds nothing and writes off every credit left, bought and granted", async () => {
    const b = await paid("rf_uma");
    expect((await spend(b.person, 30)).status).toBe("spent");
    await grant(b.person, 5);
    const sent = stripe.refundRequests.length;

    expect(await call("POST", "/api/account/delete", b.person, { username: await usernameOf(b.person) })).toEqual({ status: 200, body: { status: "done" } });

    expect(await refundsOf(b.purchase)).toEqual([]);
    expect(stripe.refundRequests.length).toBe(sent);
    expect((await ledgerOf(b.person)).map((entry) => [entry.reason, entry.amount])).toEqual([
      ["purchase", 90],
      ["spend", -30],
      ["grant", 5],
      ["write_off", -65],
    ]);
    expect(await balanceOf(b.person)).toBe(0);
  });

  test("M4d-6, K-04, M-07: deleting an account with buying off writes everything off as before and asks Stripe nothing", async () => {
    const b = await paid("rf_vic");
    expect((await spend(b.person, 30)).status).toBe("spent");
    const sent = stripe.refundRequests.length;

    expect((await call("POST", "/api/account/delete", b.person, { username: await usernameOf(b.person) }, notBuying)).body).toEqual({ status: "done" });

    expect(await refundsOf(b.purchase)).toEqual([]);
    expect((await ledgerOf(b.person)).map((entry) => [entry.reason, entry.amount])).toEqual([
      ["purchase", 90],
      ["spend", -30],
      ["write_off", -60],
    ]);
    expect(stripe.refundRequests.length).toBe(sent);
  });

  test("M4d-6, K-04, M-07: an old purchase and a disputed one are written off too, the dispute's own row is all that stays, and nothing is alerted", async () => {
    const old = await paid("rf_wes");
    const disputed = await paid("rf_wes_2", old.person);
    expect(await deliver(stripeEvent("charge.dispute.created", { object: { id: "du_test_wes", payment_intent: disputed.payment } }))).toBe(200);
    clock.advance(20 * DAY);
    const alertsBefore = refundAlerts.length;

    expect((await call("POST", "/api/account/delete", old.person, { username: await usernameOf(old.person) })).body).toEqual({ status: "done" });

    expect(await refundsOf(old.purchase)).toEqual([]);
    expect((await refundsOf(disputed.purchase)).map((r) => r.started_by)).toEqual(["dispute"]);
    expect(requestsFor(old)).toEqual([]);
    expect(requestsFor(disputed)).toEqual([]);
    expect((await ledgerOf(old.person)).map((entry) => entry.reason).at(-1)).toBe("write_off");
    expect(await balanceOf(old.person)).toBe(0);
    expect(refundAlerts.slice(alertsBefore)).toEqual([]);
  });
});
