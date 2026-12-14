import { describe, expect, test } from "vitest";
import { createSeededIds } from "@steelman/shared/testing";
import { NOON, addAccount, asRole, seedBoard, write } from "../support/board.ts";
import type { SeededBoard } from "../support/board.ts";
import { useTestDatabase } from "../support/database.ts";

// What migration 0030 holds true about a draft's origin (K-03, K-04, M4f-1;
// the second reader's fixes), tried with plain SQL as the app's own role:
//
//   * a job is the origin of at most one revision;
//   * a revision's origin is a job asked for by the revision's author;
//   * a job's revision, when it is set from empty, names a revision whose
//     origin is that job. The job's foreign key to its revision (migration
//     0024) already makes the wording come first, so the check runs when the
//     job is updated.

const db = useTestDatabase({ migrated: true });
const ids = createSeededIds(3101);

/** A draft job of the seeded row, asked for by `asker` (Ben unless named). */
async function draftJob(b: SeededBoard, asker = b.ben): Promise<string> {
  const id = ids.itemId();
  await db.client.query(
    `insert into ai_job (id, kind, board_id, argument_id, asked_by, price, price_version, cost_cap_usd, state, created_at)
     values ($1, 'wording_draft', $2, $3, $4, 3, 'v1', 0.25, 'queued', $5)`,
    [id, b.board, b.argument, asker, NOON],
  );
  return id;
}

/** The statements that add a wording at revision 1 by `author`, naming `origin`, inside a change of the board. */
async function insertWording(b: SeededBoard, seq: string, origin: string | null, author = b.ben): Promise<string> {
  const version = ids.itemId();
  await db.client.query(
    `insert into version (id, board_id, argument_id, author_id, created_at, created_seq, current_rev, changed_seq)
     values ($1, $2, $3, $4, $5, $6, 1, $6)`,
    [version, b.board, b.argument, author, NOON, seq],
  );
  await db.client.query(
    `insert into version_revision (version_id, board_id, rev, wording, context, why, created_by, created_at, origin_job)
     values ($1, $2, 1, $3, '', 'created', $4, $5, $6)`,
    [version, b.board, `A clearer wording ${version}.`, author, NOON, origin],
  );
  return version;
}

const addWording = (b: SeededBoard, origin: string | null, author = b.ben): Promise<string> => write(db.client, b.board, (seq) => insertWording(b, seq, origin, author));

describe("a draft's origin in the database", () => {
  test("M4f-1, K-03: a job can be the origin of at most one revision", async () => {
    const b = await seedBoard(db.client, ids);
    const job = await draftJob(b);
    await asRole(db.client, "steelman_app", () => addWording(b, job));
    await asRole(db.client, "steelman_app", async () => {
      await expect(addWording(b, job)).rejects.toThrow(/version_revision_origin_once/);
    });
    expect((await db.client.query("select count(*)::int as n from version_revision where origin_job = $1", [job])).rows[0].n).toBe(1);
  });

  test("M4f-1, K-03: a revision's origin must be a job its own author asked for", async () => {
    const b = await seedBoard(db.client, ids);
    const anasJob = await draftJob(b, b.ana);
    await asRole(db.client, "steelman_app", async () => {
      await expect(addWording(b, anasJob, b.ben)).rejects.toThrow(/asked for by the revision's author/);
    });
    const cleo = await addAccount(db.client, ids, "cleo");
    await asRole(db.client, "steelman_app", async () => {
      await expect(addWording(b, anasJob, cleo)).rejects.toThrow(/asked for by the revision's author/);
    });
    // The owner of the tables is held to it too.
    await expect(addWording(b, anasJob, b.ben)).rejects.toThrow(/asked for by the revision's author/);
    // Ana's own wording may name her job, and a wording with no origin is anyone's.
    await asRole(db.client, "steelman_app", () => addWording(b, anasJob, b.ana));
    await asRole(db.client, "steelman_app", () => addWording(b, null, b.ben));
  });

  test("M4f-1, K-03: the runner's order, the wording first and then the job naming it, in one transaction, is taken", async () => {
    const b = await seedBoard(db.client, ids);
    const job = await draftJob(b);
    const version = await asRole(db.client, "steelman_app", () =>
      write(db.client, b.board, async (seq) => {
        const added = await insertWording(b, seq, job);
        await db.client.query("update ai_job set version_id = $2, rev = 1 where id = $1", [job, added]);
        return added;
      }),
    );
    expect((await db.client.query("select version_id, rev from ai_job where id = $1", [job])).rows).toEqual([{ version_id: version, rev: 1 }]);
  });

  test("M4f-1, K-03: a job can't name a wording that isn't its own draft: someone else's, another job's, or one with no origin", async () => {
    const b = await seedBoard(db.client, ids);
    const job = await draftJob(b);
    const other = await draftJob(b);
    const othersDraft = await addWording(b, other);
    const plain = await addWording(b, null);

    for (const [version, why] of [
      [b.version, "the seeded wording"],
      [othersDraft, "another job's draft"],
      [plain, "a wording with no origin"],
    ] as const) {
      await asRole(db.client, "steelman_app", async () => {
        await expect(db.client.query("update ai_job set version_id = $2, rev = 1 where id = $1", [job, version]), why).rejects.toThrow(/names a revision whose origin is that job/);
      });
    }
    expect((await db.client.query("select version_id from ai_job where id = $1", [job])).rows).toEqual([{ version_id: null }]);
  });

  test("M4f-1, K-02: a check, which names its revision when it starts, is still added as before", async () => {
    const b = await seedBoard(db.client, ids);
    await asRole(db.client, "steelman_app", () =>
      db.client.query(
        `insert into ai_job (id, kind, board_id, version_id, rev, asked_by, price, price_version, cost_cap_usd, state, created_at)
         values ($1, 'check', $2, $3, 1, $4, 1, 'v1', 0.05, 'queued', $5)`,
        [ids.itemId(), b.board, b.version, b.ben, NOON],
      ),
    );
  });
});
