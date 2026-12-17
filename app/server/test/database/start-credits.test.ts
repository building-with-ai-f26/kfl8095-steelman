import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createSeededIds } from "@steelman/shared/testing";
import { START_CREDITS, giveStartCredits, spendCredits } from "../../src/credits.ts";
import { createDatabase } from "../../src/db/database.ts";
import type { Db } from "../../src/db/database.ts";
import { migrate, migrationNames } from "../../src/db/migrate.ts";
import { lotsOf } from "../../src/payments/expiry.ts";
import { NOON, addAccount } from "../support/board.ts";
import { createTestDatabase } from "../support/database.ts";

// The 25 starting credits of the accounts that were there first (K-04, the
// builder's decision of December 17; plans/ai-buildout.md §7): migration 0036
// gives them once to each person's account, and an index keeps every account
// to one such row, so the version still running, the new one, and the
// migration can't double them between them.

const ids = createSeededIds(3611);
const NAME = migrationNames().find((name) => name.startsWith("0036_"))!;
const BEFORE = migrationNames().filter((name) => name < "0036").at(-1)!;

let upgrade: Awaited<ReturnType<typeof createTestDatabase>>;
let db: Db;
const people: Record<string, string> = {};

const add = (account: string, amount: number, reason: string) =>
  upgrade.client.query("insert into credit_ledger (account_id, amount, reason, at) values ($1, $2, $3, $4)", [account, amount, reason, NOON]);
const open = (account: string) => upgrade.client.query("insert into credit_account (account_id, created_at, updated_at) values ($1, $2, $2)", [account, NOON]);
const balanceOf = async (account: string): Promise<number | null> => (await upgrade.client.query("select balance from credit_account where account_id = $1", [account])).rows[0]?.balance ?? null;
const startRows = async (account: string) =>
  (await upgrade.client.query("select amount, reason, caused_by, purchase_id, job_id from credit_ledger where account_id = $1 and reason = 'grant' and caused_by = account_id", [account])).rows;

beforeAll(async () => {
  upgrade = await createTestDatabase("start_credits_upgrade");
  await migrate(upgrade.url, { to: BEFORE });
  for (const name of ["fresh", "holder", "debtor", "suspended", "deleted", "raced"]) people[name] = await addAccount(upgrade.client, ids, `sc_${name}`, { confirmed: true });
  // A test account, as the example boards' are, has no email.
  people.example = await addAccount(upgrade.client, ids, "sc_example");
  await upgrade.client.query("update account set suspended_at = $2 where id = $1", [people.suspended, NOON]);
  await upgrade.client.query("update account set deleted_at = $2, email = null, email_verified = false where id = $1", [people.deleted, NOON]);
  // The two stand-ins, made as the app makes them.
  for (const name of ["steelman", "deleted_account"]) await upgrade.client.query("insert into account (id, username, created_at, deleted_at) values ($1, $1, $2, $2)", [name, NOON]);
  await open(people.holder!);
  await add(people.holder!, 10, "grant");
  // A person whose bank took back a payment after they spent some of it.
  await open(people.debtor!);
  await add(people.debtor!, 10, "grant");
  await add(people.debtor!, -10, "spend");
  await add(people.debtor!, -8, "adjustment");
  await migrate(upgrade.url);
  db = createDatabase(upgrade.url);
});
afterAll(async () => {
  await db.destroy();
  await upgrade.drop();
});

