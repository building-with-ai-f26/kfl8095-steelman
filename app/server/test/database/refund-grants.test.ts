import { describe, expect, test } from "vitest";
import { createSeededIds } from "@steelman/shared/testing";
import { NOON, addAccount, asRole } from "../support/board.ts";
import { useTestDatabase } from "../support/database.ts";

// What account deletion may do to purchases and refunds (K-04, M4d-6;
// migration 0028). Delete account refunds what is unused of each purchase
// Stripe will still refund, in the transaction that erases the account
// (plans/ai-buildout.md §7). So its role reads the few columns of a purchase
// and of its refunds that work out the unused share, adds a reversal ledger
// row that names the purchase, and adds a refund row that is asked. Nothing
// more: it can't read Stripe's IDs, change or delete a refund, or touch a
// purchase. Each line is plain SQL as that role.

const db = useTestDatabase({ migrated: true });
const ids = createSeededIds(2631);

const asDeletion = (text: string, values: unknown[] = []) => asRole(db.client, "steelman_account_deletion", () => db.client.query(text, values));
const asApp = (text: string, values: unknown[] = []) => asRole(db.client, "steelman_app", () => db.client.query(text, values));
const DENIED = { code: "42501" };

/** A person with a credit account, a paid purchase of 90 credits for 1000 cents, and one refund row Stripe started. */
async function bought(name: string): Promise<{ person: string; purchase: string; refund: string }> {
  const person = await addAccount(db.client, ids, name);
  await db.client.query("insert into credit_account (account_id, created_at, updated_at) values ($1, $2, $2)", [person, NOON]);
  const purchase = ids.itemId();
  await asApp("insert into credit_purchase (id, buyer, pack, credits, cents, price_version, state, created_at) values ($1, $2, 'pack10', 90, 1000, '2026-12-11-placeholder', 'started', $3)", [
    purchase,
    person,
    NOON,
  ]);
  await asApp("update credit_purchase set state = 'paid', stripe_payment = $2, paid_at = $3, credits_expire_at = $3 where id = $1", [purchase, `pi_test_${purchase}`, NOON]);
  const refund = ids.itemId();
  await asApp("insert into credit_refund (id, purchase_id, credits, cents, stripe_refund, started_by, state, created_at, updated_at) values ($1, $2, 9, 100, $3, 'stripe', 'sent', $4, $4)", [
    refund,
    purchase,
    `re_test_${refund}`,
    NOON,
  ]);
  return { person, purchase, refund };
}

describe("the deletion role and refunds", () => {
  test("M4d-6, K-04: it reads what works out a purchase's unused share, and nothing of Stripe's", async () => {
    const { purchase } = await bought("rg_ada");

    const read = await asDeletion("select id, buyer, credits, cents, state, paid_at, disputed_at, credits_expire_at from credit_purchase where id = $1", [purchase]);
    expect(read.rows).toHaveLength(1);
    expect((await asDeletion("select purchase_id, cents, state from credit_refund where purchase_id = $1", [purchase])).rows).toEqual([{ purchase_id: purchase, cents: 100, state: "sent" }]);

    for (const column of ["stripe_session", "stripe_payment", "pack", "price_version"]) {
      await expect(asDeletion(`select ${column} from credit_purchase`)).rejects.toMatchObject(DENIED);
    }
    for (const column of ["stripe_refund", "stripe_dispute", "id", "credits", "started_by", "taken_by", "returned_by"]) {
      await expect(asDeletion(`select ${column} from credit_refund`)).rejects.toMatchObject(DENIED);
    }
    await expect(asDeletion("select * from stripe_event")).rejects.toMatchObject(DENIED);
  });

  test("M4d-6, K-04: it adds a reversal row naming the purchase and an asked refund row, and no other column of either", async () => {
    const { person, purchase } = await bought("rg_ben");

    const taken = await asDeletion("insert into credit_ledger (account_id, amount, reason, purchase_id, at) values ($1, -60, 'reversal', $2, $3) returning id", [person, purchase, NOON]);
    await asDeletion("insert into credit_refund (id, purchase_id, credits, cents, started_by, state, taken_by, created_at, updated_at) values ($1, $2, 60, 666, 'deletion', 'asked', $3, $4, $4)", [
      ids.itemId(),
      purchase,
      taken.rows[0].id,
      NOON,
    ]);

    await expect(
      asDeletion("insert into credit_refund (id, purchase_id, credits, cents, stripe_refund, started_by, state, created_at, updated_at) values ($1, $2, 1, 1, 're_test_x', 'deletion', 'asked', $3, $3)", [
        ids.itemId(),
        purchase,
        NOON,
      ]),
    ).rejects.toMatchObject(DENIED);
    await expect(
      asDeletion("insert into credit_refund (id, purchase_id, credits, cents, started_by, state, returned_by, created_at, updated_at) values ($1, $2, 1, 1, 'deletion', 'asked', $3, $4, $4)", [
        ids.itemId(),
        purchase,
        taken.rows[0].id,
        NOON,
      ]),
    ).rejects.toMatchObject(DENIED);
  });

  test("M4d-6, K-04: it can't change or delete a refund, or write a purchase", async () => {
    const { purchase, refund } = await bought("rg_cam");

    for (const column of ["state = 'failed'", "stripe_refund = null", "returned_by = null", "updated_at = now()", "credits = 0", "cents = 0"]) {
      await expect(asDeletion(`update credit_refund set ${column} where id = $1`, [refund])).rejects.toMatchObject(DENIED);
    }
    await expect(asDeletion("delete from credit_refund where id = $1", [refund])).rejects.toMatchObject(DENIED);
    for (const column of ["state = 'expired'", "disputed_at = now()", "stripe_payment = null", "credits_expire_at = now()"]) {
      await expect(asDeletion(`update credit_purchase set ${column} where id = $1`, [purchase])).rejects.toMatchObject(DENIED);
    }
    await expect(
      asDeletion("insert into credit_purchase (id, buyer, pack, credits, cents, price_version, state, created_at) values ($1, 'x', 'pack10', 1, 1, 'v', 'paid', $2)", [ids.itemId(), NOON]),
    ).rejects.toMatchObject(DENIED);
    await expect(asDeletion("delete from credit_purchase where id = $1", [purchase])).rejects.toMatchObject(DENIED);
    await expect(asDeletion("insert into stripe_event (id, type, received_at) values ('evt_test_rg', 'x', $1)", [NOON])).rejects.toMatchObject(DENIED);
  });
});

describe("the app's role and a payment after a deletion", () => {
  test("M4d-4, K-04: it can lock the account to read whether it was deleted, and write the deletion's refund with its reversal, so no new grant is needed", async () => {
    const { person, purchase } = await bought("rg_dot");

    expect((await asApp("select deleted_at from account where id = $1 for share", [person])).rows).toEqual([{ deleted_at: null }]);
    const taken = await asApp("insert into credit_ledger (account_id, amount, reason, purchase_id, at) values ($1, -90, 'reversal', $2, $3) returning id", [person, purchase, NOON]);
    await asApp("insert into credit_refund (id, purchase_id, credits, cents, started_by, state, taken_by, created_at, updated_at) values ($1, $2, 90, 1000, 'deletion', 'asked', $3, $4, $4)", [
      ids.itemId(),
      purchase,
      taken.rows[0].id,
      NOON,
    ]);

    expect((await db.client.query("select started_by, state from credit_refund where purchase_id = $1 and started_by = 'deletion'", [purchase])).rows).toEqual([{ started_by: "deletion", state: "asked" }]);
  });
});
