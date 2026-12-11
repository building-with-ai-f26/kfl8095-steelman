import { PassThrough } from "node:stream";
import type { FastifyInstance } from "fastify";
import { sql } from "kysely";
import { afterAll, afterEach, beforeAll, describe, expect, test } from "vitest";
import { createFakeClock, createSeededIds } from "@steelman/shared/testing";
import { buildApp } from "../../src/app.ts";
import { grantCredits } from "../../src/credits.ts";
import { createDatabase } from "../../src/db/database.ts";
import type { Db } from "../../src/db/database.ts";
import { finishUnansweredRefunds } from "../../src/payments/refunds.ts";
import type { RefundAlert } from "../../src/payments/refunds.ts";
import { fakePayments, stripePayments } from "../../src/payments/stripe.ts";
import type { Payments } from "../../src/payments/stripe.ts";
import { STRIPE_WEBHOOK_PATH } from "../../src/payments/webhook.ts";
import type { WebhookAlert } from "../../src/payments/webhook.ts";
import type { Trx } from "../../src/write-path.ts";
import { NOON, addAccount } from "../support/board.ts";
import { useTestDatabase } from "../support/database.ts";
import { WEBHOOK_SECRET, signed, stripeEvent } from "../support/stripe-events.ts";

// The second reader's findings on buying credits (K-04, M4d-4 and M4d-6):
// a refund that fails while a dispute is open, a payment that arrives after
// the account was deleted, a refund made in Stripe's dashboard that later
// fails, a refund left unanswered because Stripe couldn't be asked, events
// for payments the app will never know, a dispute that was won, when a
// payment counts from, Stripe answering 409, Stripe's event for the app's own
// refund arriving before the route records it, and the service's log lines.
// Events are signed with the library's own helper, and Stripe is the fake
// unless a test says otherwise.

const ORIGIN = "https://steelman.test";
const DAY = 24 * 60 * 60_000;
const HOUR = 60 * 60_000;
const db = useTestDatabase({ migrated: true });
const ids = createSeededIds(2711);
const clock = createFakeClock(new Date(NOON));
const stripe = fakePayments({ webhookSecret: WEBHOOK_SECRET });
const refundAlerts: RefundAlert[] = [];
const webhookAlerts: WebhookAlert[] = [];
const logs = new PassThrough();
const logLines: Record<string, unknown>[] = [];
logs.on("data", (chunk: Buffer) => {
  for (const line of chunk.toString("utf8").split("\n")) if (line.trim()) logLines.push(JSON.parse(line) as Record<string, unknown>);
});
let app: FastifyInstance;
let kysely: Db;

/** Stripe as the app is handed it; a test may put another in front of the fake for one step. */
let front: Payments = stripe;
const payments: Payments = {
  get mode() {
    return front.mode;
  },
  createCheckout: (request) => front.createCheckout(request),
  verifyEvent: (body, signature, at) => front.verifyEvent(body, signature, at),
  paymentOfCharge: (charge) => front.paymentOfCharge(charge),
  createRefund: (request) => front.createRefund(request),
  findRefund: (request) => front.findRefund(request),
};

beforeAll(async () => {
  app = buildApp({
    clock,
    ids: createSeededIds(2712),
    database: createDatabase(db.url),
    mode: "test",
    logs,
    payments: { stripe: payments, origin: ORIGIN, alerts: (line) => webhookAlerts.push(line), refundAlerts: (line) => refundAlerts.push(line) },
  });
  kysely = createDatabase(db.url);
  await app.ready();
});
afterAll(async () => {
  await app.close();
  await kysely.destroy();
});
afterEach(() => {
  front = stripe;
  stripe.failRefundsWith(null);
  stripe.failFindsWith(null);
  stripe.failWith(null);
});

async function call(method: "GET" | "POST", url: string, as?: string, body?: unknown, to = app) {
  const response = await to.inject({ method, url, headers: as ? { "x-steelman-test-user": as } : {}, ...(body === undefined ? {} : { payload: body as object }) });
  return { status: response.statusCode, body: response.body ? response.json() : undefined };
}
const refund = (as: string, purchase: string, to = app) => call("POST", `/api/account/purchases/${purchase}/refund`, as, undefined, to);
const listOf = async (as: string) => (await call("GET", "/api/account/purchases", as)).body.purchases as Record<string, unknown>[];

