import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createSeededIds } from "@steelman/shared/testing";
import { grantCredits } from "../../src/credits.ts";
import { createDatabase } from "../../src/db/database.ts";
import type { Db } from "../../src/db/database.ts";
import { dailyRun } from "../../src/jobs/daily.ts";
import { PRICE_LIST } from "../../src/runner/prices.ts";
import { DAILY_CEILING_USD, HOURLY_JOBS, claimJob, failJob, finishJob, jobsOf, setStep, startJob, stopJob, sweepJobs } from "../../src/runner/jobs.ts";
import type { AlertLine, JobServices, StartResult } from "../../src/runner/jobs.ts";
import { NOON, addAccount, addMember, seedBoard } from "../support/board.ts";
import type { SeededBoard } from "../support/board.ts";
import { useApi } from "../support/api.ts";
import { useTestDatabase } from "../support/database.ts";
import { addSpace, addSpaceMember } from "../support/space.ts";

// A job's whole life in the database (K-04, K-02, M4c-2; plans/ai-buildout.md
// §4, "How it runs on what we have" and "Credits, step by step"). The
// functions in server/src/runner/jobs.ts run here on connections that are
// the app's own database role, so a grant the role lacks shows up. The
// switches are turned through their real routes, and Delete account through
// its own. Start spends the price and queues the job, or refuses with a
// reason. Fail, stop, and turning AI off give the credit back once. A stopped
// job still counts toward the hourly limit. The sweep fails a job that ran
// past its cap or waited too long, when its person's list is read and in the
// daily job.

const db = useTestDatabase({ migrated: true });
const api = useApi(db, { seed: 2441 });
const ids = createSeededIds(2442);
const MINUTE = 60_000;
let appDb: Db;
let services: JobServices;
const alerts: AlertLine[] = [];
const log = (line: AlertLine) => void alerts.push(line);

beforeAll(() => {
  // Every connection in this pool is the app's own role, as in a deployment.
  const url = new URL(db.url);
  url.searchParams.set("options", "-c role=steelman_app");
  appDb = createDatabase(url.href);
  services = { db: appDb, clock: api.clock, ids };
});
afterAll(async () => {
  await appDb.destroy();
});

/** A board with AI on, and `credits` granted to Ana (its Owner) and Ben (a Contributor). */
async function world(credits = 5): Promise<SeededBoard> {
  const b = await seedBoard(db.client, ids);
  await db.client.query("update board set ai_on = true where id = $1", [b.board]);
  for (const person of [b.ana, b.ben]) {
    await appDb.transaction().execute((trx) => grantCredits(trx, { account: person, amount: credits, causedBy: null, at: api.clock.now() }));
  }
  return b;
}

const start = (b: SeededBoard, person: string, revision?: { version: string; rev: number }): Promise<StartResult> =>
  startJob(services, { kind: "test", board: b.board, person, ...(revision ? { revision } : {}) }, log);
async function started(b: SeededBoard, person: string): Promise<string> {
  const answer = await start(b, person);
  if (answer.status !== "started") throw new Error(`The start was refused: ${JSON.stringify(answer)}`);
  return answer.job.job;
}
const balance = async (person: string): Promise<number> => (await db.client.query("select balance from credit_account where account_id = $1", [person])).rows[0]?.balance ?? 0;
const ledgerSum = async (person: string): Promise<number> =>
  (await db.client.query("select coalesce(sum(amount), 0)::int as n from credit_ledger where account_id = $1", [person])).rows[0].n;
const jobRow = async (job: string) => (await db.client.query("select state, ended_reason, step, cost_usd, model, claimed_at, ended_at from ai_job where id = $1", [job])).rows[0];
const refundsOf = async (job: string): Promise<number> => (await db.client.query("select count(*)::int as n from credit_ledger where job_id = $1 and reason = 'refund'", [job])).rows[0].n;
const jobCount = async (board: string): Promise<number> => (await db.client.query("select count(*)::int as n from ai_job where board_id = $1", [board])).rows[0].n;

