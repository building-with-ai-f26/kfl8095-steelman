import { describe, expect, test } from "vitest";
import { createSeededIds } from "@steelman/shared/testing";
import { migrate, migrationNames } from "../../src/db/migrate.ts";
import { NOON, asRole, seedBoard, write } from "../support/board.ts";
import type { SeededBoard } from "../support/board.ts";
import { createTestDatabase, useTestDatabase } from "../support/database.ts";

// What migration 0030 holds true for AI drafts (K-03, K-04, M4f-1), tried
// with plain SQL as the app's own role:
//
//   version_revision.origin_job  the AI job a revision came from, on the same
//                                board, set when the revision is added and
//                                never changed after.
//   ai_job.argument_id/option_id what a draft is for, on the job's own board.
//   ai_job.focus                 the asker's note, which may only be cleared.
//   ai_job.version_id/rev        set once from empty, so a draft can name the
//                                wording it posted, and never changed after.

const db = useTestDatabase({ migrated: true });
const ids = createSeededIds(3001);

/** A wording draft for the seeded argument, asked for by Ben, written as the app writes one. */
async function addDraftJob(b: SeededBoard, { focus = "Make it shorter." as string | null, argument = b.argument as string | null, option = null as string | null } = {}): Promise<string> {
  const id = ids.itemId();
  await db.client.query(
    `insert into ai_job (id, kind, board_id, argument_id, option_id, focus, asked_by, price, price_version, cost_cap_usd, state, created_at)
     values ($1, 'wording_draft', $2, $3, $4, $5, $6, 3, 'v1', 0.25, 'queued', $7)`,
    [id, b.board, argument, option, focus, b.ben, NOON],
  );
  return id;
}

/** A new wording of the seeded argument at revision 1, whose revision names `origin` as its job. */
async function addDraftedWording(b: SeededBoard, origin: string | null, board = b.board, argument = b.argument): Promise<string> {
  const version = ids.itemId();
  await write(db.client, board, async (seq) => {
    await db.client.query(
      `insert into version (id, board_id, argument_id, author_id, created_at, created_seq, current_rev, changed_seq)
       values ($1, $2, $3, $4, $5, $6, 1, $6)`,
      [version, board, argument, b.ben, NOON, seq],
    );
    await db.client.query(
      `insert into version_revision (version_id, board_id, rev, wording, context, why, created_by, created_at, origin_job)
       values ($1, $2, 1, 'A clearer wording.', '', 'created', $3, $4, $5)`,
      [version, board, b.ben, NOON, origin],
    );
  });
  return version;
}

