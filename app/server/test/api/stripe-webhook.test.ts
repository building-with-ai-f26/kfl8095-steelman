import type { FastifyInstance } from "fastify";
import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createFakeClock, createSeededIds } from "@steelman/shared/testing";
import { buildApp } from "../../src/app.ts";
import { spendCredits } from "../../src/credits.ts";
import { createDatabase } from "../../src/db/database.ts";
import { marginReport } from "../../src/payments/margin.ts";
import type { Db } from "../../src/db/database.ts";
import { fakePayments } from "../../src/payments/stripe.ts";
import { STRIPE_WEBHOOK_PATH, WEBHOOK_BODY_MOST } from "../../src/payments/webhook.ts";
import type { WebhookAlert } from "../../src/payments/webhook.ts";
import type { Trx } from "../../src/write-path.ts";
import { NOON, addAccount } from "../support/board.ts";
import { useTestDatabase } from "../support/database.ts";
import { WEBHOOK_SECRET, signed, stripeEvent } from "../support/stripe-events.ts";

// Stripe's webhook (K-04, M4d-4; plans/ai-buildout.md §4, "Credits, step by
// step", and decision record 008). POST /api/stripe/webhook reads the body's
// exact bytes, checks Stripe's signature on them against the app's clock, and
// then: a paid Checkout session adds its purchase's credits once; an expired
// one marks its purchase expired; a refund or a dispute that the app didn't
// start takes back its share of the purchase's credits; and a dispute won
// gives them back. Each body is a stored fixture in Stripe's documented shape,
// signed with the library's own helper (test/support/stripe-events.ts). The
// fake clock stands at November 16, 2026, well before the computer's own
// date, so every accepted signature here shows the check reads the app's
// clock.

const ORIGIN = "https://steelman.test";
const db = useTestDatabase({ migrated: true });
const ids = createSeededIds(2541);
const clock = createFakeClock(new Date(NOON));
const stripe = fakePayments({ webhookSecret: WEBHOOK_SECRET });
const alerts: WebhookAlert[] = [];
let app: FastifyInstance;
let notBuying: FastifyInstance;
let kysely: Db;

beforeAll(async () => {
  app = buildApp({ clock, ids: createSeededIds(2542), database: createDatabase(db.url), mode: "test", payments: { stripe, origin: ORIGIN, alerts: (line) => alerts.push(line) } });
  notBuying = buildApp({ clock, ids: createSeededIds(2543), database: createDatabase(db.url), mode: "test" });
  kysely = createDatabase(db.url);
  await Promise.all([app.ready(), notBuying.ready()]);
});
afterAll(async () => {
  await Promise.all([app.close(), notBuying.close()]);
  await kysely.destroy();
});

/** Sends a body to the webhook, signed now by the app's clock unless the test says otherwise. */
async function deliver(body: string, { at = clock.now(), secret = WEBHOOK_SECRET, header, to = app }: { at?: Date; secret?: string; header?: string | null; to?: FastifyInstance } = {}) {
  const signature = header === undefined ? signed(body, at, secret) : header;
  const response = await to.inject({
    method: "POST",
    url: STRIPE_WEBHOOK_PATH,
    headers: { "content-type": "application/json; charset=utf-8", ...(signature === null ? {} : { "stripe-signature": signature }) },
    payload: body,
  });
  return { status: response.statusCode, body: response.body ? response.json() : undefined };
}

/** A person, and one purchase they started of a pack, with its Checkout session from the fake. */
async function started(name: string, pack = "pack10") {
  const person = await addAccount(db.client, ids, name, { confirmed: true });
  const response = await app.inject({ method: "POST", url: "/api/account/purchases", headers: { "x-steelman-test-user": person }, payload: { pack } });
  expect(response.statusCode).toBe(200);
  const purchase: string = response.json().purchase;
  const session: string = (await db.client.query("select stripe_session from credit_purchase where id = $1", [purchase])).rows[0].stripe_session;
  return { person, purchase, session, payment: `pi_test_${purchase}` };
}
type Bought = Awaited<ReturnType<typeof started>>;

/** The session's completed event for a purchase, paid unless a field says otherwise. */
const completed = (b: Bought, object: Record<string, unknown> = {}, extra: { id?: string; type?: string; livemode?: boolean } = {}) =>
  stripeEvent("checkout.session.completed", { ...extra, object: { id: b.session, client_reference_id: b.purchase, payment_intent: b.payment, ...object } });

