import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createFakeClock, createSeededIds } from "@steelman/shared/testing";
import { grantCredits } from "../../src/credits.ts";
import { createDatabase } from "../../src/db/database.ts";
import type { Db } from "../../src/db/database.ts";
import { JOBS_AT_ONCE, startJob } from "../../src/runner/jobs.ts";
import type { JobServices, StartResult } from "../../src/runner/jobs.ts";
import { NOON, addMember, seedBoard } from "../support/board.ts";
import type { SeededBoard } from "../support/board.ts";
import { useTestDatabase } from "../support/database.ts";

// The limit of 3 AI jobs at once under races (K-04; the builder's decision
// of December 21). As ai-job-races.test.ts does, the test holds the person's
// credit account from its own connection, starts calls that all wait on it,
// and lets it go. Each start counts the person's jobs only once it holds
// that row, so starts that pressed together take turns and can't pass the
// limit, on one steelman or on two.

const db = useTestDatabase({ migrated: true });
const ids = createSeededIds(9841);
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

/** Starts these calls while the test holds the person's credit account, waits until every one is stopped at it, then lets it go. */
async function together(person: string, race: (() => Promise<StartResult>)[]): Promise<StartResult[]> {
  await db.client.query("begin");
  let calls: Promise<StartResult>[];
  try {
    await db.client.query("select 1 from credit_account where account_id = $1 for update", [person]);
    calls = race.map((begin) => begin());
    for (let tries = 0; (await waiting()) < race.length; tries++) {
      if (tries > 2000) throw new Error(`Expected ${race.length} calls to wait on the lock, and they didn't`);
      await new Promise((resolve) => setImmediate(resolve));
    }
  } finally {
    await db.client.query("rollback");
  }
  return Promise.all(calls);
}

/** Two steelmen with AI on that Ben may add to, and 20 credits for Ben. */
async function world(): Promise<{ one: SeededBoard; two: SeededBoard; ben: string }> {
  const [one, two] = [await seedBoard(db.client, ids), await seedBoard(db.client, ids)];
  await db.client.query("update board set ai_on = true where id = any($1)", [[one.board, two.board]]);
  await addMember(db.client, two.board, one.ben, "contributor");
  await appDb.transaction().execute((trx) => grantCredits(trx, { account: one.ben, amount: 20, causedBy: null, at: clock.now() }));
  return { one, two, ben: one.ben };
}
const start = (b: SeededBoard, person: string) => startJob(services, { kind: "test", board: b.board, person }, () => {});
const active = async (person: string): Promise<number> => (await db.client.query("select count(*)::int as n from ai_job where asked_by = $1 and state in ('queued', 'running')", [person])).rows[0].n;
const balance = async (person: string): Promise<number> => (await db.client.query("select balance from credit_account where account_id = $1", [person])).rows[0].balance;

describe("the limit on jobs at once, under races", () => {
  test("K-04: five starts at the same moment, on two steelmen, end with 3 jobs, and the other two are refused and cost nothing", async () => {
    const { one, two, ben } = await world();
    const answers = await together(ben, [one, two, one, two, one].map((b) => () => start(b, ben)));

    expect(answers.filter((answer) => answer.status === "started")).toHaveLength(JOBS_AT_ONCE);
    const refused = answers.filter((answer) => answer.status === "refused");
    expect(refused).toEqual([1, 2].map(() => ({ status: "refused", reason: "running_limit", limit: JOBS_AT_ONCE })));
    expect(await active(ben)).toBe(3);
    expect(await balance(ben)).toBe(17);
  });

  test("K-04: two starts that race for a person's last place, on two steelmen, end with one job", async () => {
    const { one, two, ben } = await world();
    for (let n = 1; n < JOBS_AT_ONCE; n++) expect((await start(one, ben)).status).toBe("started");
    const answers = await together(ben, [() => start(one, ben), () => start(two, ben)]);

    expect(answers.map((answer) => answer.status).sort()).toEqual(["refused", "started"]);
    expect(await active(ben)).toBe(3);
    expect(await balance(ben)).toBe(17);
  });
});
