import { describe, expect, test } from "vitest";
import type pg from "pg";
import { createSeededIds } from "@steelman/shared/testing";
import { migrate, migrationNames } from "../../src/db/migrate.ts";
import { NOON, addAccount, asRole } from "../support/board.ts";
import { createTestDatabase, useTestDatabase } from "../support/database.ts";

// Each person's credit account and the ledger (K-04, M4b-3; plans/ai-buildout.md
// §4, "Data" and "Credits, step by step"): what the database itself holds true,
// tried with plain SQL. A ledger row is never changed or deleted by the app's
// role. The balance moves only in the statement that adds a ledger row, and
// the app's role can't set it. A spend is refunded at most once, and a refund
// names a spend on the same account for the opposite amount. A balance below
// zero is allowed, because M4d's reversal needs it.

const db = useTestDatabase({ migrated: true });
const ids = createSeededIds(2311);

/** A person with a credit account at zero, made as the app makes one. */
async function person(name: string): Promise<string> {
  const id = await addAccount(db.client, ids, name);
  await db.client.query("insert into credit_account (account_id, created_at, updated_at) values ($1, $2, $2)", [id, NOON]);
  return id;
}

interface Row {
  account: string;
  amount: number;
  reason: string;
  causedBy?: string | null;
  refundOf?: string | null;
}
const add = async (client: pg.Client, row: Row): Promise<string> =>
  (
    await client.query("insert into credit_ledger (account_id, amount, reason, caused_by, note, refund_of, at) values ($1, $2, $3, $4, null, $5, $6) returning id", [
      row.account,
      row.amount,
      row.reason,
      row.causedBy ?? null,
      row.refundOf ?? null,
      NOON,
    ])
  ).rows[0].id;
const balance = async (account: string): Promise<number> => (await db.client.query("select balance from credit_account where account_id = $1", [account])).rows[0].balance;
const ledgerSum = async (account: string): Promise<number> =>
  (await db.client.query("select coalesce(sum(amount), 0)::int as sum from credit_ledger where account_id = $1", [account])).rows[0].sum;