/** Sends a body to the webhook, signed now by the app's clock. */
async function deliver(body: string, to = app) {
  const response = await to.inject({
    method: "POST",
    url: STRIPE_WEBHOOK_PATH,
    headers: { "content-type": "application/json; charset=utf-8", "stripe-signature": signed(body, clock.now()) },
    payload: body,
  });
  return response.statusCode;
}

/** A person and one purchase of the $10 pack (90 credits, 1000 cents) they started, with its Checkout session. */
async function started(name: string, to = app) {
  const person = await addAccount(db.client, ids, name, { confirmed: true });
  const response = await call("POST", "/api/account/purchases", person, { pack: "pack10" }, to);
  expect(response.status).toBe(200);
  const purchase: string = response.body.purchase;
  const session: string = (await db.client.query("select stripe_session from credit_purchase where id = $1", [purchase])).rows[0].stripe_session;
  return { person, purchase, session, payment: `pi_test_${purchase}` };
}
type Bought = Awaited<ReturnType<typeof started>>;

const completed = (b: Bought, extra: { type?: string; created?: Date } = {}) =>
  stripeEvent("checkout.session.completed", { ...extra, object: { id: b.session, client_reference_id: b.purchase, payment_intent: b.payment } });

/** A person whose purchase of the $10 pack Stripe has said is paid. */
async function paid(name: string, extra: { created?: Date } = {}, to = app): Promise<Bought> {
  const b = await started(name, to);
  expect(await deliver(completed(b, extra), to)).toBe(200);
  return b;
}

const refundEvent = (b: Bought, id: string, amount: number, object: Record<string, unknown> = {}, extra: { type?: string; created?: Date } = {}) =>
  stripeEvent("refund.created", { ...extra, object: { id, amount, payment_intent: b.payment, ...object } });
const disputeEvent = (b: Bought, kind: "charge.dispute.created" | "charge.dispute.closed", id: string, object: Record<string, unknown> = {}) =>
  stripeEvent(kind, { object: { id, payment_intent: b.payment, ...object } });

const ledgerOf = async (person: string) =>
  ((await db.client.query("select reason, amount, purchase_id from credit_ledger where account_id = $1 order by id", [person])).rows as { reason: string; amount: number; purchase_id: string | null }[]).map(
    (row) => [row.reason, row.amount, row.purchase_id],
  );
const balanceOf = async (person: string): Promise<number> => (await db.client.query("select balance from credit_account where account_id = $1", [person])).rows[0]?.balance ?? 0;
const refundsOf = async (purchase: string) =>
  (
    await db.client.query(
      "select id, credits, cents, stripe_refund, stripe_dispute, started_by, state, taken_by is not null as took, returned_by is not null as returned from credit_refund where purchase_id = $1 order by created_at, id",
      [purchase],
    )
  ).rows;
const purchaseRow = async (purchase: string) => (await db.client.query("select state, paid_at, credits_expire_at, disputed_at from credit_purchase where id = $1", [purchase])).rows[0];
const usernameOf = async (person: string): Promise<string> => (await db.client.query("select username from account where id = $1", [person])).rows[0].username;
const deleteAccount = async (person: string) => expect((await call("POST", "/api/account/delete", person, { username: await usernameOf(person) })).body).toEqual({ status: "done" });
const grant = (person: string, amount: number) =>
  kysely.transaction().execute(async (trx: Trx) => {
    await sql`set local role steelman_app`.execute(trx);
    return grantCredits(trx, { account: person, amount, causedBy: null, at: clock.now() });
  });
const services = () => ({ db: kysely, clock });
const refunding = { stripe, refundAlerts: (line: RefundAlert) => refundAlerts.push(line) };
const SENTENCE = /^[A-Z][^]*\.$/;

