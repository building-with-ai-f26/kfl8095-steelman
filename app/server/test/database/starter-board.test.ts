import pg from "pg";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { questionInput, optionNameInput, wordingInput, sourceInput, commentBodyInput, webLink } from "@steelman/shared";
import { createSeededIds } from "@steelman/shared/testing";
import type { IdSource } from "@steelman/shared";
import { createDatabase } from "../../src/db/database.ts";
import type { Db } from "../../src/db/database.ts";
import { giveStarterBoard, writeStarterBoard } from "../../src/starter-board.ts";
import { STARTER, STARTER_PEOPLE } from "../../src/starter-content.ts";
import { migrate, migrationNames } from "../../src/db/migrate.ts";
import { NOON, addAccount } from "../support/board.ts";
import { createTestDatabase, useTestDatabase } from "../support/database.ts";

// The starter steelman in the database (M-09): it is given once however many
// requests ask at the same moment, never half made, and every row of a copy
// is one that the app's own writes would have left.

const db = useTestDatabase({ migrated: true });
const ids = createSeededIds(3731);
const clock = { now: () => new Date(NOON) };
let kysely: Db;
beforeAll(() => {
  kysely = createDatabase(db.url);
});
afterAll(async () => {
  await kysely.destroy();
});

/** IDs that count up, so two steelmen made in the same order can be compared. */
const counting = (letter: string): IdSource => {
  let item = 0;
  return { boardId: () => `${letter}board-00001`, itemId: () => `${letter}item-${String(++item).padStart(14, "0")}` };
};
const boardsOf = async (account: string): Promise<string[]> => (await db.client.query("select id from board where created_by = $1 order by id", [account])).rows.map((row) => row.id);

describe("giving it", () => {
  test("M-09: ten requests at once give one copy", async () => {
    const account = await addAccount(db.client, ids, "sd_many", { confirmed: true });
    await Promise.all(Array.from({ length: 10 }, () => giveStarterBoard({ db: kysely, clock, ids }, account)));
    expect(await boardsOf(account)).toHaveLength(1);
    expect((await db.client.query("select role from board_member where account_id = $1", [account])).rows).toEqual([{ role: "owner" }]);
  });

  test("M-09: ten new people at once get one each, and share the same eleven example people", async () => {
    const accounts = [];
    for (let n = 0; n < 10; n++) accounts.push(await addAccount(db.client, ids, `sd_new_${n}`, { confirmed: true }));
    await Promise.all(accounts.map((account) => giveStarterBoard({ db: kysely, clock, ids }, account)));
    for (const account of accounts) expect(await boardsOf(account)).toHaveLength(1);
    expect((await db.client.query("select id from account where id like 'example.%'")).rows).toHaveLength(11);
  });

  test("M-09: a crash at any point leaves nothing, not even the note that it was given, and the next try gives it whole", async () => {
    const account = await addAccount(db.client, ids, "sd_crash", { confirmed: true });
    for (const table of ["board", "option", "version_revision", "assessment", "case_vote", "change", "published_order"]) {
      await db.client.query(`create function stop_here() returns trigger language plpgsql as $$ begin raise exception 'stopped'; end $$`);
      await db.client.query(`create trigger stop_here before insert on ${table} for each row execute function stop_here()`);
      await expect(giveStarterBoard({ db: kysely, clock, ids }, account), table).rejects.toThrow("stopped");
      await db.client.query(`drop trigger stop_here on ${table}`);
      await db.client.query("drop function stop_here()");
      expect(await boardsOf(account), table).toEqual([]);
      expect((await db.client.query("select starter_given from account where id = $1", [account])).rows, table).toEqual([{ starter_given: false }]);
    }
    await giveStarterBoard({ db: kysely, clock, ids }, account);
    expect(await boardsOf(account)).toHaveLength(1);
  });

  test("M-09: the service's own database role may do all of it", async () => {
    const account = await addAccount(db.client, ids, "sd_role", { confirmed: true });
    const url = new URL(db.url);
    url.searchParams.set("options", "-c role=steelman_app");
    const service = createDatabase(url.href);
    try {
      await service.transaction().execute((trx) => writeStarterBoard(trx, clock, ids, account));
      const other = await addAccount(db.client, ids, "sd_role_copy", { confirmed: true });
      await giveStarterBoard({ db: service, clock, ids }, other);
      expect(await boardsOf(other)).toHaveLength(1);
    } finally {
      await service.destroy();
    }
  });

  test("M-09, M-07: a deleted account gets none", async () => {
    const account = await addAccount(db.client, ids, "sd_gone", { confirmed: true });
    await db.client.query("update account set deleted_at = $2, email = null where id = $1", [account, NOON]);
    await giveStarterBoard({ db: kysely, clock, ids }, account);
    expect(await boardsOf(account)).toEqual([]);
  });

  test("M-09: the steelman that copies are taken from is never left in the database", async () => {
    expect((await db.client.query("select id from board where id like 'starter%'")).rows).toEqual([]);
    expect((await db.client.query("select id from account where id like 'starter%'")).rows).toEqual([]);
  });
});