describe("the draft's columns in the database", () => {
  test("M4f-1, K-03: the upgrade from 0029 with a seed leaves every job and revision as it was, with the new columns empty", async () => {
    const upgrade = await createTestDatabase("wording_drafts_upgrade");
    try {
      await migrate(upgrade.url, { to: "0029_check_results" });
      const seedIds = createSeededIds(3002);
      const b = await seedBoard(upgrade.client, seedIds);
      await upgrade.client.query(
        `insert into ai_job (id, kind, board_id, version_id, rev, asked_by, price, price_version, cost_cap_usd, state, created_at)
         values ($1, 'check', $2, $3, 1, $4, 1, 'v1', 0.05, 'queued', $5), ($6, 'test', $2, null, null, $4, 1, 'v1', 0.01, 'queued', $5)`,
        [seedIds.itemId(), b.board, b.version, b.ben, NOON, seedIds.itemId()],
      );
      const jobsBefore = (await upgrade.client.query("select * from ai_job order by id")).rows;
      const revisionsBefore = (await upgrade.client.query("select * from version_revision order by version_id, rev")).rows;
      expect(jobsBefore).toHaveLength(2);
      expect(revisionsBefore.length).toBeGreaterThan(1);

      const later = migrationNames().filter((name) => name > "0029_check_results");
      const { applied } = await migrate(upgrade.url, { to: later[0]! });

      expect(applied).toEqual([later[0]]);
      const jobsAfter = (await upgrade.client.query("select * from ai_job order by id")).rows;
      expect(jobsAfter).toEqual(jobsBefore.map((job) => ({ ...job, argument_id: null, option_id: null, focus: null, draft_counts: null })));
      const revisionsAfter = (await upgrade.client.query("select * from version_revision order by version_id, rev")).rows;
      expect(revisionsAfter).toEqual(revisionsBefore.map((revision) => ({ ...revision, origin_job: null })));
    } finally {
      await upgrade.drop();
    }
  });

  test("M4f-1, K-03: the app's role adds a draft job and a wording whose revision names it, and reads both back", async () => {
    const b = await seedBoard(db.client, ids);
    const job = await asRole(db.client, "steelman_app", () => addDraftJob(b));
    const version = await asRole(db.client, "steelman_app", () => addDraftedWording(b, job));
    const saved = (await db.client.query("select origin_job from version_revision where version_id = $1", [version])).rows;
    expect(saved).toEqual([{ origin_job: job }]);
  });

  test("M4f-1, K-03: a revision's origin can't change once set, nor be set on a revision that had none, as the app or as any role", async () => {
    const b = await seedBoard(db.client, ids);
    const job = await addDraftJob(b);
    const other = await addDraftJob(b);
    const drafted = await addDraftedWording(b, job);
    const ordinary = await addDraftedWording(b, null);

    for (const [version, origin] of [
      [drafted, other],
      [drafted, null],
      [ordinary, job],
    ] as const) {
      await asRole(db.client, "steelman_app", async () => {
        await expect(write(db.client, b.board, () => db.client.query("update version_revision set origin_job = $2 where version_id = $1", [version, origin]))).rejects.toThrow(/permission denied/);
      });
      // The owner of the tables has every right, and the trigger still refuses.
      await expect(write(db.client, b.board, () => db.client.query("update version_revision set origin_job = $2 where version_id = $1", [version, origin]))).rejects.toThrow(/origin/);
    }
    // An edit of the wording itself leaves the origin as it was.
    await asRole(db.client, "steelman_app", () => write(db.client, b.board, () => db.client.query("update version_revision set wording = null, context = null where version_id = $1", [drafted])));
    expect((await db.client.query("select origin_job from version_revision where version_id = $1", [drafted])).rows).toEqual([{ origin_job: job }]);
  });

  test("M4f-1, K-03: a revision's origin can't name a job on another board", async () => {
    const b = await seedBoard(db.client, ids);
    const other = await seedBoard(db.client, ids);
    const elsewhere = await addDraftJob(other);
    await asRole(db.client, "steelman_app", async () => {
      await expect(addDraftedWording(b, elsewhere)).rejects.toThrow(/foreign key/);
    });
    await asRole(db.client, "steelman_app", async () => {
      await expect(addDraftedWording(b, "nosuchjob00000000000")).rejects.toThrow(/foreign key/);
    });
  });

  test("M4f-1, K-03: a job's revision can be set once from empty and not changed or cleared after", async () => {
    const b = await seedBoard(db.client, ids);
    const job = await addDraftJob(b);
    const posted = await addDraftedWording(b, job);

    await asRole(db.client, "steelman_app", async () => {
      await db.client.query("update ai_job set version_id = $2, rev = 1 where id = $1", [job, posted]);
    });
    for (const [version, rev] of [
      [b.version, 1],
      [null, null],
    ] as const) {
      await asRole(db.client, "steelman_app", async () => {
        await expect(db.client.query("update ai_job set version_id = $2, rev = $3 where id = $1", [job, version, rev])).rejects.toThrow(/revision is set once/);
      });
    }
    expect((await db.client.query("select version_id, rev from ai_job where id = $1", [job])).rows).toEqual([{ version_id: posted, rev: 1 }]);
  });

  test("M4f-1, K-02: a check's revision, set when it started, can't be changed by the app's role", async () => {
    const b = await seedBoard(db.client, ids);
    const job = ids.itemId();
    await db.client.query(
      `insert into ai_job (id, kind, board_id, version_id, rev, asked_by, price, price_version, cost_cap_usd, state, created_at)
       values ($1, 'check', $2, $3, 1, $4, 1, 'v1', 0.05, 'queued', $5)`,
      [job, b.board, b.version, b.ben, NOON],
    );
    await asRole(db.client, "steelman_app", async () => {
      await expect(db.client.query("update ai_job set version_id = $2 where id = $1", [job, b.otherVersion])).rejects.toThrow(/revision is set once/);
    });
  });

  test("M4f-1, K-03: a job's argument or option on another board is refused, and the app's role can't change either", async () => {
    const b = await seedBoard(db.client, ids);
    const other = await seedBoard(db.client, ids);
    await asRole(db.client, "steelman_app", async () => {
      await expect(addDraftJob(b, { argument: other.argument })).rejects.toThrow(/foreign key/);
    });
    await asRole(db.client, "steelman_app", async () => {
      await expect(addDraftJob(b, { argument: null, option: other.yes })).rejects.toThrow(/foreign key/);
    });
    const job = await asRole(db.client, "steelman_app", () => addDraftJob(b));
    for (const statement of ["update ai_job set argument_id = $2 where id = $1", "update ai_job set option_id = $2 where id = $1"]) {
      await asRole(db.client, "steelman_app", async () => {
        await expect(db.client.query(statement, [job, b.otherArgument]), statement).rejects.toThrow(/permission denied/);
      });
    }
  });

  test("M4f-1, K-03, M-07: the note can be cleared and not rewritten, nor written again once cleared", async () => {
    const b = await seedBoard(db.client, ids);
    const job = await addDraftJob(b, { focus: "Make it shorter." });

    await asRole(db.client, "steelman_app", async () => {
      await expect(db.client.query("update ai_job set focus = 'Make it longer.' where id = $1", [job])).rejects.toThrow(/note can only be cleared/);
    });
    await asRole(db.client, "steelman_app", async () => {
      await db.client.query("update ai_job set focus = null where id = $1", [job]);
    });
    await asRole(db.client, "steelman_app", async () => {
      await expect(db.client.query("update ai_job set focus = 'Make it shorter.' where id = $1", [job])).rejects.toThrow(/note can only be cleared/);
    });
    expect((await db.client.query("select focus from ai_job where id = $1", [job])).rows).toEqual([{ focus: null }]);
  });

  test("M4f-1, K-03: the app's role records what a draft read as numbers", async () => {
    const b = await seedBoard(db.client, ids);
    const job = await addDraftJob(b);
    await asRole(db.client, "steelman_app", async () => {
      await db.client.query("update ai_job set draft_counts = $2 where id = $1", [job, JSON.stringify({ wordings: 3, sources: 2, sourcesRead: 1 })]);
    });
    expect((await db.client.query("select draft_counts from ai_job where id = $1", [job])).rows).toEqual([{ draft_counts: { wordings: 3, sources: 2, sourcesRead: 1 } }]);
  });
});