describe("starting a job", () => {
  test("M4c-2, K-04: a start spends the price and queues the job, and the spend names the job", async () => {
    const b = await world();

    const answer = await start(b, b.ben, { version: b.version, rev: 1 });

    expect(answer).toMatchObject({ status: "started", balance: 4, job: { kind: "test", board: b.board, revision: { version: b.version, rev: 1 }, state: "queued", price: 1 } });
    if (answer.status !== "started") return;
    expect(answer.job.job).toMatch(/^[A-Za-z0-9_-]{20}$/);
    const row = (await db.client.query("select price, price_version, cost_cap_usd, asked_by, spend_entry, created_at from ai_job where id = $1", [answer.job.job])).rows[0];
    expect(row).toMatchObject({ price: 1, price_version: PRICE_LIST.version, cost_cap_usd: "0.01", asked_by: b.ben, created_at: api.clock.now() });
    const spend = (await db.client.query("select amount, reason, job_id from credit_ledger where id = $1", [row.spend_entry])).rows[0];
    expect(spend).toEqual({ amount: -1, reason: "spend", job_id: answer.job.job });
    expect(await balance(b.ben)).toBe(4);
  });

  test("M4c-2, K-04: a start is refused, writing nothing, when AI is off, the person may not vote, or the board is closed", async () => {
    const b = await world();
    const viewer = await addAccount(db.client, ids, "job_viewer", { confirmed: true });
    await addMember(db.client, b.board, viewer, "viewer");

    await db.client.query("update account set ai_on = false where id = $1", [b.ben]);
    expect(await start(b, b.ben)).toEqual({ status: "refused", reason: "ai_off", offBy: "reader" });
    await db.client.query("update account set ai_on = true where id = $1", [b.ben]);
    expect(await start(b, viewer)).toMatchObject({ status: "refused", reason: "not_allowed" });
    await db.client.query("update board set ai_on = false where id = $1", [b.board]);
    expect(await start(b, b.ben)).toEqual({ status: "refused", reason: "ai_off", offBy: "steelman" });
    await db.client.query("update board set ai_on = true, closed_at = $2 where id = $1", [b.board, NOON]);
    expect(await start(b, b.ben)).toMatchObject({ status: "refused", reason: "not_allowed" });

    expect(await jobCount(b.board)).toBe(0);
    expect(await balance(b.ben)).toBe(5);
  });

  test("M4c-2, K-04: a start is refused with the price and the balance when the credits can't cover it", async () => {
    const b = await world(1);
    await started(b, b.ben);

    expect(await start(b, b.ben)).toEqual({ status: "refused", reason: "short", price: 1, balance: 0 });
    expect(await jobCount(b.board)).toBe(1);
  });

  test("M4c-2, K-04: a start that would pass the daily ceiling is refused, says so in one alert line, and yesterday's dollars don't count", async () => {
    const b = await world();
    const now = api.clock.now();
    const yesterday = new Date(now.getTime() - 24 * 60 * MINUTE);
    // Jobs that already cost today what leaves less than a test job's cap under the ceiling, and a big one yesterday.
    for (const [cost, at] of [[DAILY_CEILING_USD - 0.005, now], [100, yesterday]] as const) {
      await db.client.query(
        "insert into ai_job (id, kind, board_id, asked_by, price, price_version, cost_cap_usd, cost_usd, state, created_at, ended_at) values ($1, 'test', $2, $3, 1, 'v1', 0.01, $4, 'done', $5, $5)",
        [ids.itemId(), b.board, b.ana, cost, at],
      );
    }
    alerts.length = 0;

    expect(await start(b, b.ben)).toEqual({ status: "refused", reason: "daily_ceiling" });
    expect(alerts).toEqual([{ event: "ai_daily_ceiling_reached", kind: "test" }]);
    expect(await balance(b.ben)).toBe(5);

    // The next day in UTC starts again from zero.
    api.clock.advance(24 * 60 * MINUTE);
    expect((await start(b, b.ben)).status).toBe("started");
  });

  test("M4c-2, K-04: a job stopped after its claim counts its cap toward the daily ceiling, and a job stopped before its claim counts nothing", async () => {
    const b = await world();
    const today = new Date(api.clock.now());
    today.setUTCHours(0, 0, 0, 0);
    // Today's dollars as the ceiling counts them, leaving out the jobs named, so the test can set the room left exactly.
    const counted = async (leaveOut: string[]): Promise<number> =>
      Number(
        (
          await db.client.query(
            `select coalesce(sum(case when state in ('queued', 'running') then cost_cap_usd when cost_usd is not null then cost_usd
                                      when claimed_at is not null then cost_cap_usd else 0 end), 0) as usd
             from ai_job where (state in ('queued', 'running') or created_at >= $1) and id <> all($2)`,
            [today, leaveOut],
          )
        ).rows[0].usd,
      );
    // The model may have spent up to the cap by the time a running job is stopped, and no cost is recorded.
    const claimedThenStopped = await started(b, b.ben);
    expect(await claimJob(services, claimedThenStopped)).toBe("claimed");
    expect(await stopJob(services, claimedThenStopped, b.ben)).toEqual({ status: "stopped" });
    // No model was called for a job stopped while it was still queued.
    const stoppedInQueue = await started(b, b.ben);
    expect(await stopJob(services, stoppedInQueue, b.ben)).toEqual({ status: "stopped" });
    expect((await jobRow(claimedThenStopped)).cost_usd).toBeNull();

    // A finished job's dollars leave 0.015 under the ceiling before the two stopped jobs: room for one test job's 0.01 cap,
    // unless the job stopped after its claim counts its own 0.01.
    const filler = ids.itemId();
    const base = await counted([claimedThenStopped, stoppedInQueue]);
    await db.client.query(
      "insert into ai_job (id, kind, board_id, asked_by, price, price_version, cost_cap_usd, cost_usd, state, created_at, ended_at) values ($1, 'test', $2, $3, 1, 'v1', 0.01, $4, 'done', $5, $5)",
      [filler, b.board, b.ana, (DAILY_CEILING_USD - base - 0.015).toFixed(3), api.clock.now()],
    );
    try {
      expect(await start(b, b.ben)).toEqual({ status: "refused", reason: "daily_ceiling" });

      // With 0.015 left after the job stopped after its claim, the job stopped in the queue takes none of it.
      await db.client.query("update ai_job set cost_usd = $2 where id = $1", [filler, (DAILY_CEILING_USD - base - 0.01 - 0.015).toFixed(3)]);
      expect((await start(b, b.ben)).status).toBe("started");
    } finally {
      // The tests after this one share today's dollars, so the finished job gives its room back.
      await db.client.query("update ai_job set cost_usd = 0 where id = $1", [filler]);
    }
  });

  test("M4c-2, K-04: a stopped job is refunded and still counts, so the twenty-first start in an hour is refused with its reason", async () => {
    const b = await world(HOURLY_JOBS + 5);
    for (let count = 0; count < HOURLY_JOBS; count++) {
      const job = await started(b, b.ben);
      expect(await stopJob(services, job, b.ben)).toEqual({ status: "stopped" });
    }
    expect(await balance(b.ben)).toBe(HOURLY_JOBS + 5);

    expect(await start(b, b.ben)).toEqual({ status: "refused", reason: "hourly_limit", limit: HOURLY_JOBS });

    api.clock.advance(61 * MINUTE);
    expect((await start(b, b.ben)).status).toBe("started");
  });
});