describe("a refund that fails while a dispute is open", () => {
  /** A person who refunded all 90 credits, whose payment was then disputed, and whose refund then failed because of it. */
  async function refundFailedInDispute(name: string) {
    const b = await paid(name);
    expect(await refund(b.person, b.purchase)).toEqual({ status: 200, body: { status: "refunded", credits: 90, cents: 1000 } });
    const [own] = await refundsOf(b.purchase);
    clock.advance(60_000);
    // The dispute finds nothing left to take: the refund took it all.
    expect(await deliver(disputeEvent(b, "charge.dispute.created", `du_test_${name}`))).toBe(200);
    expect(await balanceOf(b.person)).toBe(0);
    const failed = refundEvent(b, own.stripe_refund, 1000, { status: "failed", failure_reason: "charge_for_pending_refund_disputed", metadata: { credit_refund: own.id } }, { type: "refund.failed" });
    const from = refundAlerts.length;

    expect(await deliver(failed)).toBe(200);
    expect(await deliver(failed)).toBe(200);
    expect(await deliver(refundEvent(b, own.stripe_refund, 1000, { status: "failed", metadata: { credit_refund: own.id } }, { type: "refund.updated" }))).toBe(200);

    expect(await balanceOf(b.person)).toBe(0);
    expect(await refundsOf(b.purchase)).toMatchObject([
      { id: own.id, credits: 90, started_by: "person", state: "failed", took: true, returned: false },
      { credits: 0, started_by: "dispute", state: "open" },
    ]);
    const alerts = refundAlerts.slice(from);
    expect(alerts).toEqual([{ event: "credit_refund_failed", refund: own.id, reason: "charge_for_pending_refund_disputed", message: expect.stringMatching(SENTENCE) }]);
    expect(alerts[0]!.message).toContain("dispute");
    expect(alerts[0]!.message).not.toContain("went back");
    return { ...b, own: own.id as string, dispute: `du_test_${name}` };
  }

  test("M4d-6, K-04: the failed refund gives nothing back while the dispute is open, and the dispute won gives the credits back once", async () => {
    const b = await refundFailedInDispute("sr_ada");

    expect(await deliver(disputeEvent(b, "charge.dispute.closed", b.dispute, { status: "won" }))).toBe(200);
    expect(await deliver(disputeEvent(b, "charge.dispute.closed", b.dispute, { status: "won" }))).toBe(200);

    expect(await balanceOf(b.person)).toBe(90);
    expect(await ledgerOf(b.person)).toEqual([
      ["purchase", 90, b.purchase],
      ["reversal", -90, b.purchase],
      ["adjustment", 90, b.purchase],
    ]);
    expect(await refundsOf(b.purchase)).toMatchObject([
      { id: b.own, state: "failed", returned: true },
      { started_by: "dispute", state: "won" },
    ]);
  });

  test("M4d-6, K-04: the dispute lost gives nothing back, and a repeat of it changes nothing", async () => {
    const b = await refundFailedInDispute("sr_ben");

    expect(await deliver(disputeEvent(b, "charge.dispute.closed", b.dispute, { status: "lost" }))).toBe(200);
    expect(await deliver(disputeEvent(b, "charge.dispute.closed", b.dispute, { status: "lost" }))).toBe(200);
    // A won event after the loss, which Stripe would not send, changes nothing either.
    expect(await deliver(disputeEvent(b, "charge.dispute.closed", b.dispute, { status: "won" }))).toBe(200);

    expect(await balanceOf(b.person)).toBe(0);
    expect(await ledgerOf(b.person)).toEqual([
      ["purchase", 90, b.purchase],
      ["reversal", -90, b.purchase],
    ]);
    expect(await refundsOf(b.purchase)).toMatchObject([
      { id: b.own, state: "failed", returned: false },
      { started_by: "dispute", state: "lost", returned: false },
    ]);
  });
});

