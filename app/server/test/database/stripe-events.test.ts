import { describe, expect, test } from "vitest";
import { createSeededIds } from "@steelman/shared/testing";
import { migrate, migrationNames } from "../../src/db/migrate.ts";
import { NOON, addAccount, asRole } from "../support/board.ts";
import { createTestDatabase, useTestDatabase } from "../support/database.ts";

// Stripe's events and the credits taken back for money, in the database
// (K-04, M4d-4; migration 0026): what the database itself holds true, tried
// with plain SQL as the app's own role. Each of Stripe's events is written
// once, each Stripe refund and each dispute is recorded once, and a purchase
// adds its credits with one ledger row. The app's role moves a refund on but
// can't change what it was for, and the deletion role gets nothing yet.

const db = useTestDatabase({ migrated: true });
const ids = createSeededIds(2551);

const asApp = (text: string, values: unknown[] = []) => asRole(db.client, "steelman_app", () => db.client.query(text, values));
const asDeletion = (text: string, values: unknown[] = []) => asRole(db.client, "steelman_account_deletion", () => db.client.query(text, values));

/** A person with a credit account and a paid purchase of 90 credits for 1000 cents. */
async function bought(name: string): Promise<{ person: string; purchase: string }> {
  const person = await addAccount(db.client, ids, name);
  await db.client.query("insert into credit_account (account_id, created_at, updated_at) values ($1, $2, $2)", [person, NOON]);
  const purchase = ids.itemId();
  await asApp("insert into credit_purchase (id, buyer, pack, credits, cents, price_version, state, created_at) values ($1, $2, 'pack10', 90, 1000, '2026-12-11-placeholder', 'paid', $3)", [
    purchase,
    person,
    NOON,
  ]);
  return { person, purchase };
}

const refundRow = (purchase: string, columns: { stripe_refund?: string; stripe_dispute?: string } = {}) =>
  asApp(
    "insert into credit_refund (id, purchase_id, credits, cents, stripe_refund, stripe_dispute, started_by, state, created_at, updated_at) values ($1, $2, 30, 333, $3, $4, 'stripe', 'sent', $5, $5)",
    [ids.itemId(), purchase, columns.stripe_refund ?? null, columns.stripe_dispute ?? null, NOON],
  );

describe("Stripe's events and refunds in the database", () => {
  test("M4d-4, K-04: the migration applies as an upgrade, adding two empty tables and an empty column and changing nothing else", async () => {
    const upgrade = await createTestDatabase("stripe_events_upgrade");
    try {
      const before = migrationNames().filter((name) => name < "0026");
      await migrate(upgrade.url, { to: before.at(-1)! });
      const ada = await addAccount(upgrade.client, ids, "se_upgrade");
      await upgrade.client.query("insert into credit_purchase (id, buyer, pack, credits, cents, price_version, state, created_at) values ('p1', $1, 'pack10', 90, 1000, 'v', 'started', $2)", [ada, NOON]);
      const purchasesBefore = (await upgrade.client.query("select * from credit_purchase order by id")).rows;

      const { applied } = await migrate(upgrade.url, { to: "0026_stripe_events" });

      expect(applied).toEqual(["0026_stripe_events"]);
      expect((await upgrade.client.query("select * from credit_purchase order by id")).rows).toEqual(purchasesBefore.map((row) => ({ ...row, disputed_at: null })));
      expect((await upgrade.client.query("select (select count(*)::int from stripe_event) as events, (select count(*)::int from credit_refund) as refunds")).rows[0]).toEqual({ events: 0, refunds: 0 });
    } finally {
      await upgrade.drop();
    }
  });

  test("M4d-4, K-04: a second row for one event is refused", async () => {
    await asApp("insert into stripe_event (id, type, received_at) values ('evt_test_once', 'checkout.session.completed', $1)", [NOON]);

    await expect(asApp("insert into stripe_event (id, type, received_at) values ('evt_test_once', 'checkout.session.completed', $1)", [NOON])).rejects.toMatchObject({ code: "23505" });
  });

  test("M4d-4, K-04: a second purchase row for one purchase is refused", async () => {
    const { person, purchase } = await bought("se_twice");
    await asApp("insert into credit_ledger (account_id, amount, reason, caused_by, purchase_id, at) values ($1, 90, 'purchase', $1, $2, $3)", [person, purchase, NOON]);

    await expect(asApp("insert into credit_ledger (account_id, amount, reason, caused_by, purchase_id, at) values ($1, 90, 'purchase', $1, $2, $3)", [person, purchase, NOON])).rejects.toMatchObject({
      code: "23505",
    });
    expect((await db.client.query("select balance from credit_account where account_id = $1", [person])).rows[0].balance).toBe(90);
  });

  test("M4d-4, K-04: a Stripe refund is recorded once, and so is a Stripe dispute", async () => {
    const { purchase } = await bought("se_refund_once");
    await refundRow(purchase, { stripe_refund: "re_test_once" });
    await refundRow(purchase, { stripe_dispute: "du_test_once" });

    await expect(refundRow(purchase, { stripe_refund: "re_test_once" })).rejects.toMatchObject({ code: "23505" });
    await expect(refundRow(purchase, { stripe_dispute: "du_test_once" })).rejects.toMatchObject({ code: "23505" });
    // A refund the app asks for has no Stripe ID yet, and there may be several of those.
    await refundRow(purchase);
    await refundRow(purchase);
  });

  test("M4d-4, K-04: the app's role moves a refund on and marks a purchase disputed, but can't change what a refund was for or delete one", async () => {
    const { purchase } = await bought("se_moves");
    await refundRow(purchase);
    const id = (await db.client.query("select id from credit_refund where purchase_id = $1", [purchase])).rows[0].id;

    await asApp("update credit_refund set stripe_refund = 're_test_moves', state = 'failed', updated_at = $2 where id = $1", [id, NOON]);
    await asApp("update credit_purchase set disputed_at = $2 where id = $1", [purchase, NOON]);
    for (const change of ["purchase_id = purchase_id", "credits = 1", "cents = 1", "started_by = 'person'", "created_at = now()", "taken_by = null"]) {
      await expect(asApp(`update credit_refund set ${change} where id = $1`, [id]), change).rejects.toMatchObject({ code: "42501" });
    }
    await expect(asApp("delete from credit_refund where id = $1", [id])).rejects.toMatchObject({ code: "42501" });
    await expect(asApp("update stripe_event set type = 'x'")).rejects.toMatchObject({ code: "42501" });
    await expect(asApp("delete from stripe_event")).rejects.toMatchObject({ code: "42501" });
  });

  test("M4d-4, K-04: the deletion role can't read or write either table", async () => {
    await expect(asDeletion("select * from stripe_event")).rejects.toMatchObject({ code: "42501" });
    await expect(asDeletion("select * from credit_refund")).rejects.toMatchObject({ code: "42501" });
    await expect(asDeletion("insert into stripe_event (id, type, received_at) values ('evt_test_del', 'x', $1)", [NOON])).rejects.toMatchObject({ code: "42501" });
  });
});