describe("a job's moves", () => {
  test("M4c-2, K-04: a claim moves a queued job to running once, and a second claim finds it claimed", async () => {
    const b = await world();
    const job = await started(b, b.ben);

    expect(await claimJob(services, job)).toBe("claimed");
    expect(await claimJob(services, job)).toBe("not_queued");
    expect(await jobRow(job)).toMatchObject({ state: "running", claimed_at: api.clock.now() });
  });

  test("M4c-2, K-04: a step is written to a running job, and a finished job records its cost and model with no refund", async () => {
    const b = await world();
    const job = await started(b, b.ben);
    expect(await setStep(services, job, "Reading")).toBe("not_running");
    await claimJob(services, job);

    expect(await setStep(services, job, "Reading")).toBe("set");
    expect(await finishJob(services, job, { costUsd: 0.004, model: "fake" })).toEqual({ status: "done" });
    expect(await finishJob(services, job, { costUsd: 0.004, model: "fake" })).toEqual({ status: "not_running" });

    expect(await jobRow(job)).toMatchObject({ state: "done", step: "Reading", cost_usd: "0.004", model: "fake", ended_at: api.clock.now() });
    expect(await refundsOf(job)).toBe(0);
    expect(await balance(b.ben)).toBe(4);
  });

  test("M4c-2, K-04: a failed job has one refund, and failing it twice adds none", async () => {
    const b = await world();
    const job = await started(b, b.ben);
    await claimJob(services, job);

    expect(await failJob(services, job, "model_failed", { costUsd: 0.002 })).toEqual({ status: "failed" });
    expect(await failJob(services, job, "model_failed")).toEqual({ status: "already_ended" });
    expect(await stopJob(services, job, b.ben)).toEqual({ status: "already_ended" });

    expect(await refundsOf(job)).toBe(1);
    expect(await jobRow(job)).toMatchObject({ state: "failed", ended_reason: "model_failed", cost_usd: "0.002" });
    expect(await balance(b.ben)).toBe(5);
    expect(await ledgerSum(b.ben)).toBe(5);
  });

  test("M4c-2, K-04: a person can't stop another person's job, which answers as if it weren't there", async () => {
    const b = await world();
    const job = await started(b, b.ben);

    expect(await stopJob(services, job, b.ana)).toEqual({ status: "not_found" });
    expect(await stopJob(services, "nosuchjob00000000000", b.ben)).toEqual({ status: "not_found" });
    expect(await jobRow(job)).toMatchObject({ state: "queued" });
  });
});