describe("the credit account and the ledger in the database", () => {
  test("M4b-3, K-04: the migration applies as an upgrade, adding two empty tables and changing nothing else", async () => {
    const upgrade = await createTestDatabase("credits_upgrade");
    try {
      const before = migrationNames().filter((name) => name < "0023");
      await migrate(upgrade.url, { to: before.at(-1)! });
      await addAccount(upgrade.client, ids, "cr_upgrade");
      const accountsBefore = (await upgrade.client.query("select * from account order by id")).rows;

      const { applied } = await migrate(upgrade.url, { to: "0023_credits" });

      expect(applied).toEqual(["0023_credits"]);
      expect((await upgrade.client.query("select * from account order by id")).rows).toEqual(accountsBefore);
      expect((await upgrade.client.query("select count(*)::int as n from credit_account")).rows[0].n).toBe(0);
      expect((await upgrade.client.query("select count(*)::int as n from credit_ledger")).rows[0].n).toBe(0);
    } finally {
      await upgrade.drop();
    }
  });

  test("M4b-3, K-04, M-01: no column of the two tables takes its value from the database's clock", async () => {
    const defaults = await db.client.query(
      `select column_name, column_default from information_schema.columns
       where table_name in ('credit_account', 'credit_ledger') and column_default ~* '(now\\(|current_timestamp|clock_timestamp|current_date|localtimestamp)'`,
    );
    const times = await db.client.query(
      "select table_name, column_name, is_nullable from information_schema.columns where table_name in ('credit_account', 'credit_ledger') and data_type like 'timestamp%' order by 1, 2",
    );

    expect(defaults.rows).toEqual([]);
    expect(times.rows.length).toBeGreaterThan(0);
    expect(times.rows.every((row) => row.is_nullable === "NO")).toBe(true);
  });

  test("M4b-3, K-04: a credit account starts at zero, and each ledger row moves the balance in the statement that adds it", async () => {
    const ada = await person("cr_moves");

    expect(await balance(ada)).toBe(0);
    await asRole(db.client, "steelman_app", async () => {
      await add(db.client, { account: ada, amount: 50, reason: "grant" });
      await add(db.client, { account: ada, amount: -20, reason: "spend", causedBy: ada });
    });

    expect(await balance(ada)).toBe(30);
    expect(await ledgerSum(ada)).toBe(30);
  });

  test("M4b-3, K-04: the app's role adds ledger rows but never changes or deletes one", async () => {
    const ada = await person("cr_append");
    const row = await add(db.client, { account: ada, amount: 10, reason: "grant" });

    await asRole(db.client, "steelman_app", async () => {
      expect(await add(db.client, { account: ada, amount: 5, reason: "grant" })).toBeTruthy();
      await expect(db.client.query("update credit_ledger set amount = 1000 where id = $1", [row])).rejects.toThrow(/permission denied/);
      await expect(db.client.query("update credit_ledger set note = 'changed' where id = $1", [row])).rejects.toThrow(/permission denied/);
      await expect(db.client.query("delete from credit_ledger where id = $1", [row])).rejects.toThrow(/permission denied/);
    });
    expect(await balance(ada)).toBe(15);
  });

  test("M4b-3, K-04: the app's role can't set a balance, by an update or when it makes the account", async () => {
    const ada = await person("cr_balance");
    const ben = await addAccount(db.client, ids, "cr_balance_ben");

    await asRole(db.client, "steelman_app", async () => {
      await expect(db.client.query("update credit_account set balance = 1000 where account_id = $1", [ada])).rejects.toThrow(/permission denied/);
    });
    await asRole(db.client, "steelman_app", async () => {
      await expect(db.client.query("insert into credit_account (account_id, balance, created_at, updated_at) values ($1, 1000, $2, $2)", [ben, NOON])).rejects.toThrow(/permission denied/);
    });
    await asRole(db.client, "steelman_app", async () => {
      await expect(db.client.query("delete from credit_account where account_id = $1", [ada])).rejects.toThrow(/permission denied/);
    });
    await asRole(db.client, "steelman_app", async () => {
      // What the app may do: make the account at zero, and touch its time, which is how it locks the row.
      await db.client.query("insert into credit_account (account_id, created_at, updated_at) values ($1, $2, $2)", [ben, NOON]);
      await db.client.query("update credit_account set updated_at = $2 where account_id = $1", [ben, NOON]);
    });
    expect(await balance(ada)).toBe(0);
    expect(await balance(ben)).toBe(0);
  });

  test("M4b-3, K-04: a ledger row's amount is never zero, and it names a real credit account, a real causer, and its time", async () => {
    const ada = await person("cr_keys");
    const nobody = ids.itemId();
    const noCredit = await addAccount(db.client, ids, "cr_keys_none");

    await expect(add(db.client, { account: ada, amount: 0, reason: "grant" })).rejects.toThrow(/check constraint/);
    await expect(add(db.client, { account: noCredit, amount: 5, reason: "grant" })).rejects.toThrow(/foreign key/);
    await expect(add(db.client, { account: ada, amount: 5, reason: "grant", causedBy: nobody })).rejects.toThrow(/foreign key/);
    await expect(db.client.query("insert into credit_ledger (account_id, amount, reason) values ($1, 5, 'grant')", [ada])).rejects.toThrow(/null value/);
    await expect(db.client.query("insert into credit_ledger (account_id, amount, at) values ($1, 5, $2)", [ada, NOON])).rejects.toThrow(/null value/);
    expect(await balance(ada)).toBe(0);
  });

  test("M4b-3, K-04: a balance may go below zero, as a reversal of spent credits needs", async () => {
    const ada = await person("cr_below");

    await add(db.client, { account: ada, amount: 5, reason: "grant" });
    await add(db.client, { account: ada, amount: -8, reason: "reversal" });

    expect(await balance(ada)).toBe(-3);
  });

  test("M4b-3, K-04: a spend is refunded at most once, even with on conflict do nothing", async () => {
    const ada = await person("cr_once");
    await add(db.client, { account: ada, amount: 20, reason: "grant" });
    const spend = await add(db.client, { account: ada, amount: -6, reason: "spend", causedBy: ada });

    await asRole(db.client, "steelman_app", async () => {
      await add(db.client, { account: ada, amount: 6, reason: "refund", refundOf: spend });
    });
    await asRole(db.client, "steelman_app", async () => {
      await expect(add(db.client, { account: ada, amount: 6, reason: "refund", refundOf: spend })).rejects.toThrow(/duplicate key/);
    });
    await asRole(db.client, "steelman_app", async () => {
      // A skipped row must not move the balance either.
      await db.client.query("insert into credit_ledger (account_id, amount, reason, refund_of, at) values ($1, 6, 'refund', $2, $3) on conflict (refund_of) do nothing", [ada, spend, NOON]);
    });

    expect(await balance(ada)).toBe(20);
    expect(await ledgerSum(ada)).toBe(20);
  });

  test("M4b-3, K-04: a refund must name a spend on the same account for the opposite amount", async () => {
    const ada = await person("cr_refund_ada");
    const ben = await person("cr_refund_ben");
    await add(db.client, { account: ada, amount: 20, reason: "grant" });
    const grant = await add(db.client, { account: ben, amount: 20, reason: "grant" });
    const adaSpend = await add(db.client, { account: ada, amount: -6, reason: "spend", causedBy: ada });

    await asRole(db.client, "steelman_app", async () => {
      await expect(add(db.client, { account: ben, amount: 6, reason: "refund", refundOf: adaSpend })).rejects.toThrow(/same account/);
    });
    await asRole(db.client, "steelman_app", async () => {
      await expect(add(db.client, { account: ada, amount: 5, reason: "refund", refundOf: adaSpend })).rejects.toThrow(/opposite amount/);
    });
    await asRole(db.client, "steelman_app", async () => {
      await expect(add(db.client, { account: ada, amount: -6, reason: "refund", refundOf: adaSpend })).rejects.toThrow(/opposite amount/);
    });
    await asRole(db.client, "steelman_app", async () => {
      // A grant took nothing, so there is nothing to give back.
      await expect(add(db.client, { account: ben, amount: -20, reason: "refund", refundOf: grant })).rejects.toThrow(/spend/);
    });
    await expect(add(db.client, { account: ada, amount: 6, reason: "refund", refundOf: "999999" })).rejects.toThrow(/No such ledger row|foreign key/);

    expect(await balance(ada)).toBe(14);
    expect(await balance(ben)).toBe(20);
    expect(await ledgerSum(ada)).toBe(14);
  });

  test("M4b-3, K-04, M-07: account deletion reads both tables, locks the account, and adds a ledger row, and can do nothing else to them", async () => {
    const ada = await person("cr_deletion");
    const row = await add(db.client, { account: ada, amount: 9, reason: "grant" });

    await asRole(db.client, "steelman_account_deletion", async () => {
      expect((await db.client.query("select balance from credit_account where account_id = $1", [ada])).rows[0].balance).toBe(9);
      expect((await db.client.query("select count(*)::int as n from credit_ledger where account_id = $1", [ada])).rows[0].n).toBe(1);
      await db.client.query("update credit_account set updated_at = $2 where account_id = $1", [ada, NOON]);
      // Named column by column, as deleteAccount writes it: the role may not name a refund_of.
      await db.client.query("insert into credit_ledger (account_id, amount, reason, at) values ($1, -9, 'write_off', $2)", [ada, NOON]);
    });
    expect(await balance(ada)).toBe(0);

    for (const statement of [
      ["update credit_account set balance = 5 where account_id = $1", [ada]],
      ["delete from credit_account where account_id = $1", [ada]],
      ["update credit_ledger set amount = 1 where id = $1", [row]],
      ["update credit_ledger set note = 'x' where id = $1", [row]],
      ["delete from credit_ledger where id = $1", [row]],
      ["insert into credit_account (account_id, created_at, updated_at) values ($1, $2, $2)", [ids.itemId(), NOON]],
    ] as const) {
      await asRole(db.client, "steelman_account_deletion", async () => {
        await expect(db.client.query(statement[0], [...statement[1]]), statement[0]).rejects.toThrow(/permission denied/);
      });
    }
  });
});
