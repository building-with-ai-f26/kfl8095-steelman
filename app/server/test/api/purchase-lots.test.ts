import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createSeededIds } from "@steelman/shared/testing";
import { grantCredits, lockCredits, spendCredits } from "../../src/credits.ts";
import { createDatabase } from "../../src/db/database.ts";
import type { Db } from "../../src/db/database.ts";
import { dailyRun } from "../../src/jobs/daily.ts";
import { CREDITS_LAST_MONTHS, REFUND_DAYS, creditsExpireAt } from "../../src/payments/expiry.ts";
import type { Trx } from "../../src/write-path.ts";
import { addAccount } from "../support/board.ts";
import { useApi } from "../support/api.ts";
import { useTestDatabase } from "../support/database.ts";

// Which credits are left of a purchase, and expiry (K-04, M4d-5;
// plans/ai-buildout.md §7, "Expiry and refunds"). The purchases list gives a
// paid purchase's unused credits, when they expire, and whether it can still
// be refunded. The daily job writes one expiry row for what is left of a
// purchase past its date, once. Grants and spends go through the ledger's own
// functions as the app's role. A paid purchase and its purchase row are
// written as migration 0025 lets the app's role write them, because Stripe's
// webhook, which writes them in the app, is M4d-4's.

const db = useTestDatabase({ migrated: true });
const api = useApi(db, { seed: 2551 });
const ids = createSeededIds(2552);
const DAY = 24 * 60 * 60_000;
let appDb: Db;

beforeAll(() => {
  // Every connection in this pool is the app's own role, as in a deployment.
  const url = new URL(db.url);
  url.searchParams.set("options", "-c role=steelman_app");
  appDb = createDatabase(url.href);
});
afterAll(async () => {
  await appDb.destroy();
});

const asApp = <T>(work: (trx: Trx) => Promise<T>): Promise<T> => appDb.transaction().execute(work);
const grant = (account: string, amount: number) => asApp((trx) => grantCredits(trx, { account, amount, causedBy: null, at: api.clock.now() }));
const spend = (account: string, price: number) => asApp((trx) => spendCredits(trx, { account, price, at: api.clock.now() }));

/** A purchase Stripe has said is paid, now, with its credits added by one purchase row. Answers its ID. */
async function paidPurchase(buyer: string, credits: number, cents: number): Promise<string> {
  const id = ids.itemId();
  const now = api.clock.now();
  await asApp(async (trx) => {
    await trx
      .insertInto("credit_purchase")
      .values({ id, buyer, pack: "pack10", credits, cents, price_version: "2026-12-11-placeholder", state: "started", created_at: now })
      .execute();
    await trx.updateTable("credit_purchase").set({ state: "paid", paid_at: now, credits_expire_at: creditsExpireAt(now) }).where("id", "=", id).execute();
    await lockCredits(trx, buyer, now);
    await trx.insertInto("credit_ledger").values({ account_id: buyer, amount: credits, reason: "purchase", purchase_id: id, at: now }).execute();
  });
  return id;
}

const listOf = async (person: string) => {
  const { status, body } = await api.get("/api/account/purchases", { as: person });
  expect(status).toBe(200);
  return body.purchases as Record<string, unknown>[];
};
const find = async (person: string, purchase: string) => (await listOf(person)).find((row) => row.purchase === purchase);
const expiryRows = async (purchase: string) =>
  (await db.client.query("select amount, reason, purchase_id from credit_ledger where purchase_id = $1 and reason = 'expiry'", [purchase])).rows;
const balance = async (person: string): Promise<number> => (await db.client.query("select balance from credit_account where account_id = $1", [person])).rows[0]?.balance ?? 0;