describe("the sweep", () => {
  test("M4c-2, K-04: a job left running past its cap is failed and refunded on the next read of its person's list, with one alert line", async () => {
    const b = await world();
    const job = await started(b, b.ben);
    await claimJob(services, job);
    api.clock.advance(PRICE_LIST.kinds.test.timeCapMinutes * MINUTE - 1);
    expect((await jobsOf(services, b.ben, log)).running.map((view) => view.job)).toEqual([job]);
    alerts.length = 0;

    api.clock.advance(2);
    const list = await jobsOf(services, b.ben, log);

    expect(list.running).toEqual([]);
    expect(list.ended[0]).toMatchObject({ job, state: "failed", endedReason: "ran_too_long" });
    expect(alerts).toEqual([{ event: "ai_job_failed_by_sweep", job, kind: "test", was: "running" }]);
    expect(await refundsOf(job)).toBe(1);
    expect(await balance(b.ben)).toBe(5);
    // A second sweep finds nothing left to do.
    expect(await sweepJobs(services, { person: b.ben }, log)).toBe(0);
  });

  test("M4c-2, K-04: the daily job fails and refunds a job that ran past its cap and one queued too long, and reports the count", async () => {
    const b = await world();
    const running = await started(b, b.ben);
    await claimJob(services, running);
    const queued = await started(b, b.ana);
    api.clock.advance(31 * MINUTE);
    alerts.length = 0;

    const done = await dailyRun(appDb, api.clock, log);

    expect(done.aiJobsFailed).toBeGreaterThanOrEqual(2);
    expect(await jobRow(running)).toMatchObject({ state: "failed", ended_reason: "ran_too_long" });
    expect(await jobRow(queued)).toMatchObject({ state: "failed", ended_reason: "queued_too_long" });
    expect(alerts.filter((line) => line.event === "ai_job_failed_by_sweep" && [running, queued].includes(line.job))).toHaveLength(2);
    expect([await balance(b.ben), await balance(b.ana)]).toEqual([5, 5]);
  });

  test("M4c-2, K-04: a person's list holds their running jobs and their last 10 ended ones, newest first, and nobody else's", async () => {
    const b = await world(20);
    const ended: string[] = [];
    for (let count = 0; count < 12; count++) {
      api.clock.advance(1000);
      const job = await started(b, b.ben);
      await stopJob(services, job, b.ben);
      ended.push(job);
    }
    api.clock.advance(1000);
    const live = await started(b, b.ben);
    await started(b, b.ana);

    const list = await jobsOf(services, b.ben, log);

    expect(list.running.map((view) => view.job)).toEqual([live]);
    expect(list.ended.map((view) => view.job)).toEqual(ended.slice(-10).reverse());
    expect(JSON.parse(JSON.stringify(list))).toEqual(list);
  });
});

