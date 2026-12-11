import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createFakeClock, createSeededIds } from "@steelman/shared/testing";
import { grantCredits } from "../../src/credits.ts";
import { createDatabase } from "../../src/db/database.ts";
import type { Db } from "../../src/db/database.ts";
import { DAILY_CEILING_LOCK, DAILY_CEILING_USD, claimJob, startJob } from "../../src/runner/jobs.ts";
import type { AlertLine, ClaimResult, JobServices, StartResult } from "../../src/runner/jobs.ts";
import { NOON, seedBoard } from "../support/board.ts";
import type { SeededBoard } from "../support/board.ts";
import { useTestDatabase } from "../support/database.ts";

// Jobs under races (K-04, K-02, M4c-2; plans/ai-buildout.md §4, "Credits,
// step by step"). As credit-races.test.ts does, each test holds a lock from
// the test's own connection, starts two calls that both wait on it, and lets
// it go. Two starts racing for a person's last credit end with one job. Two
// claims of one job end with one claim. Two different people's starts, which
// lock different credit accounts, still can't both pass the daily ceiling,
// because each takes the ceiling's own lock before it counts.

const db = useTestDatabase({ migrated: true });
const ids = createSeededIds(2451);
const clock = createFakeClock(new Date(NOON));
let appDb: Db;
let watch: Db;
let services: JobServices;
const alerts: AlertLine[] = [];
const log = (line: AlertLine) => void alerts.push(line);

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
    if (tries > 2000) throw new Error(`Expected ${n} calls to wait on the lock, and they didn't`);
    await new Promise((resolve) => setImmediate(resolve));
  }
}
/** Holds a lock taken by `hold` on the test's own connection while `race` starts its calls, then lets it go. */
async function heldWhile<T>(hold: string, params: unknown[], calls: number, race: () => Promise<T>[]): Promise<T[]> {
  await db.client.query("begin");
  let started: Promise<T>[];
  try {
    await db.client.query(hold, params);
    started = race();
    await untilWaiting(calls);
  } finally {
    await db.client.query("rollback");
  }
  return Promise.all(started);
}

async function world(credits: number): Promise<SeededBoard> {
  const b = await seedBoard(db.client, ids);
  await db.client.query("update board set ai_on = true where id = $1", [b.board]);
  for (const person of [b.ana, b.ben]) await appDb.transaction().execute((trx) => grantCredits(trx, { account: person, amount: credits, causedBy: null, at: clock.now() }));
  return b;
}
const start = (b: SeededBoard, person: string): Promise<StartResult> => startJob(services, { kind: "test", board: b.board, person }, log);

describe("jobs under races", () => {
  test("M4c-2, K-04: two starts that race for a person's last credit end with one job and a balance of zero", async () => {
    const b = await world(1);

    const answers = await heldWhile("select 1 from credit_account where account_id = $1 for update", [b.ben], 2, () => [start(b, b.ben), start(b, b.ben)]);

    expect(answers.map((answer) => answer.status).sort()).toEqual(["refused", "started"]);
    expect(answers.find((answer) => answer.status === "refused")).toEqual({ status: "refused", reason: "short", price: 1, balance: 0 });
    expect((await db.client.query("select count(*)::int as n from ai_job where asked_by = $1", [b.ben])).rows[0].n).toBe(1);
    const sums = (await db.client.query("select balance, (select sum(amount)::int from credit_ledger where account_id = $1) as sum from credit_account where account_id = $1", [b.ben])).rows[0];
    expect(sums).toEqual({ balance: 0, sum: 0 });
  });

  test("M4c-2, K-02: two claims of one job end with one claim", async () => {
    const b = await world(1);
    const answer = await start(b, b.ben);
    if (answer.status !== "started") throw new Error("The start should have gone through");

    const claims = await heldWhile<ClaimResult>("select 1 from ai_job where id = $1 for update", [answer.job.job], 2, () => [
      claimJob(services, answer.job.job),
      claimJob(services, answer.job.job),
    ]);

    expect(claims.sort()).toEqual(["claimed", "not_queued"]);
    expect((await db.client.query("select state from ai_job where id = $1", [answer.job.job])).rows[0].state).toBe("running");
  });

  test("M4c-2, K-04: two people's starts that race for the last of the daily ceiling end with one job", async () => {
    const b = await world(5);
    // Today's dollars leave room for exactly one more test job's cap.
    await db.client.query(
      "insert into ai_job (id, kind, board_id, asked_by, price, price_version, cost_cap_usd, cost_usd, state, created_at, ended_at) values ($1, 'test', $2, $3, 1, 'v1', 0.01, $4, 'done', $5, $5)",
      [ids.itemId(), b.board, b.ana, 0, clock.now()],
    );
    const active = (await db.client.query("select coalesce(sum(cost_cap_usd), 0) as caps from ai_job where state in ('queued', 'running')")).rows[0].caps;
    await db.client.query("update ai_job set cost_usd = $2 where board_id = $1 and state = 'done'", [b.board, (DAILY_CEILING_USD - Number(active) - 0.015).toFixed(3)]);
    alerts.length = 0;

    const answers = await heldWhile("select pg_advisory_xact_lock($1)", [DAILY_CEILING_LOCK], 2, () => [start(b, b.ana), start(b, b.ben)]);

    expect(answers.map((answer) => answer.status).sort()).toEqual(["refused", "started"]);
    expect(answers.find((answer) => answer.status === "refused")).toEqual({ status: "refused", reason: "daily_ceiling" });
    expect(alerts).toEqual([{ event: "ai_daily_ceiling_reached", kind: "test" }]);
  });
});
