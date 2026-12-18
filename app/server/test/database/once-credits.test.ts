import { createHash } from "node:crypto";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createSeededIds } from "@steelman/shared/testing";
import { START_CREDITS, giveStartCredits, startCreditAddress } from "../../src/credits.ts";
import { createDatabase } from "../../src/db/database.ts";
import type { Db } from "../../src/db/database.ts";
import { migrate, migrationNames } from "../../src/db/migrate.ts";
import { NOON, addAccount, asRole } from "../support/board.ts";
import { createTestDatabase, useTestDatabase } from "../support/database.ts";

// The free credits go to each email address once, ever (K-04, M-07; the
// builder's decision of December 18: "The free credit limit should really just
// be 25. Deleting and re-creating an account shouldn't give more."). Migration
// 0041 keeps, for each address that has had them, a keyed one-way hash of the
// address and the day, and nothing that names the account. The service adds a
// row and never changes or deletes one, and the role that deletes an account
// can't touch the table at all, so a deletion leaves the row behind.

const db = useTestDatabase({ migrated: true });
const ids = createSeededIds(4101);
/** Not a secret: it keys the hashes in a throwaway test database only. */
const SECRET = "test-only-signing-key-not-a-secret-0000000000";
const NAME = migrationNames().find((name) => name.startsWith("0041_"))!;

let kysely: Db;
beforeAll(() => {
  kysely = createDatabase(db.url);
});
afterAll(async () => {
  await kysely.destroy();
});

const balanceOf = async (account: string): Promise<number> => (await db.client.query("select balance from credit_account where account_id = $1", [account])).rows[0]?.balance ?? 0;
const emailOf = async (account: string): Promise<string> => (await db.client.query("select email from account where id = $1", [account])).rows[0].email;
/** Deletes an account as Delete account leaves it: the email erased and the account marked deleted. */
const erase = (account: string) => db.client.query("update account set email = null, email_verified = false, deleted_at = $2 where id = $1", [account, NOON]);
/** Makes an account with the address given, as signing up does. */
const accountWith = async (email: string): Promise<string> => {
  const id = ids.itemId();
  await db.client.query("insert into account (id, email, email_verified, created_at) values ($1, $2, true, $3)", [id, email, NOON]);
  return id;
};

describe("the table of addresses that had their free credits", () => {
  test("M-07, K-04: migration 0041 adds a table that holds only a hash and a day, keyed by the hash, with nothing that names an account", async () => {
    expect(NAME).toBe("0041_start_credit_address");
    const columns = await db.client.query(
      "select column_name, data_type, is_nullable, column_default, character_maximum_length from information_schema.columns where table_schema = 'public' and table_name = 'start_credit_address' order by ordinal_position",
    );
    expect(columns.rows).toEqual([
      { column_name: "address_hash", data_type: "text", is_nullable: "NO", column_default: null, character_maximum_length: null },
      { column_name: "given_on", data_type: "date", is_nullable: "NO", column_default: null, character_maximum_length: null },
    ]);
    const constraints = await db.client.query("select contype, pg_get_constraintdef(oid) as def from pg_constraint where conrelid = 'start_credit_address'::regclass order by contype");
    expect(constraints.rows).toEqual([{ contype: "p", def: "PRIMARY KEY (address_hash)" }]);
  });

  test("M-07, K-04: the database refuses the same hash twice", async () => {
    await db.client.query("insert into start_credit_address (address_hash, given_on) values ('twice', '2026-12-18')");
    await expect(db.client.query("insert into start_credit_address (address_hash, given_on) values ('twice', '2026-12-19')")).rejects.toThrow(/duplicate key/);
  });

  test("M-07, K-04: the service may read and add a row, and may never change or delete one", async () => {
    await asRole(db.client, "steelman_app", async () => {
      await db.client.query("insert into start_credit_address (address_hash, given_on) values ('by_service', '2026-12-18')");
      expect((await db.client.query("select given_on::text as day from start_credit_address where address_hash = 'by_service'")).rows).toEqual([{ day: "2026-12-18" }]);
    });
    for (const statement of ["update start_credit_address set given_on = '2026-12-19' where address_hash = 'by_service'", "delete from start_credit_address where address_hash = 'by_service'"]) {
      await asRole(db.client, "steelman_app", async () => {
        await expect(db.client.query(statement)).rejects.toThrow(/permission denied/);
      });
    }
    expect((await db.client.query("select count(*)::int as n from start_credit_address where address_hash = 'by_service'")).rows[0].n).toBe(1);
  });

  test("M-07, K-04: the role that deletes an account can't read, add, change, or delete a row", async () => {
    await db.client.query("insert into start_credit_address (address_hash, given_on) values ('kept', '2026-12-18')");
    for (const statement of [
      "select * from start_credit_address",
      "insert into start_credit_address (address_hash, given_on) values ('by_deletion', '2026-12-18')",
      "update start_credit_address set given_on = '2026-12-19'",
      "delete from start_credit_address",
    ]) {
      await asRole(db.client, "steelman_account_deletion", async () => {
        await expect(db.client.query(statement), statement).rejects.toThrow(/permission denied/);
      });
    }
    expect((await db.client.query("select count(*)::int as n from start_credit_address where address_hash = 'kept'")).rows[0].n).toBe(1);
  });

  test("M-07, K-04: on a database upgraded from 0040 with accounts in it, the migration adds no row, because only the service holds the key", async () => {
    const upgrade = await createTestDatabase("once_credits_upgrade");
    try {
      await migrate(upgrade.url, { to: migrationNames().filter((name) => name < "0041").at(-1)! });
      await addAccount(upgrade.client, ids, "oc_before", { confirmed: true });
      const ledger = (await upgrade.client.query("select * from credit_ledger order by id")).rows;

      const { applied } = await migrate(upgrade.url, { to: NAME });

      expect(applied).toEqual([NAME]);
      expect((await upgrade.client.query("select count(*)::int as n from start_credit_address")).rows[0].n).toBe(0);
      expect((await upgrade.client.query("select * from credit_ledger order by id")).rows).toEqual(ledger);
    } finally {
      await upgrade.drop();
    }
  });
});