describe("turning AI off cancels the queued jobs it covers", () => {
  test("M4c-2, K-04: turning the steelman's AI off cancels and refunds its queued jobs once, and leaves a running job alone", async () => {
    const b = await world();
    const queued = await started(b, b.ben);
    const running = await started(b, b.ana);
    await claimJob(services, running);

    expect((await api.put(`/api/boards/${b.board}/ai`, { as: b.ana, body: { on: false } })).body.status).toBe("done");
    expect((await api.put(`/api/boards/${b.board}/ai`, { as: b.ana, body: { on: false } })).body.status).toBe("already_done");

    expect(await jobRow(queued)).toMatchObject({ state: "cancelled", ended_reason: "ai_off_steelman" });
    expect(await jobRow(running)).toMatchObject({ state: "running" });
    expect([await refundsOf(queued), await refundsOf(running)]).toEqual([1, 0]);
    expect([await balance(b.ben), await balance(b.ana)]).toEqual([5, 4]);
  });

  test("M4c-2, K-04: turning the space's AI off cancels and refunds the queued jobs on its boards, and turning off one feature leaves a test job alone", async () => {
    const b = await world();
    const space = await addSpace(db.client, ids, b.ana);
    await addSpaceMember(db.client, space, b.ben, "member");
    await db.client.query("update space set ai_on = true where id = $1", [space]);
    await db.client.query("update board set space_id = $2 where id = $1", [b.board, space]);
    const queued = await started(b, b.ben);
    const running = await started(b, b.ana);
    await claimJob(services, running);

    expect((await api.put(`/api/spaces/${space}/ai`, { as: b.ana, body: { checks: false, drafts: false } })).body.status).toBe("done");
    expect(await jobRow(queued)).toMatchObject({ state: "queued" });

    expect((await api.put(`/api/spaces/${space}/ai`, { as: b.ana, body: { on: false } })).body.status).toBe("done");

    expect(await jobRow(queued)).toMatchObject({ state: "cancelled", ended_reason: "ai_off_space" });
    expect(await jobRow(running)).toMatchObject({ state: "running" });
    expect([await refundsOf(queued), await refundsOf(running)]).toEqual([1, 0]);
    expect(await balance(b.ben)).toBe(5);
  });

  test("M4c-2, K-04: turning your own AI off cancels and refunds your queued jobs, and leaves your running one and other people's alone", async () => {
    const b = await world();
    const queued = await started(b, b.ben);
    const running = await started(b, b.ben);
    await claimJob(services, running);
    const anas = await started(b, b.ana);

    expect((await api.put("/api/account/ai", { as: b.ben, body: { on: false } })).body).toEqual({ status: "done" });

    expect(await jobRow(queued)).toMatchObject({ state: "cancelled", ended_reason: "ai_off_reader" });
    expect(await jobRow(running)).toMatchObject({ state: "running" });
    expect(await jobRow(anas)).toMatchObject({ state: "queued" });
    expect(await refundsOf(queued)).toBe(1);
    expect(await balance(b.ben)).toBe(4);
  });
});

describe("Delete account", () => {
  test("M4c-2, K-04, M-07: deleting an account with a queued and a running job stops both with their refunds, and the ledger adds up", async () => {
    const b = await world();
    const cara = await addAccount(db.client, ids, "job_delete", { confirmed: true });
    await addMember(db.client, b.board, cara, "voter");
    await appDb.transaction().execute((trx) => grantCredits(trx, { account: cara, amount: 3, causedBy: null, at: api.clock.now() }));
    const queued = await started(b, cara);
    const running = await started(b, cara);
    await claimJob(services, running);
    const username = (await db.client.query("select username from account where id = $1", [cara])).rows[0].username;

    expect((await api.post("/api/account/delete", { as: cara, body: { username } })).body).toEqual({ status: "done" });

    for (const job of [queued, running]) {
      expect(await jobRow(job)).toMatchObject({ state: "stopped", ended_reason: "account_deleted" });
      expect(await refundsOf(job)).toBe(1);
    }
    expect(await balance(cara)).toBe(0);
    expect(await ledgerSum(cara)).toBe(0);
    const reasons = (await db.client.query("select reason, amount from credit_ledger where account_id = $1 order by id", [cara])).rows;
    expect(reasons.at(-1)).toEqual({ reason: "write_off", amount: -3 });
    // A job ended by the deletion can't be refunded again by the runner.
    expect(await failJob(services, running, "model_failed")).toEqual({ status: "already_ended" });
    expect(await ledgerSum(cara)).toBe(0);
  });
});
