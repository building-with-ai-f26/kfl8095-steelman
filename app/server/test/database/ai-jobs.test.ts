import { describe, expect, test } from "vitest";
import { createSeededIds } from "@steelman/shared/testing";
import { migrate, migrationNames } from "../../src/db/migrate.ts";
import { NOON, addAccount, asRole, seedBoard, write } from "../support/board.ts";
import type { SeededBoard } from "../support/board.ts";
import { createTestDatabase, useTestDatabase } from "../support/database.ts";

// The job table (K-04, K-02, M4c-2; plans/ai-buildout.md §4, "Data"): what the
// database itself holds true, tried with plain SQL as the app's own role. A
// job belongs to a real board, and its revision, when it has one, is a real
// revision on that same board. A job is claimed once: the claim's time is set
// at most once and never changed or cleared, and a claimed job can't go back
// to queued. The app's role can't delete a job or change what it was asked
// for. Boards and wordings are never deleted as rows, only erased, so a
// person's jobs and ledger outlive them.

const db = useTestDatabase({ migrated: true });
const ids = createSeededIds(2431);
const LATER = "2026-11-16T12:05:00Z";

/** A test job on the board, asked for by Ana, written as the app writes one. */
async function addJob(b: SeededBoard, extra: { version?: string | null; rev?: number | null } = {}): Promise<string> {
  const id = ids.itemId();
  await db.client.query(
    `insert into ai_job (id, kind, board_id, version_id, rev, asked_by, price, price_version, cost_cap_usd, state, created_at)
     values ($1, 'test', $2, $3, $4, $5, 1, 'v1', 0.01, 'queued', $6)`,
    [id, b.board, extra.version ?? null, extra.rev ?? null, b.ana, NOON],
  );
  return id;
}