/** A person whose purchase of the $10 pack (90 credits, 1000 cents) is paid. */
async function paid(name: string): Promise<Bought> {
  const b = await started(name);
  expect((await deliver(completed(b))).status).toBe(200);
  return b;
}

const refund = (b: Bought, id: string, amount: number, object: Record<string, unknown> = {}) =>
  stripeEvent("refund.created", { object: { id, amount, payment_intent: b.payment, ...object } });
const dispute = (b: Bought, kind: "charge.dispute.created" | "charge.dispute.closed", id: string, object: Record<string, unknown> = {}) =>
  stripeEvent(kind, { object: { id, payment_intent: b.payment, ...object } });

const ledgerOf = async (person: string) =>
  (await db.client.query("select reason, amount, caused_by, purchase_id from credit_ledger where account_id = $1 order by id", [person])).rows;
const balanceOf = async (person: string): Promise<number> => (await db.client.query("select balance from credit_account where account_id = $1", [person])).rows[0]?.balance ?? 0;
const purchaseRow = async (purchase: string) =>
  (await db.client.query("select state, stripe_session, stripe_payment, paid_at, expired_at, credits_expire_at, disputed_at from credit_purchase where id = $1", [purchase])).rows[0];
const refundsOf = async (purchase: string) =>
  (await db.client.query("select credits, cents, stripe_refund, stripe_dispute, started_by, state, taken_by is not null as took, returned_by is not null as returned from credit_refund where purchase_id = $1 order by created_at, id", [purchase])).rows;
const eventCount = async () => Number((await db.client.query("select count(*) as n from stripe_event")).rows[0].n);
const alertsSince = (n: number) => alerts.slice(n);

const OK = { status: 200, body: { received: true } };

describe("a payment", () => {
  test("M4d-4, K-04: a paid session adds the purchase's credits once, marks it paid with its payment and an expiry 12 months on, and a second delivery adds nothing", async () => {
    const b = await started("wh_ada");
    const body = completed(b);

    expect(await deliver(body)).toEqual(OK);

    expect(await ledgerOf(b.person)).toEqual([{ reason: "purchase", amount: 90, caused_by: b.person, purchase_id: b.purchase }]);
    expect(await balanceOf(b.person)).toBe(90);
    expect(await purchaseRow(b.purchase)).toEqual({
      state: "paid",
      stripe_session: b.session,
      stripe_payment: b.payment,
      paid_at: clock.now(),
      expired_at: null,
      credits_expire_at: new Date("2027-11-16T12:00:00Z"),
      disputed_at: null,
    });
    const id = JSON.parse(body).id;
    expect((await db.client.query("select type, received_at from stripe_event where id = $1", [id])).rows).toEqual([{ type: "checkout.session.completed", received_at: clock.now() }]);

    // Stripe sends the same event again, signed afresh a minute later.
    clock.advance(60_000);
    expect(await deliver(body)).toEqual(OK);
    expect(await ledgerOf(b.person)).toHaveLength(1);
    expect(await balanceOf(b.person)).toBe(90);
  });

  test("M4d-4, K-04: a second event for a purchase already paid, such as the later payment-succeeded event, adds nothing", async () => {
    const b = await paid("wh_ben");

    expect(await deliver(completed(b, {}, { type: "checkout.session.async_payment_succeeded" }))).toEqual(OK);
    expect(await deliver(completed(b))).toEqual(OK);

    expect(await ledgerOf(b.person)).toHaveLength(1);
    expect(await balanceOf(b.person)).toBe(90);
  });

  test("M4d-4, K-04: a session that completes unpaid adds nothing, and its later payment-succeeded event adds the credits", async () => {
    const b = await started("wh_cam");

    expect(await deliver(completed(b, { payment_status: "unpaid" }))).toEqual(OK);
    expect(await ledgerOf(b.person)).toEqual([]);
    expect((await purchaseRow(b.purchase)).state).toBe("started");

    expect(await deliver(completed(b, {}, { type: "checkout.session.async_payment_succeeded" }))).toEqual(OK);
    expect(await ledgerOf(b.person)).toEqual([{ reason: "purchase", amount: 90, caused_by: b.person, purchase_id: b.purchase }]);
  });

  test("M4d-4, K-04: an expired session marks a started purchase expired, and one for a paid purchase changes nothing", async () => {
    const open = await started("wh_dev");
    const expired = (b: Bought) => stripeEvent("checkout.session.expired", { object: { id: b.session, client_reference_id: b.purchase } });

    expect(await deliver(expired(open))).toEqual(OK);
    expect(await purchaseRow(open.purchase)).toMatchObject({ state: "expired", expired_at: clock.now(), paid_at: null });

    const done = await paid("wh_dev2");
    expect(await deliver(expired(done))).toEqual(OK);
    expect(await purchaseRow(done.purchase)).toMatchObject({ state: "paid", expired_at: null });
    expect(await balanceOf(done.person)).toBe(90);
  });

  test("M4d-4, K-04: a wrong amount, currency, or mode adds nothing, answers 200, and prints the alert with only the event's ID, its type, and the reason", async () => {
    const b = await started("wh_eve");
    const from = alerts.length;
    const wrong = [
      completed(b, { amount_total: 100 }),
      completed(b, { currency: "eur" }),
      completed(b, {}, { livemode: true }),
      completed(b, { client_reference_id: "NoSuchPurchase000000" }),
      completed(b, { id: "cs_test_someone_elses_session" }),
    ];

    for (const body of wrong) expect(await deliver(body)).toEqual(OK);

    expect(await ledgerOf(b.person)).toEqual([]);
    expect((await purchaseRow(b.purchase)).state).toBe("started");
    expect(alertsSince(from)).toEqual(
      wrong.map((body, n) => ({
        event: "stripe_webhook_refused",
        stripeEvent: JSON.parse(body).id,
        stripeType: "checkout.session.completed",
        reason: ["wrong_amount", "wrong_currency", "wrong_mode", "unknown_purchase", "wrong_session"][n],
      })),
    );
    // The buyer's email is in the session, and no alert holds it.
    expect(JSON.stringify(alertsSince(from))).not.toContain("buyer@example.com");
  });

  test("M4d-4, K-04: an event of a kind the app doesn't use answers 200 and writes nothing", async () => {
    const before = await eventCount();
    const from = alerts.length;

    expect(await deliver(stripeEvent("refund.created", { type: "charge.refunded", object: { object: "charge" } }))).toEqual(OK);
    expect(await deliver(stripeEvent("checkout.session.completed", { type: "customer.created", object: { object: "customer" } }))).toEqual(OK);

    expect(await eventCount()).toBe(before);
    expect(alertsSince(from)).toEqual([]);
  });
});