describe("a payment after the account was deleted", () => {
  test("M4d-4, K-04: it adds no usable credits, refunds all of it with the deletion's machinery, alerts once, and a repeat changes nothing", async () => {
    const b = await started("sr_cal");
    await grant(b.person, 5);
    await deleteAccount(b.person);
    const from = refundAlerts.length;
    const body = completed(b);

    expect(await deliver(body)).toBe(200);
    expect(await deliver(body)).toBe(200);
    expect(await deliver(completed(b, { type: "checkout.session.async_payment_succeeded" }))).toBe(200);

    expect((await purchaseRow(b.purchase)).state).toBe("paid");
    expect(await ledgerOf(b.person)).toEqual([
      ["grant", 5, null],
      ["write_off", -5, null],
      ["purchase", 90, b.purchase],
      ["reversal", -90, b.purchase],
    ]);
    expect(await balanceOf(b.person)).toBe(0);
    const [row] = await refundsOf(b.purchase);
    expect(await refundsOf(b.purchase)).toEqual([
      { id: row.id, credits: 90, cents: 1000, stripe_refund: expect.stringMatching(/^re_fake_/), stripe_dispute: null, started_by: "deletion", state: "sent", took: true, returned: false },
    ]);
    expect(stripe.refundRequests.filter((request) => request.payment === b.payment)).toEqual([{ refund: row.id, payment: b.payment, cents: 1000 }]);
    const alerts = refundAlerts.slice(from);
    expect(alerts).toEqual([{ event: "credit_refund_after_deletion", refund: row.id, reason: "account_deleted", message: expect.stringMatching(SENTENCE) }]);
    for (const told of [b.person, b.purchase]) expect(JSON.stringify(alerts)).not.toContain(told);
  });

  test("M4d-4, K-04: a refund of it that Stripe refuses is marked failed and gives nothing back to the erased account", async () => {
    const b = await started("sr_dot");
    await deleteAccount(b.person);
    stripe.failRefundsWith("invalid_request_error");

    expect(await deliver(completed(b))).toBe(200);

    expect(await refundsOf(b.purchase)).toMatchObject([{ started_by: "deletion", state: "failed", returned: false }]);
    expect(await balanceOf(b.person)).toBe(0);
  });
});

describe("a refund made in Stripe's dashboard that later fails", () => {
  test("M4d-4, K-04: it gives its credits back once with an adjustment naming the purchase, marks the row failed, and alerts", async () => {
    const b = await paid("sr_eli");
    expect(await deliver(refundEvent(b, "re_test_dash_eli", 333, { status: "pending" }))).toBe(200);
    expect(await balanceOf(b.person)).toBe(60);
    const [row] = await refundsOf(b.purchase);
    const from = refundAlerts.length;

    const failed = refundEvent(b, "re_test_dash_eli", 333, { status: "failed", failure_reason: "lost_or_stolen_card" }, { type: "refund.failed" });
    expect(await deliver(failed)).toBe(200);
    expect(await deliver(failed)).toBe(200);
    expect(await deliver(refundEvent(b, "re_test_dash_eli", 333, { status: "canceled" }, { type: "refund.updated" }))).toBe(200);

    expect(await balanceOf(b.person)).toBe(90);
    expect(await ledgerOf(b.person)).toEqual([
      ["purchase", 90, b.purchase],
      ["reversal", -30, b.purchase],
      ["adjustment", 30, b.purchase],
    ]);
    expect(await refundsOf(b.purchase)).toMatchObject([{ id: row.id, credits: 30, started_by: "stripe", state: "failed", returned: true }]);
    expect(refundAlerts.slice(from)).toEqual([{ event: "credit_refund_failed", refund: row.id, reason: "lost_or_stolen_card", message: expect.stringMatching(SENTENCE) }]);
    // The purchase's 90 credits are all the buyer's again, so a later full refund at Stripe takes all of them.
    expect(await deliver(refundEvent(b, "re_test_dash_eli_2", 1000))).toBe(200);
    expect(await balanceOf(b.person)).toBe(0);
  });

  test("M4d-4, K-04: while a dispute is open its credits stay taken, and the dispute won gives them back with its own", async () => {
    const b = await paid("sr_fin");
    expect(await deliver(refundEvent(b, "re_test_dash_fin", 500, { status: "pending" }))).toBe(200);
    clock.advance(60_000);
    expect(await deliver(disputeEvent(b, "charge.dispute.created", "du_test_fin", { amount: 500 }))).toBe(200);
    expect(await balanceOf(b.person)).toBe(0);

    expect(await deliver(refundEvent(b, "re_test_dash_fin", 500, { status: "failed", failure_reason: "charge_for_pending_refund_disputed" }, { type: "refund.failed" }))).toBe(200);
    expect(await balanceOf(b.person)).toBe(0);
    expect(await refundsOf(b.purchase)).toMatchObject([
      { started_by: "stripe", credits: 45, state: "failed", returned: false },
      { started_by: "dispute", credits: 45, state: "open" },
    ]);

    expect(await deliver(disputeEvent(b, "charge.dispute.closed", "du_test_fin", { amount: 500, status: "won" }))).toBe(200);
    expect(await balanceOf(b.person)).toBe(90);
  });

  test("M4d-4, K-04: one whose failure comes before its pending event is recorded as failed, and the late pending event takes nothing", async () => {
    const b = await paid("sr_gus");

    expect(await deliver(refundEvent(b, "re_test_dash_gus", 1000, { status: "failed" }, { type: "refund.failed" }))).toBe(200);
    expect(await deliver(refundEvent(b, "re_test_dash_gus", 1000, { status: "pending" }))).toBe(200);

    expect(await balanceOf(b.person)).toBe(90);
    expect(await refundsOf(b.purchase)).toMatchObject([{ stripe_refund: "re_test_dash_gus", credits: 0, started_by: "stripe", state: "failed", took: false }]);
  });
});