describe("the job table in the database", () => {
  test("M4c-2, K-04: the migration applies as an upgrade, adding an empty table and a column, and changing no ledger row", async () => {
    const upgrade = await createTestDatabase("ai_jobs_upgrade");
    try {
      const before = migrationNames().filter((name) => name < "0024");
      await migrate(upgrade.url, { to: before.at(-1)! });
      const ada = await addAccount(upgrade.client, ids, "job_upgrade");
      await upgrade.client.query("insert into credit_account (account_id, created_at, updated_at) values ($1, $2, $2)", [ada, NOON]);
      await upgrade.client.query("insert into credit_ledger (account_id, amount, reason, at) values ($1, 5, 'grant', $2)", [ada, NOON]);
      const ledgerBefore = (await upgrade.client.query("select * from credit_ledger order by id")).rows;

      const { applied } = await migrate(upgrade.url, { to: "0024_ai_jobs" });

      expect(applied).toEqual(["0024_ai_jobs"]);
      expect((await upgrade.client.query("select * from credit_ledger order by id")).rows).toEqual(ledgerBefore.map((row) => ({ ...row, job_id: null })));
      expect((await upgrade.client.query("select count(*)::int as n from ai_job")).rows[0].n).toBe(0);
    } finally {
      await upgrade.drop();
    }
  });

  test("M4c-2, K-04, M-01: no column of the job table takes its value from the database's clock", async () => {
    const defaults = await db.client.query(
      "select column_name from information_schema.columns where table_name = 'ai_job' and column_default ~* '(now\\(|current_timestamp|clock_timestamp|current_date|localtimestamp)'",
    );
    expect(defaults.rows).toEqual([]);
  });

  test("M4c-2, K-04: the app's role adds a job on a real board, and can't add one on a board that isn't there", async () => {
    const b = await seedBoard(db.client, ids);

    await asRole(db.client, "steelman_app", async () => {
      expect(await addJob(b)).toHaveLength(20);
    });
    await asRole(db.client, "steelman_app", async () => {
      await expect(addJob({ ...b, board: "nosuchboard1" })).rejects.toThrow(/foreign key/);
    });
  });

  test("M4c-2, K-04: a job's revision is a real revision on the job's own board, given whole or not at all", async () => {
    const b = await seedBoard(db.client, ids);
    const other = await seedBoard(db.client, ids);

    await asRole(db.client, "steelman_app", async () => {
      expect(await addJob(b, { version: b.version, rev: 1 })).toBeTruthy();
    });
    await asRole(db.client, "steelman_app", async () => {
      // A real wording, but on another board.
      await expect(addJob(b, { version: other.version, rev: 1 })).rejects.toThrow(/foreign key/);
    });
    await asRole(db.client, "steelman_app", async () => {
      await expect(addJob(b, { version: b.version, rev: 2 })).rejects.toThrow(/foreign key/);
    });
    await asRole(db.client, "steelman_app", async () => {
      await expect(addJob(b, { version: b.version, rev: null })).rejects.toThrow(/check constraint/);
    });
  });

  test("M4c-2, K-04: a job is claimed once: its claim time is never set again or cleared, and a claimed job can't go back to queued", async () => {
    const b = await seedBoard(db.client, ids);
    const job = await addJob(b);

    await asRole(db.client, "steelman_app", async () => {
      await db.client.query("update ai_job set state = 'running', claimed_at = $2 where id = $1", [job, NOON]);
    });
    await asRole(db.client, "steelman_app", async () => {
      await expect(db.client.query("update ai_job set claimed_at = $2 where id = $1", [job, LATER])).rejects.toThrow(/claimed once/);
    });
    await asRole(db.client, "steelman_app", async () => {
      await expect(db.client.query("update ai_job set claimed_at = null, state = 'queued' where id = $1", [job])).rejects.toThrow(/claimed once/);
    });
    await asRole(db.client, "steelman_app", async () => {
      await expect(db.client.query("update ai_job set state = 'queued' where id = $1", [job])).rejects.toThrow(/check constraint/);
    });
    await asRole(db.client, "steelman_app", async () => {
      // A job can't run without being claimed.
      const unclaimed = await addJob(b);
      await expect(db.client.query("update ai_job set state = 'running' where id = $1", [unclaimed])).rejects.toThrow(/check constraint/);
    });

    const row = (await db.client.query("select state, claimed_at from ai_job where id = $1", [job])).rows[0];
    expect(row).toEqual({ state: "running", claimed_at: new Date(NOON) });
  });

  test("M4c-2, K-04: the app's role can't delete a job or change what was asked for, and its spend is named once", async () => {
    const b = await seedBoard(db.client, ids);
    const job = await addJob(b);
    await db.client.query("insert into credit_account (account_id, created_at, updated_at) values ($1, $2, $2)", [b.ana, NOON]);
    await db.client.query("insert into credit_ledger (account_id, amount, reason, at) values ($1, 5, 'grant', $2)", [b.ana, NOON]);
    const spend = (await db.client.query("insert into credit_ledger (account_id, amount, reason, caused_by, job_id, at) values ($1, -1, 'spend', $1, $2, $3) returning id", [b.ana, job, NOON]))
      .rows[0].id;
    const second = (await db.client.query("insert into credit_ledger (account_id, amount, reason, caused_by, job_id, at) values ($1, -1, 'spend', $1, $2, $3) returning id", [b.ana, job, NOON]))
      .rows[0].id;

    await asRole(db.client, "steelman_app", async () => {
      await db.client.query("update ai_job set spend_entry = $2 where id = $1", [job, spend]);
    });
    await asRole(db.client, "steelman_app", async () => {
      await expect(db.client.query("update ai_job set spend_entry = $2 where id = $1", [job, second])).rejects.toThrow(/spend is named once/);
    });
    for (const statement of [
      "delete from ai_job where id = $1",
      "update ai_job set price = 0 where id = $1",
      "update ai_job set asked_by = board_id where id = $1",
      "update ai_job set board_id = board_id where id = $1",
      "update ai_job set kind = 'other' where id = $1",
      "update ai_job set cost_cap_usd = 100 where id = $1",
      "update ai_job set created_at = claimed_at where id = $1",
    ]) {
      await asRole(db.client, "steelman_app", async () => {
        await expect(db.client.query(statement, [job]), statement).rejects.toThrow(/permission denied/);
      });
    }
    // A ledger row names a real job.
    await expect(db.client.query("insert into credit_ledger (account_id, amount, reason, job_id, at) values ($1, -1, 'spend', 'nosuchjob00000000000', $2)", [b.ana, NOON])).rejects.toThrow(/foreign key/);
    expect((await db.client.query("select count(*)::int as n from ai_job where id = $1", [job])).rows[0].n).toBe(1);
  });

  test("M4c-2, K-04: a job and its ledger rows outlive the erasing of its board and its wording, and the board's row can't be deleted under them", async () => {
    const b = await seedBoard(db.client, ids);
    const job = await addJob(b, { version: b.version, rev: 1 });

    // What deleting a board and a wording do (account.ts deleteBoard, invariant 6): erase the text, keep the rows.
    await write(db.client, b.board, async () => {
      await db.client.query("update version_revision set wording = null, context = null where board_id = $1", [b.board]);
      await db.client.query("update board set question = '', deleted_at = $2 where id = $1", [b.board, LATER]);
    });

    expect((await db.client.query("select board_id, version_id, rev from ai_job where id = $1", [job])).rows[0]).toEqual({ board_id: b.board, version_id: b.version, rev: 1 });
    await expect(db.client.query("delete from board where id = $1", [b.board])).rejects.toThrow(/foreign key/);
  });

  test("M4c-2, K-04, M-07: account deletion reads jobs and ends them, and can do nothing else to them", async () => {
    const b = await seedBoard(db.client, ids);
    const job = await addJob(b);

    await asRole(db.client, "steelman_account_deletion", async () => {
      expect((await db.client.query("select id from ai_job where asked_by = $1 and id = $2 for update", [b.ana, job])).rows).toEqual([{ id: job }]);
      await db.client.query("update ai_job set state = 'stopped', ended_reason = 'account_deleted', ended_at = $2 where id = $1", [job, LATER]);
    });
    for (const statement of ["delete from ai_job where id = $1", "update ai_job set claimed_at = ended_at where id = $1", "update ai_job set price = 2 where id = $1"]) {
      await asRole(db.client, "steelman_account_deletion", async () => {
        await expect(db.client.query(statement, [job]), statement).rejects.toThrow(/permission denied/);
      });
    }
    expect((await db.client.query("select state, ended_reason from ai_job where id = $1", [job])).rows[0]).toEqual({ state: "stopped", ended_reason: "account_deleted" });
  });
});
