import { describe, expect, test } from "vitest";
import { createSeededIds } from "@steelman/shared/testing";
import { migrate, migrationNames } from "../../src/db/migrate.ts";
import { NOON, asRole, seedBoard, write } from "../support/board.ts";
import type { SeededBoard } from "../support/board.ts";
import { createTestDatabase, useTestDatabase } from "../support/database.ts";

// The evidence check's tables (K-02, M-07, M4e-2; plans/ai-buildout.md §4,
// "Data" and "How AI output joins the board", and §8): what the database
// itself holds true, tried with plain SQL as the app's own role.
//
//   source_snapshot   what the fetcher saw of one source. Its only change is
//                     clearing its text; its hash stays.
//   ai_result         one finished check, keyed by its job, on that job's own
//                     revision. The app's role may delete one but never change it.
//   ai_result_source  one row for each source the check was given, on the
//                     result's board, naming a snapshot of that same source.

const db = useTestDatabase({ migrated: true });
const ids = createSeededIds(2521);
const HASH = "a".repeat(64);

/** A check job on the wording's revision, asked for by Ben, written as the app writes one. */
async function addJob(b: SeededBoard, rev = 1): Promise<string> {
  const id = ids.itemId();
  await db.client.query(
    `insert into ai_job (id, kind, board_id, version_id, rev, asked_by, price, price_version, cost_cap_usd, state, created_at)
     values ($1, 'check', $2, $3, $4, $5, 1, 'v1', 0.05, 'queued', $6)`,
    [id, b.board, b.version, rev, b.ben, NOON],
  );
  return id;
}

/** What the fetcher saw of the board's source, with its text. */
async function addSnapshot(b: SeededBoard, source = b.source): Promise<string> {
  const row = await db.client.query(
    `insert into source_snapshot (board_id, source_id, asked_url, final_url, fetched_at, status, content_type, size_bytes, read, text_hash, text)
     values ($1, $2, 'https://example.test/survey', 'https://example.test/survey', $3, 200, 'text/html', 4200, true, $4, 'Most weekday visitors work.')
     returning id`,
    [b.board, source, NOON, HASH],
  );
  return row.rows[0].id;
}

/** A result for the job, saved under the board's next change number, as the runner saves one. */
async function addResult(b: SeededBoard, job: string, rev = 1, board = b.board): Promise<void> {
  await write(db.client, board, async (seq) => {
    await db.client.query(
      `insert into ai_result (job_id, board_id, version_id, rev, verdict, sources_given, sources_unread, model, prompt_fingerprint, created_at, changed_seq)
       values ($1, $2, $3, $4, 'supports', 1, 0, 'fake', 'f1', $5, $6)`,
      [job, board, b.version, rev, NOON, seq],
    );
  });
}

/** The result's one source: the board's source, read from the snapshot. */
async function addResultSource(b: SeededBoard, job: string, snapshot: string | null, source = b.source, board = b.board): Promise<void> {
  await write(db.client, board, async () => {
    await db.client.query(
      `insert into ai_result_source (job_id, board_id, position, source_id, snapshot_id, outcome, quote, basis, limits)
       values ($1, $2, 1, $3, $4, 'supports', 'Most weekday visitors work.', 'It says so.', 'One city only.')`,
      [job, board, source, snapshot],
    );
  });
}

/** A second revision of the board's wording, as an edit saves one. */
async function addRevision(b: SeededBoard): Promise<void> {
  await write(db.client, b.board, async () => {
    await db.client.query(
      `insert into version_revision (version_id, board_id, rev, wording, context, why, created_by, created_at)
       values ($1, $2, 2, 'Sunday is the only day off for many.', '', 'edited', $3, $4)`,
      [b.version, b.board, b.ana, NOON],
    );
  });
}

