import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createSeededIds } from "@steelman/shared/testing";
import { balanceOf, grantCredits, refundSpend, spendCredits } from "../../src/credits.ts";
import { createDatabase } from "../../src/db/database.ts";
import type { Db } from "../../src/db/database.ts";
import type { Trx } from "../../src/write-path.ts";
import { NOON, addAccount } from "../support/board.ts";
import { useApi } from "../support/api.ts";
import { useTestDatabase } from "../support/database.ts";

// Each person's credit account and the ledger (K-04, M4b-3; plans/ai-buildout.md
// §4, "Credits, step by step" and "Deleting an account"): the four functions in
// server/src/credits.ts, each run in a transaction as the app's own database
// role, and what Delete account does to the credits. Prices here are made up:
// M4d sets the real ones.

const db = useTestDatabase({ migrated: true });
const api = useApi(db);
const ids = createSeededIds(2347);
const AT = new Date(NOON);
let kysely: Db;
beforeAll(() => {
  kysely = createDatabase(db.url);
});
afterAll(async () => {
  await kysely.destroy();
});

/** One transaction as the app's own role, so a grant the role lacks shows up here. */
const asApp = <T>(work: (trx: Trx) => Promise<T>): Promise<T> =>
  kysely.transaction().execute(async (trx) => {
    await sql`set local role steelman_app`.execute(trx);
    return work(trx);
  });
const ledger = async (account: string) =>
  (await db.client.query("select amount, reason, caused_by, note, refund_of, at from credit_ledger where account_id = $1 order by id", [account])).rows;

describe("the credit functions", () => {
  test("M4b-3, K-04: a person with no credit account has a balance of zero, and none is made by asking", async () => {
    const ada = await addAccount(db.client, ids, "cf_none");

    expect(await balanceOf(kysely, ada)).toBe(0);
    expect((await db.client.query("select count(*)::int as n from credit_account where account_id = $1", [ada])).rows[0].n).toBe(0);
  });

  test("M4b-3, K-04: the first grant makes the account, and each grant adds one ledger row", async () => {
    const ada = await addAccount(db.client, ids, "cf_grant");

    const first = await asApp((trx) => grantCredits(trx, { account: ada, amount: 50, causedBy: null, note: "Welcome credits.", at: AT }));
    const second = await asApp((trx) => grantCredits(trx, { account: ada, amount: 10, causedBy: null, at: AT }));

    expect(first.balance).toBe(50);
    expect(second.balance).toBe(60);
    expect(second.entry).not.toBe(first.entry);
    expect(await balanceOf(kysely, ada)).toBe(60);
    expect(await ledger(ada)).toEqual([
      { amount: 50, reason: "grant", caused_by: null, note: "Welcome credits.", refund_of: null, at: AT },
      { amount: 10, reason: "grant", caused_by: null, note: null, refund_of: null, at: AT },
    ]);
  });

  test("M4b-3, K-04: a spend takes the price and names the person, and a spend the balance can't cover is refused and writes nothing", async () => {
    const ada = await addAccount(db.client, ids, "cf_spend");
    await asApp((trx) => grantCredits(trx, { account: ada, amount: 5, causedBy: null, at: AT }));

    const spent = await asApp((trx) => spendCredits(trx, { account: ada, price: 3, at: AT }));
    const short = await asApp((trx) => spendCredits(trx, { account: ada, price: 3, at: AT }));
    const exact = await asApp((trx) => spendCredits(trx, { account: ada, price: 2, at: AT }));

    expect(spent).toEqual({ status: "spent", entry: expect.any(String), balance: 2 });
    expect(short).toEqual({ status: "short", balance: 2 });
    expect(exact).toEqual({ status: "spent", entry: expect.any(String), balance: 0 });
    expect((await ledger(ada)).map((row) => [row.amount, row.reason, row.caused_by])).toEqual([
      [5, "grant", null],
      [-3, "spend", ada],
      [-2, "spend", ada],
    ]);
  });

  test("M4b-3, K-04: a spend with no credit account at all is refused, and leaves an account at zero", async () => {
    const ada = await addAccount(db.client, ids, "cf_spend_none");

    expect(await asApp((trx) => spendCredits(trx, { account: ada, price: 1, at: AT }))).toEqual({ status: "short", balance: 0 });
    expect(await ledger(ada)).toEqual([]);
  });

  test("M4b-3, K-04: a refund gives a spend back once, and a second refund does nothing and says so", async () => {
    const ada = await addAccount(db.client, ids, "cf_refund");
    await asApp((trx) => grantCredits(trx, { account: ada, amount: 8, causedBy: null, at: AT }));
    const spent = await asApp((trx) => spendCredits(trx, { account: ada, price: 8, at: AT }));
    if (spent.status !== "spent") throw new Error("The spend should have gone through");

    const refunded = await asApp((trx) => refundSpend(trx, { spend: spent.entry, at: AT }));
    const again = await asApp((trx) => refundSpend(trx, { spend: spent.entry, at: AT }));

    expect(refunded).toEqual({ status: "refunded", entry: expect.any(String), balance: 8 });
    expect(again).toEqual({ status: "already_refunded", balance: 8 });
    expect((await ledger(ada)).map((row) => [row.amount, row.reason, row.refund_of])).toEqual([
      [8, "grant", null],
      [-8, "spend", null],
      [8, "refund", spent.entry],
    ]);
  });

  test("M4b-3, K-04: only a spend can be refunded, and a row that doesn't exist can't be", async () => {
    const ada = await addAccount(db.client, ids, "cf_refund_grant");
    const granted = await asApp((trx) => grantCredits(trx, { account: ada, amount: 4, causedBy: null, at: AT }));

    expect(await asApp((trx) => refundSpend(trx, { spend: granted.entry, at: AT }))).toEqual({ status: "not_a_spend" });
    expect(await asApp((trx) => refundSpend(trx, { spend: "987654321", at: AT }))).toEqual({ status: "not_a_spend" });
    expect(await balanceOf(kysely, ada)).toBe(4);
  });

  test("M4b-3, K-04: a grant or a price that isn't a whole number above zero is a mistake in the code, and writes nothing", async () => {
    const ada = await addAccount(db.client, ids, "cf_amounts");

    for (const amount of [0, -5, 1.5, Number.NaN]) {
      await expect(asApp((trx) => grantCredits(trx, { account: ada, amount, causedBy: null, at: AT }))).rejects.toThrow(/whole number/);
      await expect(asApp((trx) => spendCredits(trx, { account: ada, price: amount, at: AT }))).rejects.toThrow(/whole number/);
    }
    expect(await ledger(ada)).toEqual([]);
  });
});

