import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createFakeClock, createSeededIds } from "@steelman/shared/testing";
import { grantCredits } from "../../src/credits.ts";
import { createDatabase } from "../../src/db/database.ts";
import type { Db } from "../../src/db/database.ts";
import { startJob } from "../../src/runner/jobs.ts";
import type { JobServices, StartResult } from "../../src/runner/jobs.ts";
import { NOON, seedBoard } from "../support/board.ts";
import type { SeededBoard } from "../support/board.ts";
import { useTestDatabase } from "../support/database.ts";

// Starting a wording draft under races (K-03, K-04, M4f-1; the lock order in
// runner/jobs.ts). Two starts by one person take turns on the person's credit
// account (step 5 of the lock order), and a draft's own refusals are counted
// while it is held, so the second finds the first one's job. As
// check-start-races.test.ts does, the test holds that lock from its own
// connection while the calls start, and lets it go.

const db = useTestDatabase({ migrated: true });
const ids = createSeededIds(7131);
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

const start = (b: SeededBoard, argument = b.argument): Promise<StartResult> => startJob(services, { kind: "wording_draft", board: b.board, person: b.ben, argument, focus: "" }, () => {});
const draftsOf = async (b: SeededBoard) => (await db.client.query("select id from ai_job where asked_by = $1 and kind = 'wording_draft'", [b.ben])).rows;
const spendsOf = async (b: SeededBoard): Promise<number> => (await db.client.query("select count(*)::int as n from credit_ledger where reason = 'spend' and account_id = $1", [b.ben])).rows[0].n;

describe("starting a wording draft under races", () => {
  test("M4f-1, K-03, K-04: two starts by one person for one row at once end with one job and one spend, and the other is refused", async () => {
    const b = await seedBoard(db.client, ids);
    await db.client.query("update board set ai_on = true where id = $1", [b.board]);
    await appDb.transaction().execute((trx) => grantCredits(trx, { account: b.ben, amount: 17, causedBy: null, at: clock.now() }));

    await db.client.query("begin");
    let answers: Promise<StartResult>[];
    try {
      await db.client.query("select 1 from credit_account where account_id = $1 for update", [b.ben]);
      answers = [start(b), start(b)];
      await untilWaiting(2);
    } finally {
      await db.client.query("rollback");
    }
    const ended = await Promise.all(answers);

    expect(ended.map((answer) => answer.status).sort()).toEqual(["refused", "started"]);
    expect(ended.find((answer) => answer.status === "refused")).toEqual({ status: "refused", reason: "already_drafting" });
    expect(await draftsOf(b)).toHaveLength(1);
    expect(await spendsOf(b)).toBe(1);
    expect((await db.client.query("select balance from credit_account where account_id = $1", [b.ben])).rows[0].balance).toBe(11);
  });
});

// The side's draft (M4g-1) takes the same turns: the second start finds the
// first one's job for the same side while it holds the credit account.
const startSide = (b: SeededBoard): Promise<StartResult> => startJob(services, { kind: "argument_draft", board: b.board, person: b.ben, option: b.yes, focus: "" }, () => {});
const sideDraftsOf = async (b: SeededBoard) => (await db.client.query("select id from ai_job where asked_by = $1 and kind = 'argument_draft'", [b.ben])).rows;

describe("starting a side's argument draft under races", () => {
  test("M4g-1, K-03, K-04: two starts by one person for one side at once end with one job and one spend, and the other is refused", async () => {
    const b = await seedBoard(db.client, ids);
    await db.client.query("update board set ai_on = true where id = $1", [b.board]);
    await appDb.transaction().execute((trx) => grantCredits(trx, { account: b.ben, amount: 25, causedBy: null, at: clock.now() }));

    await db.client.query("begin");
    let answers: Promise<StartResult>[];
    try {
      await db.client.query("select 1 from credit_account where account_id = $1 for update", [b.ben]);
      answers = [startSide(b), startSide(b)];
      await untilWaiting(2);
    } finally {
      await db.client.query("rollback");
    }
    const ended = await Promise.all(answers);

    expect(ended.map((answer) => answer.status).sort()).toEqual(["refused", "started"]);
    expect(ended.find((answer) => answer.status === "refused")).toEqual({ status: "refused", reason: "already_drafting" });
    expect(await sideDraftsOf(b)).toHaveLength(1);
    expect(await spendsOf(b)).toBe(1);
    expect((await db.client.query("select balance from credit_account where account_id = $1", [b.ben])).rows[0].balance).toBe(19);
  });
});
