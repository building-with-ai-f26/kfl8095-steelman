import type { FastifyInstance } from "fastify";
import { sql } from "kysely";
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

// Stripe's events under races (K-04, M4d-4; decision record 008: "must
// fulfil once even when called twice at the same moment"). Each delivery
// locks the buyer's credit account row before it looks at the purchase, as
// every write to credits does (credits.ts). These tests hold that row from a
// second connection, as credit-races.test.ts does, send five deliveries that
// all wait on it, and let it go: the credits arrive once.

const db = useTestDatabase({ migrated: true });
const ids = createSeededIds(2561);
const clock = createFakeClock(new Date(NOON));
let app: FastifyInstance;
let watch: Db;
beforeAll(async () => {
  app = buildApp({ clock, ids: createSeededIds(2562), database: createDatabase(db.url), mode: "test", payments: { stripe: fakePayments({ webhookSecret: WEBHOOK_SECRET }), origin: "https://steelman.test", alerts: () => {} } });
  await app.ready();
  watch = createDatabase(db.url);
});
afterAll(async () => {
  await app.close();
  await watch.destroy();
});

const waiting = async () =>
  Number((await sql<{ n: string }>`select count(*) as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`.execute(watch)).rows[0]!.n);
async function untilWaiting(n: number): Promise<void> {
  for (let tries = 0; (await waiting()) < n; tries++) {
    if (tries > 2000) throw new Error(`Expected ${n} deliveries to wait on the credit account's lock, and they didn't`);
    await new Promise((resolve) => setImmediate(resolve));
  }
}

const deliver = (body: string) =>
  app.inject({ method: "POST", url: STRIPE_WEBHOOK_PATH, headers: { "content-type": "application/json", "stripe-signature": signed(body, clock.now()) }, payload: body });

/** A person and a purchase of the $10 pack they started. */
async function started(name: string) {
  const person = await addAccount(db.client, ids, name, { confirmed: true });
  const response = await app.inject({ method: "POST", url: "/api/account/purchases", headers: { "x-steelman-test-user": person }, payload: { pack: "pack10" } });
  const purchase: string = response.json().purchase;
  const session: string = (await db.client.query("select stripe_session from credit_purchase where id = $1", [purchase])).rows[0].stripe_session;
  return { person, purchase, session };
}

/** Holds the buyer's credit account row while the five deliveries start and wait on it, then lets them go. */
async function heldWhile(person: string, bodies: string[]) {
  await db.client.query("begin");
  let sent: ReturnType<typeof deliver>[];
  try {
    await db.client.query("select account_id from credit_account where account_id = $1 for update", [person]);
    sent = bodies.map(deliver);
    await untilWaiting(bodies.length);
  } finally {
    await db.client.query("rollback");
  }
  return (await Promise.all(sent)).map((response) => response.statusCode);
}

const credited = async (person: string) =>
  (await db.client.query("select (select balance from credit_account where account_id = $1) as balance, (select count(*)::int from credit_ledger where account_id = $1) as rows", [person])).rows[0];

describe("deliveries at once", () => {
  test("M4d-4, K-04: the same paid event sent five times at once adds the credits once", async () => {
    const b = await started("race_wh_same");
    const body = stripeEvent("checkout.session.completed", { object: { id: b.session, client_reference_id: b.purchase, payment_intent: `pi_test_${b.purchase}` } });

    expect(await heldWhile(b.person, [body, body, body, body, body])).toEqual([200, 200, 200, 200, 200]);

    expect(await credited(b.person)).toEqual({ balance: 90, rows: 1 });
  });

  test("M4d-4, K-04: five different events for one paid purchase at once add the credits once", async () => {
    const b = await started("race_wh_many");
    const object = { id: b.session, client_reference_id: b.purchase, payment_intent: `pi_test_${b.purchase}` };
    const bodies = [0, 1, 2, 3, 4].map((n) => stripeEvent("checkout.session.completed", { object, ...(n % 2 ? { type: "checkout.session.async_payment_succeeded" } : {}) }));

    expect(await heldWhile(b.person, bodies)).toEqual([200, 200, 200, 200, 200]);

    expect(await credited(b.person)).toEqual({ balance: 90, rows: 1 });
  });
});
