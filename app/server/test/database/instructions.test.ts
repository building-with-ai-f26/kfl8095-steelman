import { describe, expect, test } from "vitest";
import { createSeededIds } from "@steelman/shared/testing";
import { migrate, migrationNames } from "../../src/db/migrate.ts";
import { asRole, seedBoard } from "../support/board.ts";
import { createTestDatabase, useTestDatabase } from "../support/database.ts";

// A steelman's instructions (I-09, M7-2) as a column: `board.instructions`, empty (null) until its Owner writes some.
// Migration 0039 only adds, so the code already running keeps working (AGENTS.md rule 7), and the role that erases a
// steelman may empty it with the question (invariant 6).

const db = useTestDatabase({ migrated: true });
const ids = createSeededIds(3901);

describe("a steelman's instructions in the database", () => {
  test("I-09: on a database upgraded from 0038 with rows in it, every steelman has no instructions, and nothing else changes", async () => {
    const upgrade = await createTestDatabase("instructions_upgrade");
    try {
      const before = migrationNames().filter((name) => name < "0039");
      expect(before.at(-1)).toBe("0038_deleted_steelmen");
      await migrate(upgrade.url, { to: before.at(-1)! });
      const b = await seedBoard(upgrade.client, ids);
      const old = (await upgrade.client.query("select * from board where id = $1", [b.board])).rows[0];

      const { applied } = await migrate(upgrade.url, { to: migrationNames().find((name) => name.startsWith("0039"))! });

      expect(applied).toHaveLength(1);
      expect(applied[0]).toMatch(/^0039_/);
      expect((await upgrade.client.query("select * from board where id = $1", [b.board])).rows[0]).toEqual({ ...old, instructions: null });
    } finally {
      await upgrade.drop();
    }
  });

  test("I-09: the column may be empty and has no default, and the database sets no length, as the service checks it (Q24)", async () => {
    const { rows } = await db.client.query("select is_nullable, column_default, data_type, character_maximum_length from information_schema.columns where table_name = 'board' and column_name = 'instructions'");

    expect(rows).toEqual([{ is_nullable: "YES", column_default: null, data_type: "text", character_maximum_length: null }]);
  });

  test("I-09, M-07: the role that erases a steelman may empty its instructions, as it may its question", async () => {
    const b = await seedBoard(db.client, ids);
    await db.client.query("update board set instructions = 'Read chapter 3.' where id = $1", [b.board]);

    await asRole(db.client, "steelman_account_deletion", async () => {
      await db.client.query("update board set instructions = null where id = $1", [b.board]);
    });

    expect((await db.client.query("select instructions from board where id = $1", [b.board])).rows[0].instructions).toBeNull();
    const { rows } = await db.client.query("select has_column_privilege('steelman_account_deletion', 'board', 'instructions', 'UPDATE') as erase, has_column_privilege('steelman_app', 'board', 'instructions', 'UPDATE') as service");
    expect(rows[0]).toEqual({ erase: true, service: true });
  });
});
