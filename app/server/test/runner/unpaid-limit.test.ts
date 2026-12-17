import { afterAll, beforeAll, beforeEach, describe, expect, test } from "vitest";
import { createFakeClock, createSeededIds } from "@steelman/shared/testing";
import { createDatabase } from "../../src/db/database.ts";
import type { Db } from "../../src/db/database.ts";
import { checkRunner } from "../../src/runner/check.ts";
import { fakeGateway } from "../../src/runner/gateway.ts";
import type { Gateway } from "../../src/runner/gateway.ts";
import { DAILY_UNPAID_USD, claimJob, failJob, finishJob, startJob, stopJob } from "../../src/runner/jobs.ts";
import type { JobServices } from "../../src/runner/jobs.ts";
import { runJob } from "../../src/runner/run.ts";
import { NOON } from "../support/board.ts";
import { useTestDatabase } from "../support/database.ts";
import { checkBoard, noSleep, queuedCheck, readPage, readers, said, savedPages } from "./check-world.ts";
import type { CheckBoard } from "./check-world.ts";

// What one person's unpaid AI jobs may cost in a day (K-04, the audit of December 16). A job that is stopped or fails
// gives its credits back, though the model was paid for, so one person could stop their jobs over and over and use up
// the whole service's $5 for the day at no cost to them. Now each person's stopped, failed, and cancelled jobs may cost
// 50 cents a day (UTC), and a stopped job records what its run really spent.

const DAY = 24 * 60 * 60_000;
const db = useTestDatabase({ migrated: true });
const ids = createSeededIds(6201);
const clock = createFakeClock(new Date(NOON));
let appDb: Db;
let services: JobServices;
const read = readers(db);

beforeAll(() => {
  const url = new URL(db.url);
  url.searchParams.set("options", "-c role=steelman_app");
  appDb = createDatabase(url.href);
  services = { db: appDb, clock, ids };
});
afterAll(async () => {
  await appDb.destroy();
});
// Each test has a day of its own.
beforeEach(() => clock.advance(DAY));

const link = "https://news.example/story";
const world = () => checkBoard(db.client, appDb, ids, clock, [link]);
const startTest = (b: CheckBoard, person = b.ben) => startJob(services, { kind: "test", board: b.board, person }, () => {});

/** Ben's job that ran, cost this much, and failed. */
async function failed(b: CheckBoard, costUsd: number): Promise<void> {
  const job = await startTest(b);
  if (job.status !== "started") throw new Error(JSON.stringify(job));
  await claimJob(services, job.job.job);
  expect(await failJob(services, job.job.job, "failed", { costUsd })).toEqual({ status: "failed" });
}

describe("one person's unpaid jobs", () => {
  test("K-04: past 50 cents of stopped and failed jobs today, the person's next start is refused with no spend, another person's isn't, and tomorrow theirs starts", async () => {
    const b = await world();
    await failed(b, DAILY_UNPAID_USD - 0.01);
    await failed(b, 0.01);

    expect(await startTest(b)).toEqual({ status: "refused", reason: "unpaid_limit" });

    expect(await read.balance(b.ben)).toBe(5);
    const other = await world();
    expect((await startTest(other)).status).toBe("started");
    clock.advance(DAY);
    expect((await startTest(b)).status).toBe("started");
  });

  test("K-04: jobs that finished and were paid for don't count", async () => {
    const b = await world();
    const job = await startTest(b);
    if (job.status !== "started") return expect.fail(job.reason);
    await claimJob(services, job.job.job);
    await finishJob(services, job.job.job, { costUsd: DAILY_UNPAID_USD, model: "fake" });

    expect((await startTest(b)).status).toBe("started");
  });

  test("K-04: a job stopped before any model call leaves the person free to start again at once", async () => {
    const b = await world();
    const job = await startTest(b);
    if (job.status !== "started") return expect.fail(job.reason);
    await claimJob(services, job.job.job);
    await stopJob(services, job.job.job, b.ben);

    expect((await startTest(b)).status).toBe("started");
  });
});

describe("a stopped job's cost", () => {
  test("K-04: a check stopped while its model call is out records what the call cost once the run ends, and stays stopped and refunded", async () => {
    const b = await world();
    const job = await queuedCheck(services, b);
    const inner = fakeGateway({ answers: { check: [said("supports", { costUsd: 0.04 })] }, wait: noSleep });
    const gateway: Gateway = {
      async call(request) {
        expect(await stopJob(services, job, b.ben)).toEqual({ status: "stopped" });
        return inner.call(request);
      },
    };

    expect(await runJob(services, gateway, job, { check: checkRunner({ reader: savedPages({ [link]: readPage(link) }), log: () => {} }) })).toEqual({ status: "ended_meanwhile", costUsd: 0.04 });

    expect(await read.job(job)).toMatchObject({ state: "stopped", cost_usd: "0.04" });
    expect(await read.refunds(job)).toBe(1);
    expect(await read.balance(b.ben)).toBe(5);
  });
});
