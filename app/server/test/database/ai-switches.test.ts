import { describe, expect, test } from "vitest";
import { createSeededIds } from "@steelman/shared/testing";
import { migrate, migrationNames } from "../../src/db/migrate.ts";
import { NOON, addAccount, asRole, seedBoard } from "../support/board.ts";
import { createTestDatabase, useTestDatabase } from "../support/database.ts";
import { addSpace } from "../support/space.ts";

// The three AI switches as columns (K-04, M4b-1; plans/ai-buildout.md §4,
// "Data"): `board.ai_on`, `space.ai_on`, `space.ai_checks`, `space.ai_drafts`,
// and `account.ai_on`. AI is off on every steelman and in every space until
// someone turns it on, and on for each person, whose own switch only hides AI
// from them. Turning a space's AI on allows both its features. Migration 0022
// only adds, so the code already running keeps working (AGENTS.md rule 7).

const db = useTestDatabase({ migrated: true });
const ids = createSeededIds(2203);

describe("the AI switches in the database", () => {
  test("M4b-1, K-04: on a database upgraded from 0021 with rows in it, the defaults are off, off, and on, and nothing else changes", async () => {
    const upgrade = await createTestDatabase("ai_switches_upgrade");
    try {
      const before = migrationNames().filter((name) => name < "0022");
      expect(before.at(-1)).toBe("0021_suspension");
      await migrate(upgrade.url, { to: before.at(-1)! });
      const b = await seedBoard(upgrade.client, ids);
      const space = await addSpace(upgrade.client, ids, b.ana);
      await upgrade.client.query("update board set space_id = $2 where id = $1", [b.board, space]);
      const rows = async () => ({
        board: (await upgrade.client.query("select * from board where id = $1", [b.board])).rows[0],
        space: (await upgrade.client.query("select * from space where id = $1", [space])).rows[0],
        accounts: (await upgrade.client.query("select * from account where id in ($1, $2) order by id", [b.ana, b.ben])).rows,
      });
      const old = await rows();

      const { applied } = await migrate(upgrade.url, { to: migrationNames().find((name) => name.startsWith("0022"))! });

      expect(applied).toHaveLength(1);
      expect(applied[0]).toMatch(/^0022_/);
      const now = await rows();
      expect(now.board).toEqual({ ...old.board, ai_on: false });
      expect(now.space).toEqual({ ...old.space, ai_on: false, ai_checks: true, ai_drafts: true });
      expect(now.accounts).toEqual(old.accounts.map((account) => ({ ...account, ai_on: true })));
    } finally {
      await upgrade.drop();
    }
  });

  test("M4b-1, K-04: a new steelman, space, and account take the same defaults, and a switch is never empty", async () => {
    const b = await seedBoard(db.client, ids);
    const space = await addSpace(db.client, ids, b.ana);

    expect((await db.client.query("select ai_on from board where id = $1", [b.board])).rows[0]).toEqual({ ai_on: false });
    expect((await db.client.query("select ai_on, ai_checks, ai_drafts from space where id = $1", [space])).rows[0]).toEqual({ ai_on: false, ai_checks: true, ai_drafts: true });
    expect((await db.client.query("select ai_on from account where id = $1", [b.ana])).rows[0]).toEqual({ ai_on: true });
    for (const [table, column, id] of [
      ["board", "ai_on", b.board],
      ["space", "ai_on", space],
      ["space", "ai_checks", space],
      ["space", "ai_drafts", space],
      ["account", "ai_on", b.ana],
    ] as const) {
      await expect(db.client.query(`update ${table} set ${column} = null where id = $1`, [id]), `${table}.${column}`).rejects.toThrow(/null value/);
    }
  });

  test("M4b-1, K-04: the service's own role may turn each switch, with no new grant", async () => {
    const b = await seedBoard(db.client, ids);
    const space = await addSpace(db.client, ids, b.ana);
    const other = await addAccount(db.client, ids, "ai_other");

    await asRole(db.client, "steelman_app", async () => {
      await db.client.query("update board set ai_on = true where id = $1", [b.board]);
      await db.client.query("update space set ai_on = true, ai_checks = false, ai_drafts = false where id = $1", [space]);
      await db.client.query("update account set ai_on = false where id = $1", [other]);
    });

    expect((await db.client.query("select ai_on from board where id = $1", [b.board])).rows[0]).toEqual({ ai_on: true });
    expect((await db.client.query("select ai_on, ai_checks, ai_drafts from space where id = $1", [space])).rows[0]).toEqual({ ai_on: true, ai_checks: false, ai_drafts: false });
    expect((await db.client.query("select ai_on, created_at from account where id = $1", [other])).rows[0]).toEqual({ ai_on: false, created_at: new Date(NOON) });
  });
});