describe("refusals", () => {
  test("M4d-4, K-04: a wrong signature, a signature older than five minutes, a body changed by one byte, and no signature each answer 400, add nothing, and alert", async () => {
    const b = await started("wh_fay");
    const body = completed(b);
    const from = alerts.length;

    const otherSecret = `${"whsec"}_${"o".repeat(32)}`;
    expect(await deliver(body, { secret: otherSecret })).toEqual({ status: 400, body: { reason: "bad_signature" } });
    expect(await deliver(body, { at: new Date(clock.now().getTime() - 301_000) })).toEqual({ status: 400, body: { reason: "bad_signature" } });
    const header = signed(body, clock.now());
    expect(await deliver(body.replace('"amount_total": 1000', '"amount_total": 1001'), { header })).toEqual({ status: 400, body: { reason: "bad_signature" } });
    expect(await deliver(body, { header: null })).toEqual({ status: 400, body: { reason: "bad_signature" } });

    expect(await ledgerOf(b.person)).toEqual([]);
    expect((await purchaseRow(b.purchase)).state).toBe("started");
    // An unchecked body is never read, so these alerts name no event.
    expect(alertsSince(from)).toEqual([
      { event: "stripe_webhook_refused", stripeEvent: null, stripeType: null, reason: "signature_mismatch" },
      { event: "stripe_webhook_refused", stripeEvent: null, stripeType: null, reason: "timestamp_outside_tolerance" },
      { event: "stripe_webhook_refused", stripeEvent: null, stripeType: null, reason: "signature_mismatch" },
      { event: "stripe_webhook_refused", stripeEvent: null, stripeType: null, reason: "no_signature" },
    ]);

    // Signed four minutes ago by the app's clock, the same body is still accepted.
    expect(await deliver(body, { at: new Date(clock.now().getTime() - 240_000) })).toEqual(OK);
    expect(await balanceOf(b.person)).toBe(90);
  });

  test("M4d-4, K-04: a body over the webhook's limit is refused with 413 and adds nothing", async () => {
    const b = await started("wh_gus");
    const event = JSON.parse(completed(b));
    event.data.object.metadata = { padding: "x".repeat(WEBHOOK_BODY_MOST) };
    const body = JSON.stringify(event);

    expect((await deliver(body)).status).toBe(413);
    expect(await ledgerOf(b.person)).toEqual([]);
  });

  test("M4d-4, K-04: without Stripe's settings the webhook isn't there", async () => {
    const b = await started("wh_hal");

    expect((await deliver(completed(b), { to: notBuying })).status).toBe(404);
    expect(await ledgerOf(b.person)).toEqual([]);
  });

  test("M4d-4, K-04: when the database can't be reached, the webhook answers 503 so Stripe sends the event again", async () => {
    const broken = createDatabase("postgres://nobody@127.0.0.1:9/none");
    const unreachable = buildApp({ clock, ids: createSeededIds(2544), database: broken, mode: "test", payments: { stripe, origin: ORIGIN, alerts: () => {} } });
    try {
      const b = await started("wh_ivy");
      expect((await deliver(completed(b), { to: unreachable })).status).toBe(503);
      expect(await ledgerOf(b.person)).toEqual([]);
    } finally {
      await unreachable.close();
    }
  });
});