describe("a refund left unanswered", () => {
  async function unanswered(name: string) {
    const b = await paid(name);
    stripe.failRefundsWith("api_connection_error", "unanswered");
    expect((await refund(b.person, b.purchase)).body.reason).toBe("stripe_unanswered");
    stripe.failRefundsWith(null);
    const [row] = await refundsOf(b.purchase);
    return { ...b, row: row.id as string };
  }

  test("M4d-6, K-04: over a day old, a look at Stripe that fails prints the alert once a run, gives nothing back, and leaves it asked", async () => {
    const old = await unanswered("sr_hal");
    clock.advance(DAY + 2 * 60_000);
    const young = await unanswered("sr_hal_2");
    clock.advance(2 * 60_000);
    stripe.failFindsWith("api_connection_error");
    const from = refundAlerts.length;

    await finishUnansweredRefunds(services(), refunding, { person: old.person });
    await finishUnansweredRefunds(services(), refunding, { person: young.person });

    expect(refundAlerts.slice(from)).toEqual([
      {
        event: "credit_refund_unanswered",
        refund: old.row,
        reason: "api_connection_error",
        message: `Steelman couldn't ask Stripe about the refund ${old.row} of credits (api_connection_error), which has waited more than a day, so the refund stays asked with its credits taken.`,
      },
    ]);
    expect(await refundsOf(old.purchase)).toMatchObject([{ state: "asked", took: true, returned: false }]);
    expect(await balanceOf(old.person)).toBe(0);

    await finishUnansweredRefunds(services(), refunding, { person: old.person });
    expect(refundAlerts.slice(from).map((alert) => alert.refund)).toEqual([old.row, old.row]);
    expect(await refundsOf(old.purchase)).toMatchObject([{ state: "asked" }]);
  });

  test("M4d-6, K-04: over a day old with no refund at Stripe, the alert says Stripe has no refund for it, not that Stripe refused it", async () => {
    const old = await unanswered("sr_ivy");
    clock.advance(DAY + 2 * 60_000);
    const from = refundAlerts.length;

    await finishUnansweredRefunds(services(), refunding, { person: old.person });

    const [alert] = refundAlerts.slice(from);
    expect(alert).toEqual({ event: "credit_refund_failed", refund: old.row, reason: "unanswered_for_a_day", message: expect.stringMatching(SENTENCE) });
    expect(alert!.message).toBe(
      `Stripe has no refund for ${old.row} a day after Steelman asked for it, so Steelman marked the refund failed, and its credits went back to the buyer.`,
    );
    expect(await balanceOf(old.person)).toBe(90);
  });
});

