import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { SOURCE_TEXT_KEPT_DAYS } from "@steelman/shared";
import { createSeededIds } from "@steelman/shared/testing";
import { createDatabase } from "../../src/db/database.ts";
import type { Db } from "../../src/db/database.ts";
import { dailyRun } from "../../src/jobs/daily.ts";
import { NOON, seedBoard, write } from "../support/board.ts";
import type { SeededBoard } from "../support/board.ts";
import { useApi } from "../support/api.ts";
import { useTestDatabase } from "../support/database.ts";

// What erases the evidence check's tables (K-02, M-07, M4e-2;
// plans/ai-buildout.md §4, "How AI output joins the board", rule 3, and §8).
// Deleting a wording deletes its results in the same transaction, and keeps
// the steelman's snapshots, because sources belong to the board. Deleting a
// steelman, as account deletion does to one nobody else can open, deletes its
// results and snapshots. The daily job clears a snapshot's text once it is 30
// days old and keeps its hash. The daily job runs here on connections that are
// the app's own database role, so a grant the role lacks shows up.

const db = useTestDatabase({ migrated: true });
const api = useApi(db, { seed: 2531 });
const ids = createSeededIds(2532);
const DAY = 86_400_000;
const HASH = "c".repeat(64);
let appDb: Db;

beforeAll(() => {
  const url = new URL(db.url);
  url.searchParams.set("options", "-c role=steelman_app");
  appDb = createDatabase(url.href);
});
afterAll(async () => {
  await appDb.destroy();
});

/** A finished check of the wording's first revision, with one source read from a snapshot taken at `fetchedAt`. */
async function addCheck(b: SeededBoard, version: string, fetchedAt: Date | string = NOON): Promise<{ job: string; snapshot: string }> {
  const job = ids.itemId();
  await db.client.query(
    `insert into ai_job (id, kind, board_id, version_id, rev, asked_by, price, price_version, cost_cap_usd, state, created_at)
     values ($1, 'check', $2, $3, 1, $4, 1, 'v1', 0.05, 'done', $5)`,
    [job, b.board, version, b.ben, NOON],
  );
  const snapshot = (
    await db.client.query(
      `insert into source_snapshot (board_id, source_id, asked_url, final_url, fetched_at, status, content_type, size_bytes, read, text_hash, text)
       values ($1, $2, 'https://example.test/survey', 'https://example.test/survey', $3, 200, 'text/html', 4200, true, $4, 'Most weekday visitors work.')
       returning id`,
      [b.board, b.source, fetchedAt, HASH],
    )
  ).rows[0].id as string;
  await write(db.client, b.board, async (seq) => {
    await db.client.query(
      `insert into ai_result (job_id, board_id, version_id, rev, verdict, sources_given, sources_unread, model, prompt_fingerprint, created_at, changed_seq)
       values ($1, $2, $3, 1, 'supports', 1, 0, 'fake', 'f1', $4, $5)`,
      [job, b.board, version, NOON, seq],
    );
    await db.client.query(
      `insert into ai_result_source (job_id, board_id, position, source_id, snapshot_id, outcome, quote, basis, limits)
       values ($1, $2, 1, $3, $4, 'supports', 'Most weekday visitors work.', 'It says so.', 'One city only.')`,
      [job, b.board, b.source, snapshot],
    );
  });
  return { job, snapshot };
}

const count = async (table: string, where: string, value: string): Promise<number> =>
  (await db.client.query(`select count(*)::int as n from ${table} where ${where} = $1`, [value])).rows[0].n;
const usernameOf = async (account: string): Promise<string> => (await db.client.query("select username from account where id = $1", [account])).rows[0].username;

describe("erasing the check's results", () => {
  test("M4e-2, K-02, M-07: deleting a wording leaves no result for it, keeps the other wording's, and keeps the steelman's snapshots", async () => {
    const b = await seedBoard(db.client, ids);
    const deleted = await addCheck(b, b.version);
    const kept = await addCheck(b, b.otherVersion);

    expect((await api.delete(`/api/boards/${b.board}/versions/${b.version}`, { as: b.ana })).body).toMatchObject({ status: "done" });

    expect(await count("ai_result", "job_id", deleted.job)).toBe(0);
    expect(await count("ai_result_source", "job_id", deleted.job)).toBe(0);
    expect(await count("ai_result", "job_id", kept.job)).toBe(1);
    expect(await count("source_snapshot", "board_id", b.board)).toBe(2);
    // The job and its ledger outlive the wording, as they already do.
    expect(await count("ai_job", "id", deleted.job)).toBe(1);
  });

  test("M4e-2, K-02, M-07: deleting the account that alone could open a steelman leaves no result or snapshot of it", async () => {
    const b = await seedBoard(db.client, ids);
    const other = await seedBoard(db.client, ids);
    await addCheck(b, b.version);
    await addCheck(b, b.otherVersion);
    const elsewhere = await addCheck(other, other.version);
    // Ben could take the board; without him, nobody else can open it.
    await db.client.query("delete from board_member where board_id = $1 and account_id = $2", [b.board, b.ben]);

    expect((await api.post("/api/account/delete", { as: b.ana, body: { username: await usernameOf(b.ana) } })).body).toEqual({ status: "done" });

    expect(await count("ai_result", "board_id", b.board)).toBe(0);
    expect(await count("ai_result_source", "board_id", b.board)).toBe(0);
    expect(await count("source_snapshot", "board_id", b.board)).toBe(0);
    expect(await count("ai_result", "job_id", elsewhere.job)).toBe(1);
    expect(await count("source_snapshot", "id", elsewhere.snapshot)).toBe(1);
  });
});

describe("the daily job and a snapshot's text", () => {
  test("M4e-2, K-02, M-07: the daily job clears text 30 days and one second old, leaves text 29 days old, keeps every hash, and clears nothing on a second run", async () => {
    const now = api.clock.now().getTime();
    const b = await seedBoard(db.client, ids);
    const old = await addCheck(b, b.version, new Date(now - SOURCE_TEXT_KEPT_DAYS * DAY - 1000));
    const recent = await addCheck(b, b.otherVersion, new Date(now - 29 * DAY));
    const snapshot = async (id: string) => (await db.client.query("select text, text_hash from source_snapshot where id = $1", [id])).rows[0];

    const first = await dailyRun(appDb, api.clock);

    expect(first.sourceTextsCleared).toBeGreaterThanOrEqual(1);
    expect(await snapshot(old.snapshot)).toEqual({ text: null, text_hash: HASH });
    expect(await snapshot(recent.snapshot)).toEqual({ text: "Most weekday visitors work.", text_hash: HASH });

    const second = await dailyRun(appDb, api.clock);

    expect(second.sourceTextsCleared).toBe(0);
    expect(await snapshot(old.snapshot)).toEqual({ text: null, text_hash: HASH });
    expect(await snapshot(recent.snapshot)).toEqual({ text: "Most weekday visitors work.", text_hash: HASH });
  });
});
