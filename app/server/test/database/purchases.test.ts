import { describe, expect, test } from "vitest";
import { createSeededIds } from "@steelman/shared/testing";
import { migrate, migrationNames } from "../../src/db/migrate.ts";
import { NOON, addAccount, asRole } from "../support/board.ts";
import { createTestDatabase, useTestDatabase } from "../support/database.ts";

// A purchase of credits in the database (K-04, M4d-3; plans/ai-buildout.md
// §7): what the database itself holds true, tried with plain SQL as the app's
// own role. The app writes a purchase once and may then change only its
// state, Stripe's two IDs, and its times, never who bought it, the pack, the
// credits, or the cents. Stripe's session and payment each belong to one
// purchase, and a purchase adds its credits with at most one ledger row.

const db = useTestDatabase({ migrated: true });
const ids = createSeededIds(2511);

/** A purchase written as the app writes one, as its own role, and its ID. */
async function purchase(buyer: string, { cents = 1000, credits = 90 } = {}): Promise<string> {
  const id = ids.itemId();
  await asRole(db.client, "steelman_app", () =>
    db.client.query(
      "insert into credit_purchase (id, buyer, pack, credits, cents, price_version, state, created_at) values ($1, $2, 'pack10', $3, $4, '2026-12-11-placeholder', 'started', $5)",
      [id, buyer, credits, cents, NOON],
    ),
  );
  return id;
}

/** A person with a credit account at zero. */
async function person(name: string): Promise<string> {
  const id = await addAccount(db.client, ids, name);
  await db.client.query("insert into credit_account (account_id, created_at, updated_at) values ($1, $2, $2)", [id, NOON]);
  return id;
}

describe("a purchase in the database", () => {
  test("M4d-3, K-04: the migration applies as an upgrade, adding an empty table and an empty column and changing nothing else", async () => {
    const upgrade = await createTestDatabase("purchases_upgrade");
    try {
      const before = migrationNames().filter((name) => name < "0025");
      await migrate(upgrade.url, { to: before.at(-1)! });
      const ada = await addAccount(upgrade.client, ids, "pu_upgrade");
      await upgrade.client.query("insert into credit_account (account_id, created_at, updated_at) values ($1, $2, $2)", [ada, NOON]);
      await upgrade.client.query("insert into credit_ledger (account_id, amount, reason, at) values ($1, 5, 'grant', $2)", [ada, NOON]);
      const ledgerBefore = (await upgrade.client.query("select * from credit_ledger order by id")).rows;

      const { applied } = await migrate(upgrade.url, { to: "0025_purchases" });

      expect(applied).toEqual(["0025_purchases"]);
      expect((await upgrade.client.query("select * from credit_ledger order by id")).rows).toEqual(ledgerBefore.map((row) => ({ ...row, purchase_id: null })));
      expect((await upgrade.client.query("select count(*)::int as n from credit_purchase")).rows[0].n).toBe(0);
    } finally {
      await upgrade.drop();
    }
  });

  test("M4d-3, K-04: the app's role writes a purchase and then changes its state, Stripe's IDs, and its times", async () => {
    const ada = await person("pu_moves");
    const id = await purchase(ada);

    await asRole(db.client, "steelman_app", async () => {
      await db.client.query("update credit_purchase set stripe_session = 'cs_test_moves' where id = $1", [id]);
      await db.client.query("update credit_purchase set state = 'paid', stripe_payment = 'pi_test_moves', paid_at = $2, credits_expire_at = $2 where id = $1", [id, NOON]);
      await db.client.query("update credit_purchase set state = 'expired', expired_at = $2 where id = $1", [id, NOON]);
    });

    expect((await db.client.query("select state, stripe_session, stripe_payment from credit_purchase where id = $1", [id])).rows[0]).toEqual({
      state: "expired",
      stripe_session: "cs_test_moves",
      stripe_payment: "pi_test_moves",
    });
  });

  test("M4d-3, K-04: the app's role can't change a purchase's buyer, pack, credits, cents, list version, or start time, or delete it", async () => {
    const ada = await person("pu_fixed");
    const ben = await person("pu_fixed_ben");
    const id = await purchase(ada);
    const before = (await db.client.query("select * from credit_purchase where id = $1", [id])).rows[0];

    for (const change of [
      ["buyer = $2", ben],
      ["pack = $2", "pack50"],
      ["credits = $2", 5000],
      ["cents = $2", 1],
      ["price_version = $2", "another"],
      ["created_at = $2", new Date("2027-01-01T00:00:00Z")],
      ["id = $2", "another-id"],
    ] as const) {
      await asRole(db.client, "steelman_app", async () => {
        await expect(db.client.query(`update credit_purchase set ${change[0]} where id = $1`, [id, change[1]]), change[0]).rejects.toThrow(/permission denied/);
      });
    }
    await asRole(db.client, "steelman_app", async () => {
      await expect(db.client.query("delete from credit_purchase where id = $1", [id])).rejects.toThrow(/permission denied/);
    });

    expect((await db.client.query("select * from credit_purchase where id = $1", [id])).rows[0]).toEqual(before);
  });

  test("M4d-3, K-04: the app's role can't write Stripe's IDs or the payment's times when it first writes a purchase", async () => {
    const ada = await person("pu_insert");

    await asRole(db.client, "steelman_app", async () => {
      await expect(
        db.client.query(
          "insert into credit_purchase (id, buyer, pack, credits, cents, price_version, state, created_at, paid_at) values ($1, $2, 'pack10', 90, 1000, 'v', 'paid', $3, $3)",
          [ids.itemId(), ada, NOON],
        ),
      ).rejects.toThrow(/permission denied/);
    });
  });

  test("M4d-3, K-04: one Stripe session and one Stripe payment each belong to one purchase", async () => {
    const ada = await person("pu_unique");
    const first = await purchase(ada);
    const second = await purchase(ada);
    await db.client.query("update credit_purchase set stripe_session = 'cs_test_same', stripe_payment = 'pi_test_same' where id = $1", [first]);

    await expect(db.client.query("update credit_purchase set stripe_session = 'cs_test_same' where id = $1", [second])).rejects.toThrow(/duplicate key/);
    await expect(db.client.query("update credit_purchase set stripe_payment = 'pi_test_same' where id = $1", [second])).rejects.toThrow(/duplicate key/);
  });

  test("M4d-3, K-04: a purchase adds its credits with at most one ledger row, while other rows may name it", async () => {
    const ada = await person("pu_once");
    const id = await purchase(ada);
    const add = (amount: number, reason: string) =>
      db.client.query("insert into credit_ledger (account_id, amount, reason, purchase_id, at) values ($1, $2, $3, $4, $5)", [ada, amount, reason, id, NOON]);

    await asRole(db.client, "steelman_app", async () => {
      await add(90, "purchase");
    });
    await asRole(db.client, "steelman_app", async () => {
      await expect(add(90, "purchase")).rejects.toThrow(/duplicate key/);
    });
    await asRole(db.client, "steelman_app", async () => {
      await add(-30, "reversal");
      await add(-30, "reversal");
    });

    expect((await db.client.query("select balance from credit_account where account_id = $1", [ada])).rows[0].balance).toBe(30);
  });

  test("M4d-3, K-04: a ledger row can only name a purchase that exists", async () => {
    const ada = await person("pu_exists");

    await expect(db.client.query("insert into credit_ledger (account_id, amount, reason, purchase_id, at) values ($1, 90, 'purchase', 'no-such-purchase', $2)", [ada, NOON])).rejects.toThrow(
      /foreign key/,
    );
  });
});
