import type { FastifyInstance } from "fastify";
import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createFakeClock, createSeededIds } from "@steelman/shared/testing";
import { buildApp } from "../../src/app.ts";
import { grantCredits, refundSpend, spendCredits } from "../../src/credits.ts";
import { createDatabase } from "../../src/db/database.ts";
import type { Db } from "../../src/db/database.ts";
import { fakePayments } from "../../src/payments/stripe.ts";
import { STRIPE_WEBHOOK_PATH } from "../../src/payments/webhook.ts";
import type { Trx } from "../../src/write-path.ts";
import { NOON, addAccount, seedBoard } from "../support/board.ts";
import type { SeededBoard } from "../support/board.ts";
import { useTestDatabase } from "../support/database.ts";
import { WEBHOOK_SECRET, signed, stripeEvent } from "../support/stripe-events.ts";

// History lists purchases, refunds, and gifts, and no AI use (K-04, the
// builder's decision of Dec 16). GET /api/account/credits leaves out each
// spend on an AI job and each spend given back, so Show more pages over the
// rows History shows and `more` is right; the balance still counts them.
// Download your data still holds every row. A disputed purchase says how many
// credits the dispute took back, so the page doesn't say the person used them.

const ORIGIN = "https://steelman.test";
const db = useTestDatabase({ migrated: true });
const ids = createSeededIds(9161);
const clock = createFakeClock(new Date(NOON));
const stripe = fakePayments({ webhookSecret: WEBHOOK_SECRET });
let app: FastifyInstance;
let kysely: Db;

