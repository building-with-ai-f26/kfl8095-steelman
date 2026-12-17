import { describe, expect, test } from "vitest";
import { createSeededIds } from "@steelman/shared/testing";
import { migrate, migrationNames } from "../../src/db/migrate.ts";
import { NOON, addAccount, asRole, seedBoard } from "../support/board.ts";
import { createTestDatabase, useTestDatabase } from "../support/database.ts";

// Invitations by email (H-01, M-07, M3e-1; plans/architecture.md §2, the
// invite table): what the database itself holds true. An invitation names a
// real board and the real account that sent it, once per address per board,
// with its time given. The service adds, re-roles, and deletes invitations;
// account deletion may read and delete them and do nothing else.

const db = useTestDatabase({ migrated: true });
const ids = createSeededIds(3903);

const add = (client: typeof db.client, board: string, email: string, by: string) =>
  client.query("insert into invite (id, board_id, email, role, invited_by, invited_at) values ($1, $2, $3, 'voter', $4, $5)", [ids.itemId(), board, email, by, NOON]);

describe("the invite table", () => {
  test("H-01, M-01: the migration applies as an upgrade, with no invitation and the boards as they were", async () => {
    const upgrade = await createTestDatabase("invite_upgrade");
    try {
      const before = migrationNames().filter((name) => name < "0033");
      await migrate(upgrade.url, { to: before.at(-1)! });
      await seedBoard(upgrade.client, ids);
      const boardsBefore = (await upgrade.client.query("select * from board order by id")).rows;

      const { applied } = await migrate(upgrade.url, { to: "0033_invites" });

      expect(applied).toEqual(["0033_invites"]);
      expect((await upgrade.client.query("select * from board order by id")).rows).toEqual(boardsBefore);
      expect((await upgrade.client.query("select count(*)::int as n from invite")).rows[0].n).toBe(0);
    } finally {
      await upgrade.drop();
    }
  });

  test("H-01, M-01: an invitation names a real board and a real sender, once per address per board, with its time given", async () => {
    const b = await seedBoard(db.client, ids);
    await add(db.client, b.board, "maya@example.test", b.ana);

    await expect(add(db.client, b.board, "maya@example.test", b.ana)).rejects.toThrow(/duplicate key/);
    await expect(add(db.client, ids.boardId(), "lin@example.test", b.ana)).rejects.toThrow(/foreign key/);
    await expect(add(db.client, b.board, "lin@example.test", ids.itemId())).rejects.toThrow(/foreign key/);
    await expect(db.client.query("insert into invite (id, board_id, email, role, invited_by) values ($1, $2, 'kai@example.test', 'voter', $3)", [ids.itemId(), b.board, b.ana])).rejects.toThrow(/null value/);
  });

  test("H-01: the service reads, adds, re-roles, and deletes an invitation, and never changes its address or sender", async () => {
    const b = await seedBoard(db.client, ids);
    await asRole(db.client, "steelman_app", async () => {
      await add(db.client, b.board, "maya@example.test", b.ana);
      await db.client.query("update invite set role = 'editor' where board_id = $1", [b.board]);
      expect((await db.client.query("select role from invite where board_id = $1", [b.board])).rows).toEqual([{ role: "editor" }]);
    });
    for (const statement of ["update invite set email = 'lin@example.test' where board_id = $1", "update invite set invited_by = invited_by where board_id = $1", "update invite set board_id = board_id where board_id = $1"]) {
      await asRole(db.client, "steelman_app", async () => {
        await expect(db.client.query(statement, [b.board])).rejects.toThrow(/permission denied/);
      });
    }
    await asRole(db.client, "steelman_app", async () => {
      await db.client.query("delete from invite where board_id = $1", [b.board]);
    });
    expect((await db.client.query("select count(*)::int as n from invite where board_id = $1", [b.board])).rows[0].n).toBe(0);
  });

  test("M-07: account deletion reads and deletes invitations, and can do nothing else to them", async () => {
    const b = await seedBoard(db.client, ids);
    const lin = await addAccount(db.client, ids, "inv_lin");
    await add(db.client, b.board, "maya@example.test", b.ana);
    await add(db.client, b.board, "kept@example.test", b.ana);

    await asRole(db.client, "steelman_account_deletion", async () => {
      await db.client.query("delete from invite where board_id = $1 and email = 'maya@example.test'", [b.board]);
    });
    for (const statement of [
      ["insert into invite (id, board_id, email, role, invited_by, invited_at) values ($1, $2, 'new@example.test', 'voter', $3, $4)", [ids.itemId(), b.board, b.ana, NOON]],
      ["update invite set role = 'editor' where board_id = $1", [b.board]],
      ["update invite set invited_by = $2 where board_id = $1", [b.board, lin]],
    ] as const) {
      await asRole(db.client, "steelman_account_deletion", async () => {
        await expect(db.client.query(statement[0], [...statement[1]])).rejects.toThrow(/permission denied/);
      });
    }
    expect((await db.client.query("select email, role, invited_by from invite where board_id = $1", [b.board])).rows).toEqual([{ email: "kept@example.test", role: "voter", invited_by: b.ana }]);
  });
});