// A new account's first Home has its steelman even when another sign-in is giving one at the same moment (the report
// of December 17). A copy gives up after two seconds behind a lock; these are the two locks a sign-in met.
describe("giving it while another sign-in gives one", () => {
  test("M-09: while another sign-in for the same account is still giving it, this one returns at once without an error, and the account ends with one copy", async () => {
    const account = await addAccount(db.client, ids, "sd_same", { confirmed: true });
    // The other sign-in holds the account's row, as its copy does until it is saved.
    const other = new pg.Client({ connectionString: db.url });
    await other.connect();
    try {
      await other.query("begin");
      await other.query("select id from account where id = $1 for no key update", [account]);
      const started = Date.now();
      await giveStarterBoard({ db: kysely, clock, ids }, account);
      expect(Date.now() - started).toBeLessThan(1000);
      expect(await boardsOf(account)).toEqual([]);
      await other.query("rollback");
    } finally {
      await other.end();
    }
    // That one gave nothing here, so the next sign-in gives it.
    await giveStarterBoard({ db: kysely, clock, ids }, account);
    expect(await boardsOf(account)).toHaveLength(1);
  });

  test("M-09: the first new account in a database gets its copy even while another account's first copy holds the new example people for longer than two seconds", async () => {
    const fresh = await createTestDatabase("starter_board_first");
    const freshDb = createDatabase(fresh.url);
    const other = new pg.Client({ connectionString: fresh.url });
    let saved: Promise<void> = Promise.resolve();
    try {
      await migrate(fresh.url);
      const account = await addAccount(fresh.client, ids, "sd_first", { confirmed: true });
      await other.connect();
      // Another account's first copy has added the eleven example people and hasn't saved yet.
      await other.query("begin");
      await other.query("insert into account (id, username, created_at, deleted_at) select id, id, now(), now() from unnest($1::text[]) as id", [STARTER_PEOPLE]);
      saved = new Promise<void>((resolve, reject) => setTimeout(() => other.query("commit").then(() => resolve(), reject), 2500));
      await giveStarterBoard({ db: freshDb, clock, ids }, account);
      await saved;
      expect((await fresh.client.query("select id from board where created_by = $1", [account])).rows).toHaveLength(1);
      expect((await fresh.client.query("select id from account where id like 'example.%'")).rows).toHaveLength(11);
    } finally {
      await saved.catch(() => {});
      await other.end();
      await freshDb.destroy();
      await fresh.drop();
    }
  });
});

