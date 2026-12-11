import fc from "fast-check";
import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createSeededIds } from "@steelman/shared/testing";
import { grantCredits, refundSpend, spendCredits } from "../../src/credits.ts";
import type { RefundResult, SpendResult } from "../../src/credits.ts";
import { createDatabase } from "../../src/db/database.ts";
import type { Db } from "../../src/db/database.ts";
import type { Trx } from "../../src/write-path.ts";
import { NOON, addAccount } from "../support/board.ts";
import { useTestDatabase } from "../support/database.ts";

// Credits under races (K-04, M4b-3; plans/ai-buildout.md §4, "Credits, step by
// step"). Each credit function locks the person's credit account row first,
// as a write locks a board's counter. The race tests hold that row from a
// second connection, start two writes that both wait on it, and let it go,
// as public-space-races.test.ts holds its rows: two spends racing for the
// last credits end in exactly one spend, and two refunds of one spend end in
// one refund. Then fast-check plays 200 random grants, spends, and refunds,
// some of them at once, and after each run every account's balance must equal
// the sum of its ledger.

const db = useTestDatabase({ migrated: true });
const ids = createSeededIds(2381);
const AT = new Date(NOON);
let kysely: Db;
let watch: Db;
beforeAll(() => {
  // At most five connections, enough for two writes at once and a third for the random runs.
  kysely = createDatabase(db.url);
  // Its own connection, to count the writes waiting on a lock from outside any transaction.
  watch = createDatabase(db.url);
});
afterAll(async () => {
  await kysely.destroy();
  await watch.destroy();
});

/** One transaction as the app's own role. */
const asApp = <T>(work: (trx: Trx) => Promise<T>): Promise<T> =>
  kysely.transaction().execute(async (trx) => {
    await sql`set local role steelman_app`.execute(trx);
    return work(trx);
  });

const waiting = async () =>
  Number((await sql<{ n: string }>`select count(*) as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`.execute(watch)).rows[0]!.n);
/** Waits until `n` connections wait on a lock. */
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

const balanceAndSum = async (account: string) =>
  (
    await db.client.query(
      "select (select balance from credit_account where account_id = $1) as balance, (select coalesce(sum(amount), 0)::int from credit_ledger where account_id = $1) as sum",
      [account],
    )
  ).rows[0] as { balance: number; sum: number };

describe("credits under races", () => {
  test("M4b-3, K-04: two spends that race for the last credits end in exactly one spend and a balance of zero", async () => {
    const ada = await addAccount(db.client, ids, "race_spend");
    await asApp((trx) => grantCredits(trx, { account: ada, amount: 5, causedBy: null, at: AT }));

    const answers = await heldWhile<SpendResult>(ada, 2, () => [
      asApp((trx) => spendCredits(trx, { account: ada, price: 5, at: AT })),
      asApp((trx) => spendCredits(trx, { account: ada, price: 5, at: AT })),
    ]);

    expect(answers.map((answer) => answer.status).sort()).toEqual(["short", "spent"]);
    expect(await balanceAndSum(ada)).toEqual({ balance: 0, sum: 0 });
    expect((await db.client.query("select count(*)::int as n from credit_ledger where account_id = $1 and reason = 'spend'", [ada])).rows[0].n).toBe(1);
  });

  test("M4b-3, K-04: two refunds of one spend that race end in one refund", async () => {
    const ada = await addAccount(db.client, ids, "race_refund");
    await asApp((trx) => grantCredits(trx, { account: ada, amount: 7, causedBy: null, at: AT }));
    const spent = await asApp((trx) => spendCredits(trx, { account: ada, price: 7, at: AT }));
    if (spent.status !== "spent") throw new Error("The spend should have gone through");

    const answers = await heldWhile<RefundResult>(ada, 2, () => [
      asApp((trx) => refundSpend(trx, { spend: spent.entry, at: AT })),
      asApp((trx) => refundSpend(trx, { spend: spent.entry, at: AT })),
    ]);

    expect(answers.map((answer) => answer.status).sort()).toEqual(["already_refunded", "refunded"]);
    expect(await balanceAndSum(ada)).toEqual({ balance: 7, sum: 7 });
    expect((await db.client.query("select count(*)::int as n from credit_ledger where account_id = $1 and reason = 'refund'", [ada])).rows[0].n).toBe(1);
  });

  type Op = { kind: "grant"; who: number; amount: number } | { kind: "spend"; who: number; price: number } | { kind: "refund"; pick: number };
  const PEOPLE = 3;
  const opArbitrary: fc.Arbitrary<Op> = fc.oneof(
    fc.record({ kind: fc.constant("grant" as const), who: fc.nat(PEOPLE - 1), amount: fc.integer({ min: 1, max: 20 }) }),
    { weight: 2, arbitrary: fc.record({ kind: fc.constant("spend" as const), who: fc.nat(PEOPLE - 1), price: fc.integer({ min: 1, max: 15 }) }) },
    fc.record({ kind: fc.constant("refund" as const), pick: fc.nat(1000) }),
  );
  // Up to three writes at once, so some of them meet at a lock: 200 writes in each run.
  const rounds = fc.array(fc.array(opArbitrary, { minLength: 1, maxLength: 3 }), { minLength: 200, maxLength: 200 }).map((all) => {
    const flat: Op[][] = [];
    let count = 0;
    for (const round of all) {
      if (count >= 200) break;
      const kept = round.slice(0, 200 - count);
      flat.push(kept);
      count += kept.length;
    }
    return flat;
  });
  let worlds = 0;

  test("M4b-3, K-04: after 200 random grants, spends, and refunds, every account's balance equals its ledger's sum", async () => {
    await fc.assert(
      fc.asyncProperty(rounds, async (plan) => {
        const world = ++worlds;
        const people: string[] = [];
        for (let index = 0; index < PEOPLE; index++) people.push(await addAccount(db.client, ids, `rand${world}_${index}`));
        const spends: string[] = [];
        let refunds = 0;

        const run = async (op: Op): Promise<void> => {
          if (op.kind === "grant") {
            await asApp((trx) => grantCredits(trx, { account: people[op.who]!, amount: op.amount, causedBy: null, at: AT }));
          } else if (op.kind === "spend") {
            const answer = await asApp((trx) => spendCredits(trx, { account: people[op.who]!, price: op.price, at: AT }));
            if (answer.status === "spent") spends.push(answer.entry);
            else expect(answer.balance).toBeLessThan(op.price);
          } else if (spends.length > 0) {
            const answer = await asApp((trx) => refundSpend(trx, { spend: spends[op.pick % spends.length]!, at: AT }));
            expect(answer.status).not.toBe("not_a_spend");
            if (answer.status === "refunded") refunds++;
          }
        };
        for (const round of plan) await Promise.all(round.map(run));

        let writes = 0;
        for (const round of plan) writes += round.length;
        expect(writes).toBe(200);
        for (const person of people) {
          const { balance, sum } = await balanceAndSum(person);
          expect(balance ?? 0).toBe(sum);
          // Only a reversal (M4d) takes a balance below zero, and none runs here.
          expect(balance ?? 0).toBeGreaterThanOrEqual(0);
        }
        const refunded = (await db.client.query("select count(refund_of)::int as n, count(distinct refund_of)::int as d from credit_ledger where account_id = any($1)", [people])).rows[0];
        expect(refunded.n - refunded.d).toBe(0);
        expect(refunds).toBe((await db.client.query("select count(*)::int as n from credit_ledger where account_id = any($1) and reason = 'refund'", [people])).rows[0].n);
      }),
      { numRuns: 3 },
    );
  }, 300_000);
});
