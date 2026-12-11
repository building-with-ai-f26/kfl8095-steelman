import { describe, expect, test } from "vitest";
import { createSeededIds } from "@steelman/shared/testing";
import { NOON, addAccount, asRole } from "../support/board.ts";
import { useTestDatabase } from "../support/database.ts";

// A purchase's credits expire once (K-04, M4d-5; plans/ai-buildout.md §7):
// migration 0027 lets a purchase have at most one expiry row, so two daily
// runs at once can't both write one. Tried with plain SQL as the app's role.

const db = useTestDatabase({ migrated: true });
const ids = createSeededIds(2553);

describe("expiry in the database", () => {
  test("M4d-5, K-04: a second expiry row for one purchase is refused, while other reasons may name a purchase more than once", async () => {
    const ada = await addAccount(db.client, ids, "pe_ada");
    const purchase = ids.itemId();
    await asRole(db.client, "steelman_app", async () => {
      await db.client.query("insert into credit_account (account_id, created_at, updated_at) values ($1, $2, $2)", [ada, NOON]);
      await db.client.query(
        "insert into credit_purchase (id, buyer, pack, credits, cents, price_version, state, created_at) values ($1, $2, 'pack10', 90, 1000, '2026-12-11-placeholder', 'started', $3)",
        [purchase, ada, NOON],
      );
      await db.client.query("insert into credit_ledger (account_id, amount, reason, purchase_id, at) values ($1, 90, 'purchase', $2, $3)", [ada, purchase, NOON]);
      await db.client.query("insert into credit_ledger (account_id, amount, reason, purchase_id, at) values ($1, -10, 'reversal', $2, $3), ($1, -5, 'reversal', $2, $3)", [ada, purchase, NOON]);
      await db.client.query("insert into credit_ledger (account_id, amount, reason, purchase_id, at) values ($1, -40, 'expiry', $2, $3)", [ada, purchase, NOON]);
    });

    await expect(
      asRole(db.client, "steelman_app", () => db.client.query("insert into credit_ledger (account_id, amount, reason, purchase_id, at) values ($1, -35, 'expiry', $2, $3)", [ada, purchase, NOON])),
    ).rejects.toMatchObject({ code: "23505" });
    expect((await db.client.query("select balance from credit_account where account_id = $1", [ada])).rows[0].balance).toBe(35);
  });
});