describe("a copy", () => {
  test("M-09: every row in every table is the row the app's own writes leave, the change log and the order included", async () => {
    const direct = await addAccount(db.client, ids, "sd_direct", { confirmed: true });
    const copied = await addAccount(db.client, ids, "sd_copied", { confirmed: true });
    const written = await kysely.transaction().execute((trx) => writeStarterBoard(trx, clock, counting("d"), direct));
    await giveStarterBoard({ db: kysely, clock, ids: counting("c") }, copied);
    const [copy] = await boardsOf(copied);

    // Every table that has a board_id, found in the database, so a table added later is compared too.
    const tables = (await db.client.query("select table_name from information_schema.columns where table_schema = 'public' and column_name = 'board_id' order by table_name")).rows.map((row) => row.table_name as string);
    const contents = async (board: string, letter: string, owner: string) => {
      const read: Record<string, string[]> = {};
      for (const [table, column] of [["board", "id"], ...tables.map((table) => [table, "board_id"])] as const) {
        const { rows } = await db.client.query(`select (to_jsonb(t) - 'changed_seq')::text as row from ${table} t where ${column} = $1`, [board]);
        read[table] = rows.map((row) => (row.row as string).replaceAll(owner, "owner").replaceAll(`${letter}item-`, "item-").replaceAll(`${letter}board-`, "board-")).sort();
      }
      return read;
    };
    // The database has everything written at once stamped with one change number, the board's last, so the stamps are
    // checked apart from the rest. The numbers that say when each thing was added, and those of the change log, are kept.
    const last = Number((await db.client.query("select last_seq from board where id = $1", [copy])).rows[0].last_seq);
    for (const table of ["option", "argument", "version", "source", "comment", "published_order"]) {
      expect((await db.client.query(`select distinct changed_seq::int as seq from ${table} where board_id = $1`, [copy])).rows, table).toEqual([{ seq: last }]);
    }
    const expected = await contents(written, "d", direct);
    expect(await contents(copy!, "c", copied)).toEqual(expected);
    for (const table of ["board_member", "option", "argument", "version", "version_revision", "source", "revision_source", "importance_vote", "articulation_vote", "assessment", "case_vote", "comment", "change", "published_order"]) {
      expect(expected[table]!.length, table).toBeGreaterThan(0);
    }
  });

  test("M-09: it is made in few enough steps not to slow a sign-in", async () => {
    const account = await addAccount(db.client, ids, "sd_quick", { confirmed: true });
    const asked: string[] = [];
    const watched = kysely.withPlugin({ transformQuery: ({ node }) => (asked.push(node.kind), node), transformResult: async ({ result }) => result });
    await giveStarterBoard({ db: watched, clock, ids }, account);
    expect(await boardsOf(account)).toHaveLength(1);
    expect(asked.length).toBeLessThanOrEqual(31);
    asked.length = 0;
    await giveStarterBoard({ db: watched, clock, ids }, account);
    expect(asked).toHaveLength(1);
  });
});

describe("what it says", () => {
  test("M-09: every text is one a person could have saved, and every source is an https link", () => {
    expect(questionInput.parse(STARTER.question)).toBe(STARTER.question);
    for (const option of STARTER.options) {
      expect(optionNameInput.parse(option.name)).toBe(option.name);
      for (const wording of option.arguments.flatMap((argument) => argument.wordings)) {
        expect(wordingInput.parse(wording.text)).toBe(wording.text);
        for (const comment of wording.comments ?? []) expect(commentBodyInput.parse(comment.body)).toBe(comment.body);
        if (!wording.evidence) continue;
        const { name, locator, finding } = wording.evidence.source;
        expect(sourceInput.parse({ name, locator, finding, backsUp: "", limits: "" })).toMatchObject({ name, locator, finding });
        expect(webLink(locator)).toMatch(/^https:\/\//);
      }
    }
    expect(STARTER_PEOPLE).toHaveLength(11);
  });
});

test("M-09: migration 0037 only adds a column that every account already there starts with as not given, so the version still running works", async () => {
  expect(migrationNames().find((name) => name.startsWith("0037_"))).toBe("0037_starter_steelman");
  const upgrade = await createTestDatabase("starter_upgrade");
  try {
    await migrate(upgrade.url, { to: migrationNames().filter((name) => name < "0037").at(-1)! });
    const before = await addAccount(upgrade.client, ids, "sd_before", { confirmed: true });
    await migrate(upgrade.url);
    // As the version before this one adds an account: without naming the column.
    const during = await addAccount(upgrade.client, ids, "sd_during", { confirmed: true });
    const { rows } = await upgrade.client.query("select starter_given from account where id = any($1)", [[before, during]]);
    expect(rows).toEqual([{ starter_given: false }, { starter_given: false }]);
    expect((await upgrade.client.query("select id from board")).rows).toEqual([]);
  } finally {
    await upgrade.drop();
  }
});
