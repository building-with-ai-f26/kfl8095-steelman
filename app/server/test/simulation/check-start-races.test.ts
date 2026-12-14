import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { grantCredits } from "../../src/credits.ts";
import { createFakeClock, createSeededIds } from "@steelman/shared/testing";
import { createDatabase } from "../../src/db/database.ts";
import type { Db } from "../../src/db/database.ts";
import { startJob } from "../../src/runner/jobs.ts";
import type { JobServices, StartResult } from "../../src/runner/jobs.ts";
import { editWording } from "../../src/writing.ts";
import { NOON } from "../support/board.ts";
import { useTestDatabase } from "../support/database.ts";
import { checkBoard } from "../runner/check-world.ts";
import type { CheckBoard } from "../runner/check-world.ts";

// Starting a check under races (K-02, K-04, M4e-6; the lock order in
// runner/jobs.ts). A check's start locks the wording's row after the board's
// and before any job's, so two people asking for one wording at once take
// turns there, and the second finds the first one's job and is refused. An
// edit takes the board's change number, which waits for a start that holds
// the board, or makes the start wait: either the check is of the old
// revision, which stays on the steelman, or the start is refused as one of
// a revision that changed. As ai-job-races.test.ts does, each test holds a
// lock from the test's own connection while the calls start, and lets it go.

const db = useTestDatabase({ migrated: true });
const ids = createSeededIds(6621);
const clock = createFakeClock(new Date(NOON));
let appDb: Db;
let watch: Db;
let services: JobServices;

beforeAll(() => {
  const url = new URL(db.url);
  url.searchParams.set("options", "-c role=steelman_app");
  appDb = createDatabase(url.href);
  watch = createDatabase(db.url);
  services = { db: appDb, clock, ids };
});
afterAll(async () => {
  await appDb.destroy();
  await watch.destroy();
});

const waiting = async () =>
  Number((await sql<{ n: string }>`select count(*) as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`.execute(watch)).rows[0]!.n);
async function untilWaiting(n: number): Promise<void> {
  for (let tries = 0; (await waiting()) < n; tries++) {
    if (tries > 2000) throw new Error(`Expected ${n} calls to wait on a lock, and they didn't`);
    await new Promise((resolve) => setImmediate(resolve));
  }
}

const start = (b: CheckBoard, person: string, rev = 1): Promise<StartResult> => startJob(services, { kind: "check", board: b.board, person, revision: { version: b.version, rev } }, () => {});
const checksOf = async (b: CheckBoard) => (await db.client.query("select id, rev, asked_by from ai_job where version_id = $1 order by id", [b.version])).rows as { id: string; rev: number; asked_by: string }[];
const spendsFor = async (b: CheckBoard): Promise<number> =>
  (await db.client.query("select count(*)::int as n from credit_ledger where reason = 'spend' and job_id in (select id from ai_job where version_id = $1)", [b.version])).rows[0].n;
const onTheSteelman = async (b: CheckBoard, rev: number): Promise<boolean> =>
  (await db.client.query("select 1 from version_revision r join version v on v.id = r.version_id where r.version_id = $1 and r.rev = $2 and v.deleted_at is null", [b.version, rev])).rowCount === 1;
const EDIT = { baseRev: 1, wording: "Sunday is the only free day for most working parents.", context: "" };

describe("starting a check under races", () => {
  test("M4e-6, K-02, K-04: two people asking for one wording at once end with one job and one spend, and the other is refused", async () => {
    const b = await checkBoard(db.client, appDb, ids, clock, ["https://news.example/story-1"]);
    await appDb.transaction().execute((trx) => grantCredits(trx, { account: b.ana, amount: 5, causedBy: null, at: clock.now() }));

    await db.client.query("begin");
    let answers: Promise<StartResult>[];
    try {
      await db.client.query("select 1 from version where id = $1 for update", [b.version]);
      answers = [start(b, b.ben), start(b, b.ana)];
      await untilWaiting(2);
    } finally {
      await db.client.query("rollback");
    }
    const ended = await Promise.all(answers);

    expect(ended.map((answer) => answer.status).sort()).toEqual(["refused", "started"]);
    expect(ended.find((answer) => answer.status === "refused")).toEqual({ status: "refused", reason: "already_checking" });
    expect(await checksOf(b)).toHaveLength(1);
    expect(await spendsFor(b)).toBe(1);
    const balances = (await db.client.query("select sum(balance)::int as n from credit_account where account_id in ($1, $2)", [b.ana, b.ben])).rows[0].n;
    expect(balances).toBe(9);
  });

  test("M4e-6, K-02: an edit that holds the board first makes the check's start wait, and the start is refused as revision_changed", async () => {
    const b = await checkBoard(db.client, appDb, ids, clock, ["https://news.example/story-1"]);

    await db.client.query("begin");
    let answer: Promise<StartResult>;
    try {
      const seq = (await db.client.query("select take_change_number($1) as seq", [b.board])).rows[0].seq;
      await db.client.query(
        "insert into version_revision (version_id, board_id, rev, wording, context, why, created_by, created_at) values ($1, $2, 2, $3, '', 'edited', $4, $5)",
        [b.version, b.board, EDIT.wording, b.ana, NOON],
      );
      await db.client.query("insert into revision_source (version_id, rev, source_id, board_id) select version_id, 2, source_id, board_id from revision_source where version_id = $1 and rev = 1", [b.version]);
      await db.client.query("update version set current_rev = 2, changed_seq = $2 where id = $1", [b.version, seq]);
      answer = start(b, b.ben);
      await untilWaiting(1);
      await db.client.query("commit");
    } catch (error) {
      await db.client.query("rollback");
      throw error;
    }

    expect(await answer).toEqual({ status: "refused", reason: "revision_changed" });
    expect(await checksOf(b)).toEqual([]);
    expect(await spendsFor(b)).toBe(0);
  });

  test("M4e-6, K-02, K-04: a start that holds the board first makes the edit wait, and the check is of the old revision, which stays on the steelman", async () => {
    const b = await checkBoard(db.client, appDb, ids, clock, ["https://news.example/story-1"]);

    await db.client.query("begin");
    let answer: Promise<StartResult>;
    let edit: ReturnType<typeof editWording>;
    try {
      // The start takes the board and waits here for the wording; the edit then waits for the board.
      await db.client.query("select 1 from version where id = $1 for update", [b.version]);
      answer = start(b, b.ben);
      await untilWaiting(1);
      edit = editWording(services, b.board, b.ana, b.version, EDIT);
      await untilWaiting(2);
    } finally {
      await db.client.query("rollback");
    }

    expect(await answer).toMatchObject({ status: "started", job: { revision: { version: b.version, rev: 1 } } });
    expect(await edit).toMatchObject({ status: "done" });
    expect((await db.client.query("select current_rev from version where id = $1", [b.version])).rows[0].current_rev).toBe(2);
    const checks = await checksOf(b);
    expect(checks).toHaveLength(1);
    for (const check of checks) expect(await onTheSteelman(b, check.rev)).toBe(true);
  });
});