describe("refunds and disputes the app didn't start", () => {
  test("M4d-4, K-04: a full refund takes every credit back with one reversal for the purchase, once", async () => {
    const b = await paid("wh_jan");
    const body = refund(b, "re_test_full_jan", 1000);

    expect(await deliver(body)).toEqual(OK);
    expect(await deliver(body)).toEqual(OK);
    // Stripe's later update to the same refund takes nothing more.
    expect(await deliver(stripeEvent("refund.created", { type: "refund.updated", object: { id: "re_test_full_jan", amount: 1000, payment_intent: b.payment } }))).toEqual(OK);

    expect(await ledgerOf(b.person)).toEqual([
      { reason: "purchase", amount: 90, caused_by: b.person, purchase_id: b.purchase },
      { reason: "reversal", amount: -90, caused_by: null, purchase_id: b.purchase },
    ]);
    expect(await balanceOf(b.person)).toBe(0);
    expect(await refundsOf(b.purchase)).toEqual([{ credits: 90, cents: 1000, stripe_refund: "re_test_full_jan", stripe_dispute: null, started_by: "stripe", state: "sent", took: true, returned: false }]);
  });

  test("M4d-4, K-04: a partial refund takes the same share of the credits, rounded up", async () => {
    const b = await paid("wh_kit");

    // 333 of 1000 cents is 29.97 of 90 credits, which rounds up to 30.
    expect(await deliver(refund(b, "re_test_part_kit", 333))).toEqual(OK);

    expect(await balanceOf(b.person)).toBe(60);
    expect(await refundsOf(b.purchase)).toMatchObject([{ credits: 30, cents: 333, started_by: "stripe", state: "sent" }]);
  });

  test("M4d-4, K-04: partial refunds never take more in total than the purchase held", async () => {
    const b = await paid("wh_lea");

    // Rounded up one by one these are 30, 30, and 31, which would come to 91 of 90.
    for (const [n, cents] of [333, 333, 334].entries()) expect(await deliver(refund(b, `re_test_lea_${n}`, cents))).toEqual(OK);

    expect((await refundsOf(b.purchase)).map((row) => row.credits)).toEqual([30, 30, 30]);
    expect(await balanceOf(b.person)).toBe(0);
    expect((await ledgerOf(b.person)).filter((row) => row.reason === "reversal").reduce((sum, row) => sum + row.amount, 0)).toBe(-90);
  });

  test("M4d-4, K-04: a refund of credits already spent leaves the balance below zero, where a spend is refused", async () => {
    const b = await paid("wh_max");
    const spend = (price: number) =>
      kysely.transaction().execute(async (trx: Trx) => {
        await sql`set local role steelman_app`.execute(trx);
        return spendCredits(trx, { account: b.person, price, at: clock.now() });
      });
    expect((await spend(80)).status).toBe("spent");

    expect(await deliver(refund(b, "re_test_full_max", 1000))).toEqual(OK);

    expect(await balanceOf(b.person)).toBe(-80);
    expect(await spend(1)).toEqual({ status: "short", balance: -80 });
  });

  test("M4d-4, K-04: a refund that names one of the app's own refund rows only records Stripe's refund ID on it", async () => {
    const b = await paid("wh_ned");
    const own = ids.itemId();
    await db.client.query(
      "insert into credit_refund (id, purchase_id, credits, cents, started_by, state, created_at, updated_at) values ($1, $2, 60, 666, 'person', 'asked', $3, $3)",
      [own, b.purchase, clock.now()],
    );

    expect(await deliver(refund(b, "re_test_own_ned", 666, { metadata: { credit_refund: own } }))).toEqual(OK);

    expect(await refundsOf(b.purchase)).toEqual([{ credits: 60, cents: 666, stripe_refund: "re_test_own_ned", stripe_dispute: null, started_by: "person", state: "asked", took: false, returned: false }]);
    expect(await ledgerOf(b.person)).toHaveLength(1);
    expect(await balanceOf(b.person)).toBe(90);
  });

  test("M4d-4, K-04: a refund for a payment the app hasn't seen paid answers 503 and adds nothing, and Stripe's next try takes its share", async () => {
    const b = await started("wh_ola");
    const body = refund(b, "re_test_early_ola", 1000);

    expect((await deliver(body)).status).toBe(503);
    expect(await refundsOf(b.purchase)).toEqual([]);

    expect(await deliver(completed(b))).toEqual(OK);
    expect(await deliver(body)).toEqual(OK);
    expect(await balanceOf(b.person)).toBe(0);
  });

  test("M4d-4, K-04: a dispute takes back what is left of the purchase's credits and marks it disputed, and winning returns them once", async () => {
    const b = await paid("wh_pia");
    expect(await deliver(refund(b, "re_test_part_pia", 500))).toEqual(OK);
    expect(await balanceOf(b.person)).toBe(45);

    const opened = dispute(b, "charge.dispute.created", "du_test_pia", { amount: 500 });
    expect(await deliver(opened)).toEqual(OK);
    expect(await deliver(opened)).toEqual(OK);

    expect(await balanceOf(b.person)).toBe(0);
    expect((await purchaseRow(b.purchase)).disputed_at).toEqual(clock.now());
    expect(await refundsOf(b.purchase)).toMatchObject([
      { credits: 45, stripe_refund: "re_test_part_pia", started_by: "stripe" },
      { credits: 45, cents: 500, stripe_refund: null, stripe_dispute: "du_test_pia", started_by: "dispute", state: "open", took: true, returned: false },
    ]);

    const won = dispute(b, "charge.dispute.closed", "du_test_pia", { amount: 500, status: "won" });
    expect(await deliver(won)).toEqual(OK);
    expect(await deliver(dispute(b, "charge.dispute.closed", "du_test_pia", { amount: 500, status: "won" }))).toEqual(OK);

    expect(await balanceOf(b.person)).toBe(45);
    expect((await ledgerOf(b.person)).map((row) => [row.reason, row.amount])).toEqual([
      ["purchase", 90],
      ["reversal", -45],
      ["reversal", -45],
      ["adjustment", 45],
    ]);
    expect(await refundsOf(b.purchase)).toMatchObject([{ state: "sent" }, { stripe_dispute: "du_test_pia", state: "won", returned: true }]);
  });

  test("M4d-4, K-04: a dispute that closes any other way changes nothing", async () => {
    const b = await paid("wh_quin");
    expect(await deliver(dispute(b, "charge.dispute.created", "du_test_quin"))).toEqual(OK);

    expect(await deliver(dispute(b, "charge.dispute.closed", "du_test_quin", { status: "lost" }))).toEqual(OK);

    expect(await balanceOf(b.person)).toBe(0);
    expect(await refundsOf(b.purchase)).toMatchObject([{ credits: 90, stripe_dispute: "du_test_quin", state: "lost", returned: false }]);
  });

  test("K-04: a card inquiry that closes without becoming a dispute gives the credits back once", async () => {
    const b = await paid("wh_inquiry");
    expect(await deliver(dispute(b, "charge.dispute.created", "du_test_inquiry", { status: "warning_needs_response" }))).toEqual(OK);
    expect(await balanceOf(b.person)).toBe(0);

    for (let n = 0; n < 2; n++) expect(await deliver(dispute(b, "charge.dispute.closed", "du_test_inquiry", { status: "warning_closed" }))).toEqual(OK);

    expect(await balanceOf(b.person)).toBe(90);
    expect(await refundsOf(b.purchase)).toMatchObject([{ credits: 90, stripe_dispute: "du_test_inquiry", state: "won", returned: true }]);
  });

  test("K-04: an inquiry that closed and is later lost as a dispute changes nothing here and alerts the builder", async () => {
    const b = await paid("wh_escalates");
    await deliver(dispute(b, "charge.dispute.created", "du_test_escalates", { status: "warning_needs_response" }));
    await deliver(dispute(b, "charge.dispute.closed", "du_test_escalates", { status: "warning_closed" }));
    const before = alerts.length;

    expect(await deliver(dispute(b, "charge.dispute.closed", "du_test_escalates", { status: "lost" }))).toEqual(OK);

    expect(await balanceOf(b.person)).toBe(90);
    expect(alertsSince(before)).toMatchObject([{ event: "stripe_webhook_refused", stripeType: "charge.dispute.closed", reason: "lost_after_it_closed" }]);
  });

  test("K-04: a refund made in Stripe's dashboard while an inquiry is open takes its share once the inquiry closes", async () => {
    const b = await paid("wh_refunded_inquiry");
    const reported = (await marginReport(kysely, { now: clock.now() })).refunds.stripe;
    await deliver(dispute(b, "charge.dispute.created", "du_test_ri", { status: "warning_needs_response" }));
    expect(await deliver(refund(b, "re_test_ri", 500))).toEqual(OK);
    expect(await balanceOf(b.person)).toBe(0);

    for (let n = 0; n < 2; n++) expect(await deliver(dispute(b, "charge.dispute.closed", "du_test_ri", { status: "warning_closed" }))).toEqual(OK);

    expect(await balanceOf(b.person)).toBe(45);
    expect((await ledgerOf(b.person)).map((row) => [row.reason, row.amount])).toEqual([
      ["purchase", 90],
      ["reversal", -90],
      ["adjustment", 90],
      ["reversal", -45],
    ]);
    // The weekly report counts the one refund once.
    expect((await marginReport(kysely, { now: clock.now() })).refunds.stripe).toEqual({ count: reported.count + 1, cents: reported.cents + 500 });
    // A later dispute takes only what is left.
    expect(await deliver(dispute(b, "charge.dispute.created", "du_test_ri_again"))).toEqual(OK);
    expect(await balanceOf(b.person)).toBe(0);
  });

  test("K-04: a full refund that settles an inquiry leaves none of the purchase's credits, and gives them back if the refund then fails", async () => {
    const b = await paid("wh_settled");
    await deliver(dispute(b, "charge.dispute.created", "du_test_settled", { status: "warning_needs_response" }));
    await deliver(refund(b, "re_test_settled", 1000));
    await deliver(dispute(b, "charge.dispute.closed", "du_test_settled", { status: "warning_closed" }));
    expect(await balanceOf(b.person)).toBe(0);

    for (let n = 0; n < 2; n++) expect(await deliver(stripeEvent("refund.created", { type: "refund.failed", object: { id: "re_test_settled", amount: 1000, payment_intent: b.payment, status: "failed" } }))).toEqual(OK);

    expect(await balanceOf(b.person)).toBe(90);
  });

  test("M4d-4, K-04: a dispute that names only its charge finds the payment by asking Stripe for the charge", async () => {
    const b = await paid("wh_rex");
    stripe.charges.set("ch_test_rex", b.payment);

    expect(await deliver(dispute(b, "charge.dispute.created", "du_test_rex", { payment_intent: null, charge: "ch_test_rex" }))).toEqual(OK);

    expect(await balanceOf(b.person)).toBe(0);
    expect(await refundsOf(b.purchase)).toMatchObject([{ credits: 90, stripe_dispute: "du_test_rex", started_by: "dispute" }]);
  });
});

describe("every other route", () => {
  test("M4d-4, K-04: other routes still parse JSON as before, and still refuse a body that isn't JSON", async () => {
    const sam = await addAccount(db.client, ids, "wh_sam", { confirmed: true });
    const as = { "x-steelman-test-user": sam };

    const ai = await app.inject({ method: "PUT", url: "/api/account/ai", headers: as, payload: { on: false } });
    expect(ai.statusCode).toBe(200);
    const buy = await app.inject({ method: "POST", url: "/api/account/purchases", headers: as, payload: { pack: "pack25" } });
    expect(buy.statusCode).toBe(200);
    expect(buy.json()).toMatchObject({ status: "started" });

    // The webhook's reader takes any type of body, but only inside its own plugin: here a form is still refused.
    const notJson = await app.inject({ method: "POST", url: "/api/account/purchases", headers: { ...as, "content-type": "application/x-www-form-urlencoded" }, payload: "pack=pack25" });
    expect(notJson.statusCode).toBe(415);
    const broken = await app.inject({ method: "PUT", url: "/api/account/ai", headers: { ...as, "content-type": "application/json" }, payload: "{" });
    expect(broken.statusCode).toBe(400);
  });
});
