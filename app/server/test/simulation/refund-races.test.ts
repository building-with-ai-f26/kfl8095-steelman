import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createFakeClock, createSeededIds } from "@steelman/shared/testing";
import { lockCredits, spendCredits } from "../../src/credits.ts";
import type { SpendResult } from "../../src/credits.ts";
import { createDatabase } from "../../src/db/database.ts";
import type { Db } from "../../src/db/database.ts";
import { lotsOf } from "../../src/payments/expiry.ts";
import { refundPurchase } from "../../src/payments/refunds.ts";
import type { RefundPurchaseResult } from "../../src/payments/refunds.ts";
import { fakePayments } from "../../src/payments/stripe.ts";
import { NOON, addAccount } from "../support/board.ts";
import { useTestDatabase } from "../support/database.ts";

// Refunds under races (K-04, M4d-6; plans/ai-buildout.md §4, "Credits, step
// by step"). A refund locks the person's credit account row before it works
// out what is unused, as every write to credits does. These tests hold that
// row from a second connection, start the writes that wait on it, and let it
// go, as credit-races.test.ts does: two refund requests at once move money
// once and take the credits once, and a spend racing a refund never leaves a
// credit both spent and refunded. Every connection of the pool is the app's
// own role, as in a deployment.

const db = useTestDatabase({ migrated: true });
const ids = createSeededIds(2621);
const clock = createFakeClock(new Date(NOON));
const stripe = fakePayments();
let appDb: Db;
let watch: Db;
beforeAll(() => {
  const url = new URL(db.url);
  url.searchParams.set("options", "-c role=steelman_app");
  appDb = createDatabase(url.href);
  watch = createDatabase(db.url);
});
afterAll(async () => {
  await appDb.destroy();
  await watch.destroy();
});

const waiting = async () =>
  Number((await sql<{ n: string }>`select count(*) as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`.execute(watch)).rows[0]!.n);
async function untilWaiting(n: number): Promise<void> {
  for (let tries = 0; (await waiting()) < n; tries++) {
    if (tries > 2000) throw new Error(`Expected ${n} writes to wait on the credit account's lock, and they didn't`);
    await new Promise((resolve) => setImmediate(resolve));
  }
}

/** Holds the person's credit account row from the test's own connection while `race` starts its writes, then lets it go. */
async function heldWhile<T>(account: string, writes: number, race: () => Promise<T>[]): Promise<T[]> {
  await db.client.query("begin");
  let started: Promise<T>[];
  try {
    await db.client.query("select account_id from credit_account where account_id = $1 for update", [account]);
    started = race();
    await untilWaiting(writes);
  } finally {
    await db.client.query("rollback");
  }
  return Promise.all(started);
}

/** A person with one paid purchase of 90 credits for 1000 cents, written as the app's role writes it. */
async function bought(name: string) {
  const person = await addAccount(db.client, ids, name, { confirmed: true });
  const purchase = ids.itemId();
  const now = clock.now();
  await appDb.transaction().execute(async (trx) => {
    await trx.insertInto("credit_purchase").values({ id: purchase, buyer: person, pack: "pack10", credits: 90, cents: 1000, price_version: "2026-12-11-placeholder", state: "started", created_at: now }).execute();
    await trx.updateTable("credit_purchase").set({ state: "paid", stripe_payment: `pi_test_${purchase}`, paid_at: now, credits_expire_at: new Date(now.getTime() + 365 * 24 * 60 * 60_000) }).where("id", "=", purchase).execute();
    await lockCredits(trx, person, now);
    await trx.insertInto("credit_ledger").values({ account_id: person, amount: 90, reason: "purchase", purchase_id: purchase, at: now }).execute();
  });
  return { person, purchase };
}

const services = () => ({ db: appDb, clock, ids });
const balanceAndSum = async (account: string) =>
  (
    await db.client.query(
      "select (select balance from credit_account where account_id = $1) as balance, (select coalesce(sum(amount), 0)::int from credit_ledger where account_id = $1) as sum",
      [account],
    )
  ).rows[0] as { balance: number; sum: number };

describe("refunds under races", () => {
  test("M4d-6, K-04: two refund requests at once move money once and take the credits once", async () => {
    const { person, purchase } = await bought("rr_two");

    const answers = await heldWhile<RefundPurchaseResult>(person, 2, () => [
      refundPurchase(services(), { stripe }, { person, purchase }),
      refundPurchase(services(), { stripe }, { person, purchase }),
    ]);

    expect(answers.map((answer) => answer.status).sort()).toEqual(["refunded", "refused"]);
    expect(answers.find((answer) => answer.status === "refused")).toEqual({ status: "refused", reason: "nothing_unused" });
    expect(stripe.refundRequests.filter((request) => request.payment === `pi_test_${purchase}`)).toEqual([{ refund: expect.any(String), payment: `pi_test_${purchase}`, cents: 1000 }]);
    expect((await db.client.query("select count(*)::int as n from credit_refund where purchase_id = $1", [purchase])).rows[0].n).toBe(1);
    expect((await db.client.query("select count(*)::int as n from credit_ledger where purchase_id = $1 and reason = 'reversal'", [purchase])).rows[0].n).toBe(1);
    expect(await balanceAndSum(person)).toEqual({ balance: 0, sum: 0 });
  });

  test("M4d-6, K-04: a spend racing a refund never leaves a credit both spent and refunded", async () => {
    for (let round = 0; round < 6; round++) {
      const { person, purchase } = await bought(`rr_spend_${round}`);
      const writes: Promise<SpendResult | RefundPurchaseResult>[] = [];

      // Which one takes the lock first is up to Postgres: each order is checked over the rounds.
      const answers = await heldWhile<SpendResult | RefundPurchaseResult>(person, 2, () => {
        const spend = appDb.transaction().execute((trx) => spendCredits(trx, { account: person, price: 50, at: clock.now() }));
        const refund = refundPurchase(services(), { stripe }, { person, purchase });
        writes.push(...(round % 2 === 0 ? [spend, refund] : [refund, spend]));
        return writes;
      });

      const spent = answers.some((answer) => answer.status === "spent") ? 50 : 0;
      const refunded = answers.flatMap((answer) => (answer.status === "refunded" ? [answer.credits] : []));
      const refundedCredits = refunded.reduce((sum, credits) => sum + credits, 0);
      // Every credit of the purchase is either spent, refunded, or still there, and none is two of these.
      const left = (await lotsOf(appDb, person)).purchases.find((lot) => lot.purchase === purchase)?.left ?? 0;
      expect(spent + refundedCredits + left).toBe(90);
      expect(await balanceAndSum(person)).toEqual({ balance: left, sum: left });
      expect((await balanceAndSum(person)).balance).toBeGreaterThanOrEqual(0);
      // The money sent back is the share of what was refunded, never more.
      const cents = stripe.refundRequests.filter((request) => request.payment === `pi_test_${purchase}`).reduce((sum, request) => sum + request.cents, 0);
      expect(cents).toBe(Math.floor((refundedCredits * 1000) / 90));
    }
  });
});