describe("what is left of each purchase", () => {
  test("M4d-5, K-04: the list gives a paid purchase's unused credits after grants are spent first, then the oldest purchase's, and when they expire", async () => {
    const ada = await addAccount(db.client, ids, "pl_ada", { confirmed: true });
    await grant(ada, 5);
    const first = await paidPurchase(ada, 90, 1000);
    const second = await paidPurchase(ada, 235, 2500);
    await spend(ada, 30);
    await spend(ada, 10);

    // 5 granted credits go first, then 35 of the first purchase's 90.
    const paidAt = api.clock.now().toISOString();
    expect(await find(ada, first)).toEqual({
      purchase: first,
      pack: "pack10",
      credits: 90,
      cents: 1000,
      state: "paid",
      createdAt: paidAt,
      paidAt,
      unused: 55,
      creditsExpireAt: "2027-11-16T12:00:00.000Z",
      refundable: true,
    });
    expect(await find(ada, second)).toMatchObject({ unused: 235, creditsExpireAt: "2027-11-16T12:00:00.000Z", refundable: true });
    expect(CREDITS_LAST_MONTHS).toBe(12);
  });

  test("M4d-5, K-04: a purchase that isn't paid has no unused credits, expiry, or refund in the list", async () => {
    const ben = await addAccount(db.client, ids, "pl_ben", { confirmed: true });
    const id = ids.itemId();
    await asApp((trx) =>
      trx
        .insertInto("credit_purchase")
        .values({ id, buyer: ben, pack: "pack10", credits: 90, cents: 1000, price_version: "2026-12-11-placeholder", state: "started", created_at: api.clock.now() })
        .execute(),
    );

    const row = await find(ben, id);
    expect(row).toBeDefined();
    expect(Object.keys(row!)).not.toContain("unused");
    expect(Object.keys(row!)).not.toContain("refundable");
    expect(Object.keys(row!)).not.toContain("creditsExpireAt");
  });

  test("M4d-5, K-04: a purchase can be refunded within 14 days of its payment while some of it is unused, and not after", async () => {
    const cam = await addAccount(db.client, ids, "pl_cam", { confirmed: true });
    const kept = await paidPurchase(cam, 90, 1000);
    const dan = await addAccount(db.client, ids, "pl_dan", { confirmed: true });
    const allSpent = await paidPurchase(dan, 90, 1000);
    await spend(dan, 90);

    expect(await find(dan, allSpent)).toMatchObject({ unused: 0, refundable: false });
    api.clock.advance(REFUND_DAYS * DAY - 60_000);
    expect(await find(cam, kept)).toMatchObject({ unused: 90, refundable: true });
    api.clock.advance(2 * 60_000);
    expect(await find(cam, kept)).toMatchObject({ unused: 90, refundable: false });
    expect(REFUND_DAYS).toBe(14);
  });
});

describe("expiry in the daily job", () => {
  test("M4d-5, K-04: the daily job expires what is left of a purchase a day after its date and not a day before, once, and leaves a purchase with nothing unused alone", async () => {
    const eve = await addAccount(db.client, ids, "pl_eve", { confirmed: true });
    await grant(eve, 4);
    const partly = await paidPurchase(eve, 90, 1000);
    await spend(eve, 24);
    const fay = await addAccount(db.client, ids, "pl_fay", { confirmed: true });
    const spent = await paidPurchase(fay, 90, 1000);
    await spend(fay, 90);
    // Both purchases' credits expire a day from now: the date is moved here so the test needn't wait a year.
    const date = new Date(api.clock.now().getTime() + DAY);
    await sql`update credit_purchase set credits_expire_at = ${date} where id in (${partly}, ${spent})`.execute(appDb);

    const before = await dailyRun(appDb, api.clock);
    expect(before.creditsExpired).toBe(0);
    expect(await expiryRows(partly)).toEqual([]);

    api.clock.advance(2 * DAY);
    const after = await dailyRun(appDb, api.clock);

    // 4 granted and 20 of the 90 were spent, so 70 expire.
    expect(after.creditsExpired).toBe(1);
    expect(await expiryRows(partly)).toEqual([{ amount: -70, reason: "expiry", purchase_id: partly }]);
    expect(await balance(eve)).toBe(0);
    expect(await find(eve, partly)).toMatchObject({ unused: 0, refundable: false });
    expect(await expiryRows(spent)).toEqual([]);

    const again = await dailyRun(appDb, api.clock);
    expect(again.creditsExpired).toBe(0);
    expect(await expiryRows(partly)).toHaveLength(1);
  });
});