beforeAll(async () => {
  app = buildApp({ clock, ids: createSeededIds(9162), database: createDatabase(db.url), mode: "test", payments: { stripe, origin: ORIGIN, alerts: () => {}, refundAlerts: () => {} } });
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
const asApp = <T>(work: (trx: Trx) => Promise<T>): Promise<T> =>
  kysely.transaction().execute(async (trx) => {
    await sql`set local role steelman_app`.execute(trx);
    return work(trx);
  });
/** A job of this person's written straight to the table, already ended, as credit-row-kind.test.ts writes one. */
async function addJob(b: SeededBoard, person: string, kind: "wording_draft" | "check" | "test"): Promise<string> {
  const job = ids.itemId();
  await db.client.query(
    "insert into ai_job (id, kind, board_id, argument_id, version_id, rev, asked_by, price, price_version, cost_cap_usd, state, created_at, ended_at) values ($1, $2, $3, $4, $5, $6, $7, 1, 'v1', 0.01, 'stopped', $8, $8)",
    [job, kind, b.board, kind === "wording_draft" ? b.argument : null, kind === "check" ? b.version : null, kind === "check" ? 1 : null, person, clock.now()],
  );
  return job;
}
/** A spend of 1 credit on a new job of this kind, and, when `back`, that spend given back. */
async function useAi(b: SeededBoard, person: string, kind: "wording_draft" | "check" | "test", back = false): Promise<void> {
  const job = await addJob(b, person, kind);
  const spent = await asApp((trx) => spendCredits(trx, { account: person, price: 1, job, at: clock.now() }));
  if (spent.status !== "spent") throw new Error("The spend didn't go through");
  if (back) await asApp((trx) => refundSpend(trx, { spend: spent.entry, note: "ai_turned_off", job, at: clock.now() }));
}

describe("History lists no AI use", () => {
  test("K-04: the credits route leaves out AI spends of every kind and the credits given back for them, and keeps gifts, purchases, and refunds", async () => {
    const b = await seedBoard(db.client, ids);
    const ada = await addAccount(db.client, ids, "hm_ada", { confirmed: true });
    await asApp((trx) => grantCredits(trx, { account: ada, amount: 5, causedBy: null, at: clock.now() }));
    const bought = await paid(ada);
    await useAi(b, ada, "test");
    await useAi(b, ada, "check");
    await useAi(b, ada, "wording_draft", true);
    // A spend from before jobs, with no job named, is AI use too.
    await asApp((trx) => spendCredits(trx, { account: ada, price: 1, at: clock.now() }));
    const disputed = await paid(ada);
    await deliver(stripeEvent("charge.dispute.created", { object: { id: "du_test_hm_ada", payment_intent: disputed.payment, amount: 1000 } }));

    const body = await get("/api/account/credits", ada);

    expect(body.rows.map((row: { reason: string; purchase?: string }) => [row.reason, row.purchase ?? null])).toEqual([
      ["reversal", disputed.purchase],
      ["purchase", disputed.purchase],
      ["purchase", bought.purchase],
      ["grant", null],
    ]);
    expect(body.more).toBe(false);
    // The balance still counts every spend: 5 + 90 + 90 − 90 taken back − 4 spent + 1 given back.
    expect(body.balance).toBe(92);
  });

  test("K-04: Show more pages over the rows History shows, so many AI spends never fill a page or set more", async () => {
    const b = await seedBoard(db.client, ids);
    const ben = await addAccount(db.client, ids, "hm_ben", { confirmed: true });
    await asApp((trx) => grantCredits(trx, { account: ben, amount: 200, causedBy: null, at: clock.now() }));
    for (let n = 0; n < 60; n++) await useAi(b, ben, "test");
    await asApp((trx) => grantCredits(trx, { account: ben, amount: 1, causedBy: null, at: clock.now() }));

    const first = await get("/api/account/credits", ben);
    expect(first).toEqual({ balance: 141, rows: [expect.objectContaining({ reason: "grant", amount: 1 }), expect.objectContaining({ reason: "grant", amount: 200 })], more: false });

    for (let n = 0; n < 51; n++) await asApp((trx) => grantCredits(trx, { account: ben, amount: 1, causedBy: null, at: clock.now() }));
    await useAi(b, ben, "check");
    const page = await get("/api/account/credits", ben);
    expect(page.rows).toHaveLength(50);
    expect(page.more).toBe(true);
    const rest = await get(`/api/account/credits?before=${page.rows.at(-1).id}`, ben);
    expect(rest.rows.map((row: { amount: number }) => row.amount)).toEqual([1, 1, 200]);
    expect(rest.more).toBe(false);
    expect([...page.rows, ...rest.rows].every((row: { reason: string }) => row.reason === "grant")).toBe(true);
  });

  test("K-04: Download your data still holds every row, the AI spends and the credits given back included", async () => {
    const b = await seedBoard(db.client, ids);
    const cal = await addAccount(db.client, ids, "hm_cal", { confirmed: true });
    await asApp((trx) => grantCredits(trx, { account: cal, amount: 5, causedBy: null, at: clock.now() }));
    await useAi(b, cal, "test");
    await useAi(b, cal, "wording_draft", true);

    const exported = (await get("/api/account/data", cal)).credits;

    expect(exported.rows.map((row: { reason: string; kind?: string }) => [row.reason, row.kind ?? null])).toEqual([
      ["refund", "wording_draft"],
      ["spend", "wording_draft"],
      ["spend", "test"],
      ["grant", null],
    ]);
    expect(exported.balance).toBe(4);
  });
});

describe("a disputed purchase says what the dispute took back", () => {
  test("K-04: a disputed purchase names the credits its dispute took back, and an undisputed one names none", async () => {
    const b = await seedBoard(db.client, ids);
    const dee = await addAccount(db.client, ids, "hm_dee", { confirmed: true });
    const kept = await paid(dee);
    const disputed = await paid(dee);
    // The first purchase's credits are spent first, so the dispute takes back all 90 of the second's.
    await useAi(b, dee, "test");
    await deliver(stripeEvent("charge.dispute.created", { object: { id: "du_test_hm_dee", payment_intent: disputed.payment, amount: 1000 } }));

    const { purchases } = await get("/api/account/purchases", dee);

    expect(purchases.find((p: { purchase: string }) => p.purchase === disputed.purchase)).toMatchObject({ disputed: true, unused: 0, takenByDispute: 90 });
    expect(purchases.find((p: { purchase: string }) => p.purchase === kept.purchase)).not.toHaveProperty("takenByDispute");
  });
});