describe("events for payments the app doesn't know", () => {
  test("M4d-4, K-04: a refund for an unknown payment is asked for again while its event is under a day old, and after that is answered 200 with the alert", async () => {
    const before = webhookAlerts.length;
    const young = stripeEvent("refund.created", { created: new Date(clock.now().getTime() - 23 * HOUR), object: { id: "re_test_stranger_1", amount: 500, payment_intent: "pi_test_someone_else" } });
    const old = stripeEvent("refund.created", { created: new Date(clock.now().getTime() - 25 * HOUR), object: { id: "re_test_stranger_2", amount: 500, payment_intent: "pi_test_someone_else" } });

    expect(await deliver(young)).toBe(503);
    expect(await deliver(old)).toBe(200);

    expect(webhookAlerts.slice(before)).toEqual([{ event: "stripe_webhook_refused", stripeEvent: JSON.parse(old).id, stripeType: "refund.created", reason: "payment_not_seen_after_a_day" }]);
  });

  test("M4d-4, K-04: a dispute whose charge Stripe can't find is answered 200 with the alert once it is a day old", async () => {
    const before = webhookAlerts.length;
    const old = stripeEvent("charge.dispute.created", { created: new Date(clock.now().getTime() - 2 * DAY), object: { id: "du_test_stranger", payment_intent: null, charge: "ch_test_unknown" } });

    expect(await deliver(old)).toBe(200);

    expect(webhookAlerts.slice(before)).toMatchObject([{ stripeEvent: JSON.parse(old).id, reason: "charge_unknown_after_a_day" }]);
  });
});

describe("a dispute that was won", () => {
  test("M4d-6, K-04: the purchase can be refunded again, and the list says so", async () => {
    const b = await paid("sr_jo");
    expect(await deliver(disputeEvent(b, "charge.dispute.created", "du_test_jo"))).toBe(200);
    expect(await refund(b.person, b.purchase)).toEqual({ status: 409, body: { status: "refused", reason: "disputed" } });

    expect(await deliver(disputeEvent(b, "charge.dispute.closed", "du_test_jo", { status: "won" }))).toBe(200);

    expect((await purchaseRow(b.purchase)).disputed_at).toEqual(clock.now());
    expect((await listOf(b.person)).find((p) => p.purchase === b.purchase)).toMatchObject({ unused: 90, refundable: true });
    expect(await refund(b.person, b.purchase)).toEqual({ status: 200, body: { status: "refunded", credits: 90, cents: 1000 } });
  });

  test("M4d-6, K-04: deleting the account refunds it instead of writing its credits off", async () => {
    const b = await paid("sr_kai");
    expect(await deliver(disputeEvent(b, "charge.dispute.created", "du_test_kai"))).toBe(200);
    expect(await deliver(disputeEvent(b, "charge.dispute.closed", "du_test_kai", { status: "won" }))).toBe(200);

    await deleteAccount(b.person);

    expect((await refundsOf(b.purchase)).filter((row) => row.started_by === "deletion")).toMatchObject([{ credits: 90, cents: 1000, state: "sent" }]);
    expect((await ledgerOf(b.person)).map(([reason]) => reason)).not.toContain("write_off");
  });
});

describe("when a payment counts from", () => {
  test("M4d-4, K-04: a payment counts from when Stripe made its event when that is earlier than the app's clock, for its refunds and its expiry", async () => {
    const made = new Date(clock.now().getTime() - 3 * HOUR);
    const b = await paid("sr_lou", { created: made });

    expect(await purchaseRow(b.purchase)).toMatchObject({ paid_at: made, credits_expire_at: new Date(made.getTime() + 365 * DAY) });
    clock.advance(14 * DAY - 3 * HOUR);
    expect(await refund(b.person, b.purchase)).toEqual({ status: 409, body: { status: "refused", reason: "too_late" } });
  });

  test("M4d-4, K-04: an event that says it was made later than the app's clock counts from the app's clock", async () => {
    const b = await paid("sr_max", { created: new Date(clock.now().getTime() + HOUR) });

    expect((await purchaseRow(b.purchase)).paid_at).toEqual(clock.now());
  });
});

