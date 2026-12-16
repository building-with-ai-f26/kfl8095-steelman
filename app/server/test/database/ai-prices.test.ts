import { describe, expect, test } from "vitest";
import { createSeededIds } from "@steelman/shared/testing";
import { migrate, migrationNames } from "../../src/db/migrate.ts";
import { NOON, asRole, seedBoard } from "../support/board.ts";
import { createTestDatabase, useTestDatabase } from "../support/database.ts";

// What migration 0032 holds true for prices that follow costs (K-04, M4j-4),
// tried with plain SQL as the app's own role:
//
//   ai_price          one row for each kind at each weekly run, which the app
//                     may add and read, and never change or delete.
//   ai_job counts     the input tokens, output tokens, and searches a job's
//                     calls used, set once when the job ends and never changed.

const db = useTestDatabase({ migrated: true });
const ids = createSeededIds(3201);

const PRICE_ROW = `insert into ai_price (kind, credits, cost_cap_usd, effective_at, multiple, reason, paused, created_at)
                   values ('wording_draft', 12, 0.9, $1, 2.9, 'raise', false, $2) returning id`;

/** A queued test job for the seeded board, asked for by Ben, written as the app writes one. */
async function addJob(): Promise<string> {
  const b = await seedBoard(db.client, ids);
  const id = ids.itemId();
  await db.client.query(
    `insert into ai_job (id, kind, board_id, asked_by, price, price_version, cost_cap_usd, state, created_at)
     values ($1, 'test', $2, $3, 1, 'v1', 0.01, 'queued', $4)`,
    [id, b.board, b.ben, NOON],
  );
  return id;
}

describe("the price table", () => {
  test("M4j-4, K-04: the app's role adds a price row and reads it back", async () => {
    const added = await asRole(db.client, "steelman_app", () => db.client.query(PRICE_ROW, [NOON, NOON]));
    const id = added.rows[0].id;

    const read = await asRole(db.client, "steelman_app", () => db.client.query("select kind, credits, cost_cap_usd, multiple, reason, paused from ai_price where id = $1", [id]));
    expect(read.rows).toEqual([{ kind: "wording_draft", credits: 12, cost_cap_usd: "0.9", multiple: "2.9", reason: "raise", paused: false }]);
  });

  test("M4j-4, K-04: the app's role can't change or delete a price row", async () => {
    const id = (await db.client.query(PRICE_ROW, [NOON, NOON])).rows[0].id;

    await asRole(db.client, "steelman_app", async () => {
      await expect(db.client.query("update ai_price set credits = 20 where id = $1", [id])).rejects.toThrow(/permission denied/);
      await expect(db.client.query("delete from ai_price where id = $1", [id])).rejects.toThrow(/permission denied/);
    });
    expect((await db.client.query("select credits from ai_price where id = $1", [id])).rows).toEqual([{ credits: 12 }]);
  });

  test("M4j-4, K-04: a price row with no multiple is allowed, because too few jobs give none", async () => {
    await asRole(db.client, "steelman_app", () =>
      db.client.query("insert into ai_price (kind, credits, cost_cap_usd, effective_at, multiple, reason, paused, created_at) values ('check', 1, 0.095, $1, null, 'hold', false, $1)", [NOON]),
    );
  });

  test("M4j-4, K-04: the account deletion's role can't read or write prices", async () => {
    await asRole(db.client, "steelman_account_deletion", async () => {
      await expect(db.client.query("select * from ai_price")).rejects.toThrow(/permission denied/);
    });
  });
});

describe("a job's counts", () => {
  test("M4j-4, K-04: the app's role sets a job's counts once, and can't change them after", async () => {
    const job = await addJob();

    await asRole(db.client, "steelman_app", () => db.client.query("update ai_job set input_tokens = 1200, output_tokens = 300, searches = 1 where id = $1", [job]));
    expect((await db.client.query("select input_tokens, output_tokens, searches from ai_job where id = $1", [job])).rows).toEqual([{ input_tokens: 1200, output_tokens: 300, searches: 1 }]);

    await asRole(db.client, "steelman_app", async () => {
      await expect(db.client.query("update ai_job set input_tokens = 5 where id = $1", [job])).rejects.toThrow(/counts/);
      await expect(db.client.query("update ai_job set searches = null where id = $1", [job])).rejects.toThrow(/counts/);
    });
    // The owner of the tables has every right, and the trigger still refuses.
    await expect(db.client.query("update ai_job set output_tokens = 1 where id = $1", [job])).rejects.toThrow(/counts/);
  });

  test("M4j-4, K-04: a job's other columns still change while its counts are empty or set", async () => {
    const job = await addJob();
    await asRole(db.client, "steelman_app", async () => {
      await db.client.query("update ai_job set step = 'first' where id = $1", [job]);
      await db.client.query("update ai_job set input_tokens = 10, output_tokens = 2, searches = 0 where id = $1", [job]);
      await db.client.query("update ai_job set step = 'second' where id = $1", [job]);
    });
    expect((await db.client.query("select step, input_tokens from ai_job where id = $1", [job])).rows).toEqual([{ step: "second", input_tokens: 10 }]);
  });

  test("M4j-4, K-04: the upgrade from 0031 with a seed leaves every job as it was, with its counts empty", async () => {
    const upgrade = await createTestDatabase("ai_prices_upgrade");
    try {
      await migrate(upgrade.url, { to: "0031_case_votes" });
      const seedIds = createSeededIds(3202);
      const b = await seedBoard(upgrade.client, seedIds);
      await upgrade.client.query(
        `insert into ai_job (id, kind, board_id, version_id, rev, asked_by, price, price_version, cost_cap_usd, state, created_at)
         values ($1, 'check', $2, $3, 1, $4, 1, 'v1', 0.095, 'queued', $5), ($6, 'test', $2, null, null, $4, 1, 'v1', 0.01, 'queued', $5)`,
        [seedIds.itemId(), b.board, b.version, b.ben, NOON, seedIds.itemId()],
      );
      const jobsBefore = (await upgrade.client.query("select * from ai_job order by id")).rows;
      expect(jobsBefore).toHaveLength(2);

      const later = migrationNames().filter((name) => name > "0031_case_votes");
      const { applied } = await migrate(upgrade.url, { to: later[0]! });

      expect(applied).toEqual(["0032_ai_prices"]);
      const jobsAfter = (await upgrade.client.query("select * from ai_job order by id")).rows;
      expect(jobsAfter).toEqual(jobsBefore.map((job) => ({ ...job, input_tokens: null, output_tokens: null, searches: null })));
      expect((await upgrade.client.query("select count(*)::int as n from ai_price")).rows).toEqual([{ n: 0 }]);
    } finally {
      await upgrade.drop();
    }
  });
});
