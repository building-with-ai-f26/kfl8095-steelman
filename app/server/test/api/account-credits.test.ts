import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createSeededIds } from "@steelman/shared/testing";
import { grantCredits, refundSpend, spendCredits } from "../../src/credits.ts";
import { createDatabase } from "../../src/db/database.ts";
import type { Db } from "../../src/db/database.ts";
import type { Trx } from "../../src/write-path.ts";
import { NOON, addAccount } from "../support/board.ts";
import { useApi } from "../support/api.ts";
import { useTestDatabase } from "../support/database.ts";

// Your credits on the account page (K-04, M4b-4; plans/ai-buildout.md §5,
// "Afterwards"): GET /api/account/credits answers the asker's own balance and
// ledger rows, newest first, 50 at a time, and Download your data holds the
// balance and every row. The request names no account, so nobody can ask for
// another person's rows, and a row names no one.

const db = useTestDatabase({ migrated: true });
const api = useApi(db, { seed: 2441 });
const ids = createSeededIds(2442);
const AT = new Date(NOON);
let kysely: Db;
beforeAll(() => {
  kysely = createDatabase(db.url);
});
afterAll(async () => {
  await kysely.destroy();
});

const asApp = <T>(work: (trx: Trx) => Promise<T>): Promise<T> =>
  kysely.transaction().execute(async (trx) => {
    await sql`set local role steelman_app`.execute(trx);
    return work(trx);
  });
const minutesLater = (minutes: number) => new Date(AT.getTime() + minutes * 60_000);

describe("reading your credits", () => {
  test("M4b-4, K-04: a person with no credits reads a balance of zero and no rows", async () => {
    const ada = await addAccount(db.client, ids, "ac_none", { confirmed: true });

    expect(await api.get("/api/account/credits", { as: ada })).toEqual({ status: 200, body: { balance: 0, rows: [], more: false } });
  });

  test("M4b-4, K-04: signed out, the route answers 401", async () => {
    expect(await api.get("/api/account/credits")).toEqual({ status: 401, body: { status: "refused", reason: "signed_out" } });
  });

  test("M4b-4, K-04: after a grant, a spend, and a refund, a person reads their balance and the three rows, newest first, and no one else's", async () => {
    const ada = await addAccount(db.client, ids, "ac_three", { confirmed: true });
    const ben = await addAccount(db.client, ids, "ac_other", { confirmed: true });
    await asApp((trx) => grantCredits(trx, { account: ada, amount: 50, causedBy: ben, note: "For the class trial.", at: AT }));
    const spent = await asApp((trx) => spendCredits(trx, { account: ada, price: 1, at: minutesLater(1) }));
    if (spent.status !== "spent") throw new Error("The spend didn't go through");
    await asApp((trx) => refundSpend(trx, { spend: spent.entry, note: "The check failed.", at: minutesLater(2) }));
    await asApp((trx) => grantCredits(trx, { account: ben, amount: 7, causedBy: null, at: AT }));

    const { status, body } = await api.get("/api/account/credits", { as: ada });

    expect(status).toBe(200);
    expect(body).toEqual({
      balance: 50,
      rows: [
        { id: expect.any(String), reason: "refund", amount: 1, at: minutesLater(2).toISOString(), note: "The check failed." },
        { id: expect.any(String), reason: "spend", amount: -1, at: minutesLater(1).toISOString() },
        { id: expect.any(String), reason: "grant", amount: 50, at: AT.toISOString() },
      ],
      more: false,
    });
    // Nothing names who gave the credits, and the grant's own note, which the builder wrote, isn't sent.
    expect(JSON.stringify(body)).not.toContain(ben);
    expect(JSON.stringify(body)).not.toContain("class trial");
    expect((await api.get("/api/account/credits", { as: ben })).body).toMatchObject({ balance: 7, rows: [{ reason: "grant", amount: 7 }] });
  });

  test("M4b-4, K-04: the request can't name another person: an account in the query is ignored", async () => {
    const ada = await addAccount(db.client, ids, "ac_ask", { confirmed: true });
    const ben = await addAccount(db.client, ids, "ac_asked", { confirmed: true });
    await asApp((trx) => grantCredits(trx, { account: ben, amount: 9, causedBy: null, at: AT }));

    expect((await api.get(`/api/account/credits?account=${ben}`, { as: ada })).body).toEqual({ balance: 0, rows: [], more: false });
  });

  test("M4b-4, K-04: the rows page at 50, newest first, and the next page starts before the last row read", async () => {
    const ada = await addAccount(db.client, ids, "ac_pages", { confirmed: true });
    await asApp(async (trx) => {
      for (let n = 1; n <= 53; n++) await grantCredits(trx, { account: ada, amount: n, causedBy: null, at: minutesLater(n) });
    });

    const first = (await api.get("/api/account/credits", { as: ada })).body;
    expect(first.balance).toBe((53 * 54) / 2);
    expect(first.rows).toHaveLength(50);
    expect(first.more).toBe(true);
    expect(first.rows.map((row: { amount: number }) => row.amount)).toEqual(Array.from({ length: 50 }, (_, i) => 53 - i));

    const last = first.rows.at(-1).id;
    const second = (await api.get(`/api/account/credits?before=${last}`, { as: ada })).body;
    expect(second.rows.map((row: { amount: number }) => row.amount)).toEqual([3, 2, 1]);
    expect(second.more).toBe(false);
    expect(second.balance).toBe(first.balance);
  });

  test("M4b-4, K-04: a cursor that isn't a row number is refused", async () => {
    const ada = await addAccount(db.client, ids, "ac_cursor", { confirmed: true });

    expect((await api.get("/api/account/credits?before=abc", { as: ada })).status).toBe(400);
    expect((await api.get("/api/account/credits?before=-1", { as: ada })).status).toBe(400);
  });
});

describe("Download your data", () => {
  test("M4b-4, K-04: the export holds the balance and every row, newest first", async () => {
    const ada = await addAccount(db.client, ids, "ac_export", { confirmed: true });
    await asApp(async (trx) => {
      for (let n = 1; n <= 52; n++) await grantCredits(trx, { account: ada, amount: 1, causedBy: null, at: minutesLater(n) });
      await spendCredits(trx, { account: ada, price: 2, at: minutesLater(60) });
    });

    const { body } = await api.get("/api/account/data", { as: ada });

    expect(body.credits.balance).toBe(50);
    expect(body.credits.rows).toHaveLength(53);
    expect(body.credits.rows[0]).toEqual({ id: expect.any(String), reason: "spend", amount: -2, at: minutesLater(60).toISOString() });
    expect(body.credits.rows.at(-1)).toEqual({ id: expect.any(String), reason: "grant", amount: 1, at: minutesLater(1).toISOString() });
  });

  test("M4b-4, K-04: a person whose credits never moved exports a balance of zero and no rows", async () => {
    const ada = await addAccount(db.client, ids, "ac_export_none", { confirmed: true });

    expect((await api.get("/api/account/data", { as: ada })).body.credits).toEqual({ balance: 0, rows: [] });
  });
});