describe("Stripe's answers the reader found untested", () => {
  test("M4d-6, K-04: Stripe answering 409 for a key in use leaves the credits taken and the refund asked, and it is finished later", async () => {
    const KEY = `${"sk_" + "test_"}${"y".repeat(24)}`;
    let refundStatus = 409;
    const posted: string[] = [];
    const answer = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "request-id": "req_fake" } });
    const network = (async (url: string | URL | Request, init?: RequestInit) => {
      const path = new URL(String(url)).pathname;
      const method = init?.method ?? "GET";
      if (path === "/v1/checkout/sessions") return answer(200, { id: `cs_test_${posted.length}`, object: "checkout.session", url: "https://checkout.stripe.com/c/pay/x" });
      if (path === "/v1/refunds" && method === "POST") {
        posted.push(String(init?.body));
        return refundStatus === 409
          ? answer(409, { error: { type: "idempotency_error", message: "There is currently another in-progress request using this Idempotent Key." } })
          : answer(200, { id: "re_test_after_409", object: "refund", status: "succeeded" });
      }
      if (path === "/v1/refunds") return answer(200, { object: "list", data: [], has_more: false, url: "/v1/refunds" });
      return answer(404, { error: { type: "invalid_request_error" } });
    }) as typeof fetch;
    front = stripePayments(KEY, { fetch: network, webhookSecret: WEBHOOK_SECRET });
    const b = await paid("sr_ned");

    expect(await refund(b.person, b.purchase)).toEqual({ status: 502, body: { status: "failed", reason: "stripe_unanswered", credits: 90 } });
    expect(await refundsOf(b.purchase)).toMatchObject([{ credits: 90, state: "asked", stripe_refund: null, took: true, returned: false }]);
    expect(await balanceOf(b.person)).toBe(0);

    refundStatus = 200;
    clock.advance(2 * 60_000);
    await finishUnansweredRefunds(services(), { stripe: front, refundAlerts: (line) => refundAlerts.push(line) }, { person: b.person });

    expect(await refundsOf(b.purchase)).toMatchObject([{ state: "sent", stripe_refund: "re_test_after_409", returned: false }]);
    expect(await balanceOf(b.person)).toBe(0);
  }, 30_000);

  test("M4d-6, K-04: Stripe's refund.created for the app's own refund arriving before the route records the answer changes nothing, and the route's write succeeds", async () => {
    const b = await paid("sr_ola");
    let early = 0;
    front = {
      ...stripe,
      createRefund: async (request) => {
        const made = await stripe.createRefund(request);
        if (made.status === "sent") {
          early = await deliver(refundEvent(b, made.stripeRefund, request.cents, { status: "succeeded", metadata: { credit_refund: request.refund } }));
        }
        return made;
      },
    };

    expect(await refund(b.person, b.purchase)).toEqual({ status: 200, body: { status: "refunded", credits: 90, cents: 1000 } });

    expect(early).toBe(200);
    const [row] = await refundsOf(b.purchase);
    expect(await refundsOf(b.purchase)).toEqual([{ id: row.id, credits: 90, cents: 1000, stripe_refund: expect.stringMatching(/^re_fake_/), stripe_dispute: null, started_by: "person", state: "sent", took: true, returned: false }]);
    expect(await ledgerOf(b.person)).toEqual([
      ["purchase", 90, b.purchase],
      ["reversal", -90, b.purchase],
    ]);
  });
});

describe("the service's log lines", () => {
  test("M4d-4, K-04: a webhook event asked for again is logged with its identifier as the event and a sentence as the message", async () => {
    const b = await started("sr_pia");
    const from = logLines.length;

    expect(await deliver(refundEvent(b, "re_test_early_pia", 1000))).toBe(503);

    const line = logLines.slice(from).find((entry) => entry.event === "stripe_webhook_later");
    expect(line).toMatchObject({ severity: "WARN", event: "stripe_webhook_later", reason: "payment_not_seen", message: expect.stringMatching(SENTENCE) });
  });

  test("M4d-6, K-04: a refund Stripe didn't answer is logged with its identifier as the event and a sentence as the message", async () => {
    const b = await paid("sr_quin");
    stripe.failRefundsWith("api_connection_error", "unanswered");
    const from = logLines.length;

    expect((await refund(b.person, b.purchase)).status).toBe(502);

    const line = logLines.slice(from).find((entry) => entry.event === "credit_refund_not_sent");
    expect(line).toMatchObject({ event: "credit_refund_not_sent", reason: "stripe_unanswered", message: expect.stringMatching(SENTENCE) });
  });
});
