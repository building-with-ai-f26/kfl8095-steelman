import { beforeAll, describe, expect, test } from "vitest";
import { createSeededIds } from "@steelman/shared/testing";
import { NOON, asRole, seedBoard, write } from "../support/board.ts";
import type { SeededBoard } from "../support/board.ts";
import { useTestDatabase } from "../support/database.ts";

// The votes on a side's whole case (B-10, M5-2; migration 0031). Invariant 1
// (plans/architecture.md §2) for case_vote: one row per person per steelman,
// so a person agrees with one side at a time and a second row can only
// replace the first.

const db = useTestDatabase({ migrated: true });
const ids = createSeededIds(331);
let b: SeededBoard;
beforeAll(async () => {
  b = await seedBoard(db.client, ids);
});

const AGREE = "insert into case_vote (board_id, account_id, option_id, strongest, agreed_at) values ($1, $2, $3, $4, $5)";

describe("invariant 1 for the votes on a side's case", () => {
  test("M5-2, B-10, B-08: a second row for one person on one steelman is refused, even on the other side", async () => {
    await write(db.client, b.board, () => db.client.query(AGREE, [b.board, b.ana, b.yes, null, NOON]));

    await expect(write(db.client, b.board, () => db.client.query(AGREE, [b.board, b.ana, b.no, true, NOON]))).rejects.toThrow(/duplicate key/);
    await expect(write(db.client, b.board, () => db.client.query(AGREE, [b.board, b.ana, b.yes, null, NOON]))).rejects.toThrow(/duplicate key/);
  });

  test("M5-2, B-10: two people may agree with the same side", async () => {
    await write(db.client, b.board, () => db.client.query(AGREE, [b.board, b.ben, b.yes, false, NOON]));

    const rows = await db.client.query("select count(*)::int as n from case_vote where option_id = $1", [b.yes]);
    expect(rows.rows[0].n).toBe(2);
  });

  test("M5-2, B-10: a row needs the board's next change number, as every vote does", async () => {
    await expect(db.client.query("update case_vote set strongest = true where board_id = $1 and account_id = $2", [b.board, b.ana])).rejects.toThrow(/change number/);
  });

  test("M5-2, B-10: a row names an option on its own board", async () => {
    const other = await seedBoard(db.client, ids);

    await expect(write(db.client, b.board, () => db.client.query(AGREE, [b.board, other.ana, other.yes, null, NOON]))).rejects.toThrow(/foreign key/);
  });

  test("M5-2, B-10: an option starts with no agreement and no answers", async () => {
    const counts = await db.client.query("select agree_voters, strongest_yes, strongest_no from option where id = $1", [b.no]);

    expect(counts.rows).toEqual([{ agree_voters: 0, strongest_yes: 0, strongest_no: 0 }]);
  });
});

describe("what each role may do with the votes on a side's case", () => {
  test("M5-2, B-10: the service's role adds, changes, and takes back a row, and keeps the option's counts", async () => {
    const other = await seedBoard(db.client, ids);
    await asRole(db.client, "steelman_app", () =>
      write(db.client, other.board, async (seq) => {
        await db.client.query(AGREE, [other.board, other.ben, other.yes, null, NOON]);
        await db.client.query("update case_vote set strongest = true, answered_at = $3 where board_id = $1 and account_id = $2", [other.board, other.ben, NOON]);
        await db.client.query("delete from case_vote where board_id = $1 and account_id = $2", [other.board, other.ben]);
        await db.client.query("update option set agree_voters = 0, strongest_yes = 0, strongest_no = 0, changed_seq = $2 where id = $1", [other.yes, seq]);
      }),
    );

    const left = await db.client.query("select count(*)::int as n from case_vote where board_id = $1", [other.board]);
    expect(left.rows[0].n).toBe(0);
  });

  test("M5-2, B-10: the account-deletion role may read and delete a person's rows and recount the option", async () => {
    const other = await seedBoard(db.client, ids);
    await write(db.client, other.board, () => db.client.query(AGREE, [other.board, other.ben, other.yes, true, NOON]));

    await asRole(db.client, "steelman_account_deletion", () =>
      write(db.client, other.board, async (seq) => {
        expect((await db.client.query("select option_id from case_vote where account_id = $1", [other.ben])).rows).toEqual([{ option_id: other.yes }]);
        await db.client.query("delete from case_vote where account_id = $1", [other.ben]);
        await db.client.query("update option set agree_voters = 0, strongest_yes = 0, strongest_no = 0, changed_seq = $2 where id = $1", [other.yes, seq]);
      }),
    );

    const left = await db.client.query("select count(*)::int as n from case_vote where board_id = $1", [other.board]);
    expect(left.rows[0].n).toBe(0);
  });
});