describe("migration 0036 gives each account that was there its starting credits", () => {
  test("K-04: each person's account gets 25 once, as a grant it caused itself, on top of what it held", async () => {
    expect(NAME).toBe("0036_start_credits");
    for (const [name, balance] of [["fresh", 25], ["holder", 35], ["debtor", 17]] as const) {
      expect(await startRows(people[name]!), name).toEqual([{ amount: 25, reason: "grant", caused_by: people[name], purchase_id: null, job_id: null }]);
      expect(await balanceOf(people[name]!), name).toBe(balance);
    }
  });

  test("K-04: a suspended, deleted, or example account and the two stand-ins get none", async () => {
    for (const account of [people.suspended!, people.deleted!, people.example!, "steelman", "deleted_account"]) {
      expect(await startRows(account), account).toEqual([]);
      expect(await balanceOf(account), account).toBeNull();
    }
  });

  test("K-04: every balance still equals its ledger's sum", async () => {
    const drifted = await upgrade.client.query("select a.account_id from credit_account a where a.balance <> (select coalesce(sum(amount), 0) from credit_ledger where account_id = a.account_id)");
    expect(drifted.rows).toEqual([]);
  });

  test("K-04: the new version gives an account the migration reached nothing more, and an account the old version made during the deploy its 25 once", async () => {
    await giveStartCredits(db, people.fresh!, new Date(NOON));
    expect(await balanceOf(people.fresh!)).toBe(25);

    // The old version makes an account after the migration and writes no credits for it.
    const between = await addAccount(upgrade.client, ids, "sc_between", { confirmed: true });
    expect(await balanceOf(between)).toBeNull();
    await giveStartCredits(db, between, new Date(NOON));
    await giveStartCredits(db, between, new Date(NOON));
    expect(await balanceOf(between)).toBe(25);
    expect(await startRows(between)).toHaveLength(1);
  });

  test("K-04: the database itself refuses a second starting row, and still takes the builder's grants", async () => {
    const account = people.holder!;
    await expect(
      upgrade.client.query("insert into credit_ledger (account_id, amount, reason, caused_by, at) values ($1, 25, 'grant', $1, $2)", [account, NOON]),
    ).rejects.toThrow(/credit_ledger_one_start/);
    await upgrade.client.query("insert into credit_ledger (account_id, amount, reason, caused_by, at) values ($1, 5, 'grant', 'steelman', $2), ($1, 5, 'grant', null, $2)", [account, NOON]);
    expect(await balanceOf(account)).toBe(45);
  });

  test("K-04: the version already running reads the row as a grant, so it works out whose credits are left as before, and a debt is paid first", async () => {
    expect(await lotsOf(db, people.fresh!)).toMatchObject({ granted: 25, purchases: [], debt: 0 });
    expect(await lotsOf(db, people.debtor!)).toMatchObject({ granted: 17, purchases: [], debt: 0 });
  });
});

describe("giving an account its starting credits", () => {
  test("K-04: ten requests at once, with a spend among them, give 25 once", async () => {
    const racer = await addAccount(upgrade.client, ids, "sc_racer", { confirmed: true });
    const spend = () => db.transaction().execute((trx) => spendCredits(trx, { account: racer, price: 1, at: new Date(NOON) }));
    const results = await Promise.all([...Array.from({ length: 5 }, () => giveStartCredits(db, racer, new Date(NOON)).then(() => null)), spend(), ...Array.from({ length: 5 }, () => giveStartCredits(db, racer, new Date(NOON)).then(() => null))]);
    const spent = results.some((result) => result?.status === "spent") ? 1 : 0;
    expect(await startRows(racer)).toHaveLength(1);
    expect(await balanceOf(racer)).toBe(START_CREDITS - spent);
  });

  test("K-04: a suspended account gets none until it is unsuspended, and a deleted one gets none", async () => {
    await giveStartCredits(db, people.suspended!, new Date(NOON));
    await giveStartCredits(db, people.deleted!, new Date(NOON));
    expect(await balanceOf(people.suspended!)).toBeNull();
    expect(await balanceOf(people.deleted!)).toBeNull();

    await upgrade.client.query("update account set suspended_at = null where id = $1", [people.suspended]);
    await giveStartCredits(db, people.suspended!, new Date(NOON));
    expect(await balanceOf(people.suspended!)).toBe(25);
  });

  test("K-04: an account being deleted at that moment gets none once the deletion is done", async () => {
    const leaver = people.raced!;
    await upgrade.client.query("delete from credit_ledger where account_id = $1", [leaver]);
    await upgrade.client.query("delete from credit_account where account_id = $1", [leaver]);
    await upgrade.client.query("begin");
    await upgrade.client.query("update account set deleted_at = $2, email = null where id = $1", [leaver, NOON]);
    const giving = giveStartCredits(db, leaver, new Date(NOON));
    await new Promise((done) => setTimeout(done, 100));
    await upgrade.client.query("commit");
    await giving;
    expect(await balanceOf(leaver)).toBeNull();
  });
});
