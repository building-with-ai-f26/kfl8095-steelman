import { afterAll, beforeAll, expect, test } from "vitest";
import { createSeededIds } from "@steelman/shared/testing";
import { grantCredits, lockCredits, spendCredits } from "../../src/credits.ts";
import { createDatabase } from "../../src/db/database.ts";
import type { Db } from "../../src/db/database.ts";
import { creditsExpireAt } from "../../src/payments/expiry.ts";
import type { Trx } from "../../src/write-path.ts";
import { addAccount } from "../support/board.ts";
import { useApi } from "../support/api.ts";
import { useTestDatabase } from "../support/database.ts";

// History is one list (K-04, M4d-13): GET /api/account/credits names the
// purchase a ledger row moved credits for (a purchase, a reversal, an expiry,
// or an adjustment), from the ledger's own purchase_id, so the account page
// can put a purchase's state and Refund on its "Bought" line. A row with no
// purchase (a grant, a spend) is sent as before, and Download your data is
// unchanged.

const db = useTestDatabase({ migrated: true });
const api = useApi(db, { seed: 7461 });
const ids = createSeededIds(7462);
let appDb: Db;

beforeAll(() => {
  const url = new URL(db.url);
  url.searchParams.set("options", "-c role=steelman_app");
  appDb = createDatabase(url.href);
});
afterAll(async () => {
  await appDb.destroy();
});

const asApp = <T>(work: (trx: Trx) => Promise<T>): Promise<T> => appDb.transaction().execute(work);

/** A paid purchase with its purchase row, then, when asked, a reversal of some of its credits. Answers its ID. */
async function paidPurchase(buyer: string, credits: number, reversed = 0): Promise<string> {
  const id = ids.itemId();
  const now = api.clock.now();
  await asApp(async (trx) => {
    await trx.insertInto("credit_purchase").values({ id, buyer, pack: "pack10", credits, cents: 1000, price_version: "v", state: "started", created_at: now }).execute();
    await trx.updateTable("credit_purchase").set({ state: "paid", paid_at: now, credits_expire_at: creditsExpireAt(now) }).where("id", "=", id).execute();
    await lockCredits(trx, buyer, now);
    await trx.insertInto("credit_ledger").values({ account_id: buyer, amount: credits, reason: "purchase", purchase_id: id, at: now }).execute();
    if (reversed > 0) await trx.insertInto("credit_ledger").values({ account_id: buyer, amount: -reversed, reason: "reversal", purchase_id: id, at: now }).execute();
  });
  return id;
}

test("M4d-13, K-04: a purchase's row and its reversal's row name the purchase, and a grant and a spend name none", async () => {
  const ada = await addAccount(db.client, ids, "history_one", { confirmed: true });
  await asApp((trx) => grantCredits(trx, { account: ada, amount: 5, causedBy: null, at: api.clock.now() }));
  const purchase = await paidPurchase(ada, 90, 30);
  await asApp((trx) => spendCredits(trx, { account: ada, price: 2, at: api.clock.now() }));

  const { status, body } = await api.get("/api/account/credits", { as: ada });

  expect(status).toBe(200);
  expect(body.rows.map((row: { reason: string; purchase?: string }) => [row.reason, row.purchase ?? null])).toEqual([
    ["spend", null],
    ["reversal", purchase],
    ["purchase", purchase],
    ["grant", null],
  ]);
  for (const row of body.rows) if (row.reason === "grant" || row.reason === "spend") expect(Object.keys(row)).not.toContain("purchase");
});

test("M4d-13, K-04: another person's purchase never shows, and Download your data's rows don't gain the purchase", async () => {
  const ada = await addAccount(db.client, ids, "history_two", { confirmed: true });
  const ben = await addAccount(db.client, ids, "history_three", { confirmed: true });
  await paidPurchase(ben, 90);
  const mine = await paidPurchase(ada, 45);

  expect((await api.get("/api/account/credits", { as: ada })).body.rows.map((row: { purchase?: string }) => row.purchase)).toEqual([mine]);
  const exported = (await api.get("/api/account/data", { as: ada })).body.credits.rows;
  expect(exported).toHaveLength(1);
  expect(Object.keys(exported[0])).not.toContain("purchase");
});

test("M4d-13, K-04: with a purchase, the usage list's purchase rows carry its ID and Download your data's rows carry none", async () => {
  const ada = await addAccount(db.client, ids, "history_four", { confirmed: true });
  const purchase = await paidPurchase(ada, 90, 20);

  const listed = (await api.get("/api/account/credits", { as: ada })).body.rows as { reason: string; purchase?: string }[];
  expect(listed.map((row) => [row.reason, row.purchase])).toEqual([
    ["reversal", purchase],
    ["purchase", purchase],
  ]);
  const exported = (await api.get("/api/account/data", { as: ada })).body.credits.rows as Record<string, unknown>[];
  expect(exported.map((row) => row.reason)).toEqual(["reversal", "purchase"]);
  for (const row of exported) expect(row).not.toHaveProperty("purchase");
});