describe("giving the free credits once per address", () => {
  test("K-04, M-07: the hash is keyed, so it is neither the address nor the address's plain SHA-256, and it ignores capitals and spaces around the address", () => {
    const hash = startCreditAddress(SECRET, "ada@x.edu");
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(hash).not.toContain("ada");
    expect(hash).not.toBe(createHash("sha256").update("ada@x.edu").digest("hex"));
    expect(startCreditAddress(SECRET, "  ADA@X.edu ")).toBe(hash);
    expect(startCreditAddress("another-key-for-the-test-only-000000000000000", "ada@x.edu")).not.toBe(hash);
  });

  test("K-04, M-07: an address gets its 25 once: a new account with it after the first is deleted gets none, and a different address still gets 25", async () => {
    const first = await accountWith("once@x.edu");
    await giveStartCredits(kysely, first, new Date(NOON), SECRET);
    expect(await balanceOf(first)).toBe(START_CREDITS);
    await erase(first);

    const again = await accountWith("once@x.edu");
    await giveStartCredits(kysely, again, new Date(NOON), SECRET);
    await giveStartCredits(kysely, again, new Date(NOON), SECRET);
    expect(await balanceOf(again)).toBe(0);
    expect((await db.client.query("select count(*)::int as n from credit_ledger where account_id = $1", [again])).rows[0].n).toBe(0);

    const other = await accountWith("other@x.edu");
    await giveStartCredits(kysely, other, new Date(NOON), SECRET);
    expect(await balanceOf(other)).toBe(START_CREDITS);
  });

  test("K-04, M-07: the row holds the hash and the day, and no address, account ID, or time of day", async () => {
    const account = await accountWith("day@x.edu");
    await giveStartCredits(kysely, account, new Date(NOON), SECRET);
    const { rows } = await db.client.query("select address_hash, given_on::text as day from start_credit_address where address_hash = $1", [startCreditAddress(SECRET, "day@x.edu")]);
    expect(rows).toEqual([{ address_hash: startCreditAddress(SECRET, "day@x.edu"), day: new Date(NOON).toISOString().slice(0, 10) }]);
    const everything = JSON.stringify((await db.client.query("select address_hash, given_on::text from start_credit_address")).rows);
    expect(everything).not.toContain("@");
    expect(everything).not.toContain(account);
  });

  test("K-04, M-07: an account given its credits before this change has its address remembered when it is next given a session", async () => {
    const old = await accountWith("before@x.edu");
    await giveStartCredits(kysely, old, new Date(NOON));
    expect(await balanceOf(old)).toBe(START_CREDITS);
    const hash = startCreditAddress(SECRET, await emailOf(old));
    expect((await db.client.query("select count(*)::int as n from start_credit_address where address_hash = $1", [hash])).rows[0].n).toBe(0);

    await giveStartCredits(kysely, old, new Date(NOON), SECRET);
    expect((await db.client.query("select count(*)::int as n from start_credit_address where address_hash = $1", [hash])).rows[0].n).toBe(1);
    expect(await balanceOf(old)).toBe(START_CREDITS);
  });

  test("K-04: an account with no email, such as a test account, still gets 25", async () => {
    const example = await addAccount(db.client, ids, "oc_example");
    await giveStartCredits(kysely, example, new Date(NOON), SECRET);
    expect(await balanceOf(example)).toBe(START_CREDITS);
  });
});