describe("Delete account and the credits", () => {
  const usernameOf = async (account: string): Promise<string> => (await db.client.query("select username from account where id = $1", [account])).rows[0].username;

  test("M4b-3, K-04, M-07: deleting an account writes off what is left with one row, leaving a balance of zero and no name", async () => {
    const cara = await addAccount(db.client, ids, "cf_delete", { confirmed: true });
    await db.client.query("update account set name = 'Cara Lin' where id = $1", [cara]);
    await asApp((trx) => grantCredits(trx, { account: cara, amount: 50, causedBy: null, at: AT }));
    await asApp((trx) => spendCredits(trx, { account: cara, price: 10, at: AT }));
    api.clock.advance(60_000);

    expect((await api.post("/api/account/delete", { as: cara, body: { username: await usernameOf(cara) } })).body).toEqual({ status: "done" });

    // The rows stay under the erased account's own row, not the stand-in's.
    expect(await balanceOf(kysely, cara)).toBe(0);
    const rows = await ledger(cara);
    expect(rows.map((row) => [row.amount, row.reason])).toEqual([
      [50, "grant"],
      [-10, "spend"],
      [-40, "write_off"],
    ]);
    expect(rows.at(-1)).toMatchObject({ caused_by: null, note: null, at: api.clock.now() });
    expect((await db.client.query("select count(*)::int as n from credit_ledger where account_id = 'deleted_account'")).rows[0].n).toBe(0);
    const account = (await db.client.query("select name, email, deleted_at from account where id = $1", [cara])).rows[0];
    expect(account).toEqual({ name: "", email: null, deleted_at: api.clock.now() });
  });

  test("M4b-3, K-04, M-07: deleting an account with no credits, or with none left, writes no row and makes no credit account", async () => {
    const dan = await addAccount(db.client, ids, "cf_delete_none", { confirmed: true });
    const eve = await addAccount(db.client, ids, "cf_delete_spent", { confirmed: true });
    await asApp((trx) => grantCredits(trx, { account: eve, amount: 3, causedBy: null, at: AT }));
    await asApp((trx) => spendCredits(trx, { account: eve, price: 3, at: AT }));

    expect((await api.post("/api/account/delete", { as: dan, body: { username: await usernameOf(dan) } })).body).toEqual({ status: "done" });
    expect((await api.post("/api/account/delete", { as: eve, body: { username: await usernameOf(eve) } })).body).toEqual({ status: "done" });

    expect((await db.client.query("select count(*)::int as n from credit_account where account_id = $1", [dan])).rows[0].n).toBe(0);
    expect((await ledger(eve)).map((row) => row.reason)).toEqual(["grant", "spend"]);
    expect(await balanceOf(kysely, eve)).toBe(0);
  });

  test("M4b-3, K-04, M-07: a balance below zero is written off back to zero", async () => {
    const fay = await addAccount(db.client, ids, "cf_delete_below", { confirmed: true });
    await asApp((trx) => grantCredits(trx, { account: fay, amount: 5, causedBy: null, at: AT }));
    // A reversal of credits already spent (M4d), written straight to the table.
    await db.client.query("insert into credit_ledger (account_id, amount, reason, at) values ($1, -7, 'reversal', $2)", [fay, NOON]);

    expect((await api.post("/api/account/delete", { as: fay, body: { username: await usernameOf(fay) } })).body).toEqual({ status: "done" });

    expect(await balanceOf(kysely, fay)).toBe(0);
    expect((await ledger(fay)).at(-1)).toMatchObject({ amount: 2, reason: "write_off" });
  });
});