describe("the check's tables in the database", () => {
  test("M4e-2, K-02: the migration applies as an upgrade, adding three empty tables and changing no job", async () => {
    const upgrade = await createTestDatabase("check_results_upgrade");
    try {
      const before = migrationNames().filter((name) => name < "0029");
      await migrate(upgrade.url, { to: before.at(-1)! });
      const jobsBefore = (await upgrade.client.query("select * from ai_job order by id")).rows;

      const { applied } = await migrate(upgrade.url, { to: "0029_check_results" });

      expect(applied).toEqual(["0029_check_results"]);
      expect((await upgrade.client.query("select * from ai_job order by id")).rows).toEqual(jobsBefore);
      for (const table of ["source_snapshot", "ai_result", "ai_result_source"]) {
        expect((await upgrade.client.query(`select count(*)::int as n from ${table}`)).rows[0].n, table).toBe(0);
      }
    } finally {
      await upgrade.drop();
    }
  });

  test("M4e-2, K-02, M-01: no column of the three tables takes its value from the database's clock", async () => {
    const defaults = await db.client.query(
      `select table_name, column_name from information_schema.columns
       where table_name in ('source_snapshot', 'ai_result', 'ai_result_source')
         and column_default ~* '(now\\(|current_timestamp|clock_timestamp|current_date|localtimestamp)'`,
    );
    expect(defaults.rows).toEqual([]);
  });

  test("M4e-2, K-02: the app's role saves a snapshot, a result, and its source, and reads them back", async () => {
    const b = await seedBoard(db.client, ids);
    const job = await addJob(b);

    const snapshot = await asRole(db.client, "steelman_app", () => addSnapshot(b));
    await asRole(db.client, "steelman_app", async () => {
      await addResult(b, job);
      await addResultSource(b, job, snapshot);
    });

    const saved = await asRole(db.client, "steelman_app", async () =>
      (await db.client.query("select r.verdict, s.outcome, s.snapshot_id, n.text_hash from ai_result r join ai_result_source s using (job_id) join source_snapshot n on n.id = s.snapshot_id where r.job_id = $1", [job])).rows,
    );
    expect(saved).toEqual([{ verdict: "supports", outcome: "supports", snapshot_id: snapshot, text_hash: HASH }]);
  });

  test("M4e-2, K-02: a result is saved under the board's change number, as every write to a board is", async () => {
    const b = await seedBoard(db.client, ids);
    const job = await addJob(b);

    await asRole(db.client, "steelman_app", async () => {
      await expect(
        db.client.query(
          `insert into ai_result (job_id, board_id, version_id, rev, verdict, sources_given, sources_unread, model, prompt_fingerprint, created_at, changed_seq)
           values ($1, $2, $3, 1, 'supports', 1, 0, 'fake', 'f1', $4, 1)`,
          [job, b.board, b.version, NOON],
        ),
      ).rejects.toThrow(/change number/);
    });
  });

  test("M4e-2, K-02: an update of a result or of a result's source is refused, and the app's role may delete both", async () => {
    const b = await seedBoard(db.client, ids);
    const job = await addJob(b);
    const snapshot = await addSnapshot(b);
    await addResult(b, job);
    await addResultSource(b, job, snapshot);

    await asRole(db.client, "steelman_app", async () => {
      await expect(db.client.query("update ai_result set verdict = 'doesnt' where job_id = $1", [job])).rejects.toThrow(/permission denied/);
    });
    await asRole(db.client, "steelman_app", async () => {
      await expect(db.client.query("update ai_result_source set quote = 'Something else.' where job_id = $1", [job])).rejects.toThrow(/permission denied/);
    });
    expect((await db.client.query("select verdict from ai_result where job_id = $1", [job])).rows).toEqual([{ verdict: "supports" }]);

    await asRole(db.client, "steelman_app", async () => {
      await db.client.query("delete from ai_result where job_id = $1", [job]);
    });
    expect((await db.client.query("select count(*)::int as n from ai_result_source where job_id = $1", [job])).rows[0].n).toBe(0);
    expect((await db.client.query("select count(*)::int as n from source_snapshot where id = $1", [snapshot])).rows[0].n).toBe(1);
  });

  test("M4e-2, K-02: a result belongs to one job, and a result that names another revision than its job's is refused", async () => {
    const b = await seedBoard(db.client, ids);
    const job = await addJob(b, 1);
    await addRevision(b);

    await asRole(db.client, "steelman_app", async () => {
      // Revision 2 is real, but the job read revision 1.
      await expect(addResult(b, job, 2)).rejects.toThrow(/foreign key/);
    });
    await asRole(db.client, "steelman_app", async () => {
      await expect(addResult(b, "nosuchjob00000000000")).rejects.toThrow(/foreign key/);
    });
    await addResult(b, job, 1);
    await asRole(db.client, "steelman_app", async () => {
      await expect(addResult(b, job, 1)).rejects.toThrow(/duplicate key/);
    });
  });

  test("M4e-2, K-02: a result's source on another board is refused, and so is a snapshot of another source", async () => {
    const b = await seedBoard(db.client, ids);
    const other = await seedBoard(db.client, ids);
    const job = await addJob(b);
    await addResult(b, job);
    const ownSnapshot = await addSnapshot(b);
    const otherSnapshot = await addSnapshot(other);

    await asRole(db.client, "steelman_app", async () => {
      // A real source, but on another board.
      await expect(addResultSource(b, job, null, other.source)).rejects.toThrow(/foreign key/);
    });
    await asRole(db.client, "steelman_app", async () => {
      // The result's own source, but a snapshot taken on another board.
      await expect(addResultSource(b, job, otherSnapshot)).rejects.toThrow(/foreign key/);
    });
    await asRole(db.client, "steelman_app", async () => {
      // Claiming the other board as its own doesn't help: the result isn't there.
      await expect(addResultSource(other, job, otherSnapshot, other.source, other.board)).rejects.toThrow(/foreign key/);
    });

    // A second source on the same board, with the first source's snapshot.
    const second = ids.itemId();
    await write(db.client, b.board, (seq) =>
      db.client.query(
        `insert into source (id, board_id, name, locator, finding, backs_up, limits, added_by, created_at, changed_seq)
         values ($1, $2, 'A second survey', '', '', '', '', $3, $4, $5)`,
        [second, b.board, b.ana, NOON, seq],
      ),
    );
    await asRole(db.client, "steelman_app", async () => {
      await expect(addResultSource(b, job, ownSnapshot, second)).rejects.toThrow(/foreign key/);
    });
    // A source that wasn't read has no snapshot.
    await asRole(db.client, "steelman_app", () => addResultSource(b, job, null, second));
  });

  test("M4e-2, K-02, M-07: a snapshot's text can be cleared and never changed to other text, and its hash can't change", async () => {
    const b = await seedBoard(db.client, ids);
    const snapshot = await addSnapshot(b);

    await asRole(db.client, "steelman_app", async () => {
      await expect(db.client.query("update source_snapshot set text = 'Other text.' where id = $1", [snapshot])).rejects.toThrow(/only change is clearing its text/);
    });
    await asRole(db.client, "steelman_app", async () => {
      await expect(db.client.query("update source_snapshot set text_hash = $2 where id = $1", [snapshot, "b".repeat(64)])).rejects.toThrow(/permission denied/);
    });
    // Even the tables' owner can't change the hash or put text back.
    await expect(db.client.query("update source_snapshot set text_hash = $2, text = null where id = $1", [snapshot, "b".repeat(64)])).rejects.toThrow(/only change is clearing its text/);

    await asRole(db.client, "steelman_app", async () => {
      await db.client.query("update source_snapshot set text = null where id = $1", [snapshot]);
    });
    await expect(db.client.query("update source_snapshot set text = 'Back again.' where id = $1", [snapshot])).rejects.toThrow(/only change is clearing its text/);
    expect((await db.client.query("select text, text_hash from source_snapshot where id = $1", [snapshot])).rows).toEqual([{ text: null, text_hash: HASH }]);
  });

  test("M4e-2, K-02: the app's role can't delete a snapshot, and the deletion role can delete results and snapshots", async () => {
    const b = await seedBoard(db.client, ids);
    const job = await addJob(b);
    const snapshot = await addSnapshot(b);
    await addResult(b, job);
    await addResultSource(b, job, snapshot);

    await asRole(db.client, "steelman_app", async () => {
      await expect(db.client.query("delete from source_snapshot where id = $1", [snapshot])).rejects.toThrow(/permission denied/);
    });
    await asRole(db.client, "steelman_account_deletion", async () => {
      await db.client.query("delete from ai_result where board_id = $1", [b.board]);
      await db.client.query("delete from source_snapshot where board_id = $1", [b.board]);
    });
    expect((await db.client.query("select count(*)::int as n from ai_result where board_id = $1", [b.board])).rows[0].n).toBe(0);
    expect((await db.client.query("select count(*)::int as n from source_snapshot where board_id = $1", [b.board])).rows[0].n).toBe(0);
  });
});
