import { afterAll, beforeAll, describe, expect, test } from "vitest";
import type { FastifyInstance } from "fastify";
import { JOB_STEPS } from "@steelman/shared";
import { createFakeClock, createSeededIds } from "@steelman/shared/testing";
import { grantCredits } from "../../src/credits.ts";
import { createDatabase } from "../../src/db/database.ts";
import type { Db } from "../../src/db/database.ts";
import type { RecordedAnswer } from "../../src/runner/fake-answers.ts";
import { fakeGateway } from "../../src/runner/gateway.ts";
import type { Gateway, GatewayRequest } from "../../src/runner/gateway.ts";
import { startJob, stopJob } from "../../src/runner/jobs.ts";
import type { JobServices } from "../../src/runner/jobs.ts";
import type { JobQueue } from "../../src/runner/queue.ts";
import { buildRunner } from "../../src/runner/server.ts";
import { startAndQueue } from "../../src/runner/start.ts";
import { NOON, seedBoard } from "../support/board.ts";
import type { SeededBoard } from "../support/board.ts";
import { useTestDatabase } from "../support/database.ts";

// The runner service (K-02, K-04, M4c-4; plans/ai-buildout.md §4, "How it
// runs on what we have" and "Credits, step by step"). The runner is built
// here as runner-main.ts builds it, on connections that are the app's own
// database role, with a fake model whose waits don't sleep. Cloud Tasks'
// delivery is a POST to /jobs/:job/run. A job is claimed once, so a second
// delivery does nothing. Each step is named on the job, the model is called
// with no transaction open, and a stop is looked for before the next step. A
// refusal, a failure, a cost over the job's cap, or anything thrown fails the
// job and gives the credit back.

const db = useTestDatabase({ migrated: true });
const ids = createSeededIds(4401);
const clock = createFakeClock(new Date(NOON));
let appDb: Db;
let services: JobServices;
let runner: FastifyInstance | undefined;

beforeAll(() => {
  const url = new URL(db.url);
  url.searchParams.set("options", "-c role=steelman_app");
  appDb = createDatabase(url.href);
  services = { db: appDb, clock, ids };
});
afterAll(async () => {
  await runner?.close();
  await appDb.destroy();
});

const noSleep = async () => {};
const answer = (costUsd = 0.001): RecordedAnswer => ({ delayMs: 8000, costUsd, outcome: { kind: "answer", output: { text: "An answer." } } });

/** A gateway that remembers each call, around another one. */
function counted(inner: Gateway): Gateway & { calls: GatewayRequest[] } {
  const calls: GatewayRequest[] = [];
  return {
    calls,
    call(request) {
      calls.push(request);
      return inner.call(request);
    },
  };
}

/** A runner on this gateway, built as runner-main.ts builds it. The last one is closed when the file ends. */
async function runnerWith(gateway: Gateway): Promise<FastifyInstance> {
  await runner?.close();
  runner = buildRunner({ services: { db: appDb, clock }, gateway });
  await runner.ready();
  return runner;
}

/** A board with AI on, and 5 credits for Ben, who starts the jobs. */
async function world(): Promise<SeededBoard> {
  const b = await seedBoard(db.client, ids);
  await db.client.query("update board set ai_on = true where id = $1", [b.board]);
  await appDb.transaction().execute((trx) => grantCredits(trx, { account: b.ben, amount: 5, causedBy: null, at: clock.now() }));
  return b;
}
async function queued(b: SeededBoard): Promise<string> {
  const started = await startJob(services, { kind: "test", board: b.board, person: b.ben }, () => {});
  if (started.status !== "started") throw new Error(`The start was refused: ${JSON.stringify(started)}`);
  return started.job.job;
}
const deliver = (app: FastifyInstance, job: string) => app.inject({ method: "POST", url: `/jobs/${job}/run` });
const jobRow = async (job: string) => (await db.client.query("select state, ended_reason, step, cost_usd, model from ai_job where id = $1", [job])).rows[0];
const refundsOf = async (job: string): Promise<number> => (await db.client.query("select count(*)::int as n from credit_ledger where job_id = $1 and reason = 'refund'", [job])).rows[0].n;
const balance = async (person: string): Promise<number> => (await db.client.query("select balance from credit_account where account_id = $1", [person])).rows[0]?.balance ?? 0;

describe("a delivery", () => {
  test("M4c-4, K-02: the test job's steps are first, second, and third, and a finished job records its cost and model", async () => {
    expect(JOB_STEPS.test).toEqual(["first", "second", "third"]);
    const b = await world();
    const job = await queued(b);
    const gateway = counted(fakeGateway({ wait: noSleep }));

    const response = await deliver(await runnerWith(gateway), job);

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ status: "done", costUsd: 0.003, model: "fake" });
    expect(gateway.calls.map((call) => call.step)).toEqual(["first", "second", "third"]);
    expect(await jobRow(job)).toEqual({ state: "done", ended_reason: null, step: "third", cost_usd: "0.003", model: "fake" });
    expect(await refundsOf(job)).toBe(0);
    expect(await balance(b.ben)).toBe(4);
  });

  test("M4c-4, K-02: a job delivered twice in a row runs once, and the second answers 200 having done nothing", async () => {
    const b = await world();
    const job = await queued(b);
    const gateway = counted(fakeGateway({ wait: noSleep }));
    const app = await runnerWith(gateway);

    const first = await deliver(app, job);
    const second = await deliver(app, job);

    expect(first.json()).toMatchObject({ status: "done" });
    expect(second.statusCode).toBe(200);
    expect(second.json()).toEqual({ status: "skipped" });
    expect(gateway.calls).toHaveLength(JOB_STEPS.test.length);
  });

  test("M4c-4, K-02: a job delivered twice at once runs once, and the gateway is called once for each step", async () => {
    const b = await world();
    const job = await queued(b);
    const gateway = counted(fakeGateway({ wait: noSleep }));
    const app = await runnerWith(gateway);

    const answers = await Promise.all([deliver(app, job), deliver(app, job)]);

    expect(answers.map((response) => response.statusCode)).toEqual([200, 200]);
    expect(answers.map((response) => response.json().status).sort()).toEqual(["done", "skipped"]);
    expect(gateway.calls.map((call) => call.step)).toEqual(["first", "second", "third"]);
    expect((await jobRow(job)).state).toBe("done");
  });

  test("M4c-4, K-02: an unknown job and a malformed ID answer 200, so Cloud Tasks doesn't try them again", async () => {
    const gateway = counted(fakeGateway({ wait: noSleep }));
    const app = await runnerWith(gateway);

    const unknown = await deliver(app, "abcdefghijklmnopqrst");
    const malformed = await deliver(app, "not-an-id");

    expect([unknown.statusCode, malformed.statusCode]).toEqual([200, 200]);
    expect(unknown.json()).toEqual({ status: "skipped" });
    expect(malformed.json()).toEqual({ status: "invalid" });
    expect(gateway.calls).toHaveLength(0);
  });

  test("M4c-4, K-02: the health route answers ok, and nothing else is served", async () => {
    const app = await runnerWith(fakeGateway({ wait: noSleep }));

    const health = await app.inject({ method: "GET", url: "/health" });

    expect(health.statusCode).toBe(200);
    expect(health.json()).toEqual({ status: "ok" });
    for (const url of ["/", "/api/health", "/api/config"]) expect((await app.inject({ method: "GET", url })).statusCode).toBe(404);
  });

  test("M4c-4, K-02: when the database can't be reached, the delivery answers 503 so the queue tries again", async () => {
    const broken = createDatabase("postgres://nobody@127.0.0.1:9/none");
    const app = buildRunner({ services: { db: broken, clock }, gateway: fakeGateway({ wait: noSleep }) });

    const response = await deliver(app, "abcdefghijklmnopqrst");

    expect(response.statusCode).toBe(503);
    await app.close();
    await broken.destroy();
  });
});

describe("a job that doesn't finish", () => {
  test("M4c-4, K-02, K-04: a job stopped between steps ends stopped and refunded, and the gateway isn't called again", async () => {
    const b = await world();
    const job = await queued(b);
    // The person presses Stop while the model works on the first step.
    let stopped = false;
    const wait = async () => {
      if (stopped) return;
      stopped = true;
      expect(await stopJob(services, job, b.ben)).toEqual({ status: "stopped" });
    };
    const gateway = counted(fakeGateway({ wait }));

    const response = await deliver(await runnerWith(gateway), job);

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ status: "ended_meanwhile", costUsd: 0.001 });
    expect(gateway.calls.map((call) => call.step)).toEqual(["first"]);
    expect(await jobRow(job)).toMatchObject({ state: "stopped", ended_reason: "stopped_by_person", step: "first" });
    expect(await refundsOf(job)).toBe(1);
    expect(await balance(b.ben)).toBe(5);
  });

  const failures: { name: string; answers: RecordedAnswer[]; reason: string; calls: number; costUsd: number }[] = [
    { name: "a recorded refusal", answers: [answer(), { delayMs: 10, costUsd: 0.0005, outcome: { kind: "refusal" } }], reason: "refused", calls: 2, costUsd: 0.0015 },
    { name: "a recorded failure", answers: [{ delayMs: 10, costUsd: 0, outcome: { kind: "failure", reason: "The model timed out." } }], reason: "failed", calls: 1, costUsd: 0 },
    { name: "a total cost over the job's cap", answers: [answer(0.006), answer(0.006), answer()], reason: "over_cap", calls: 2, costUsd: 0.012 },
  ];
  for (const failure of failures) {
    test(`M4c-4, K-02, K-04: ${failure.name} ends failed and refunded, with the reason ${failure.reason} and the cost so far`, async () => {
      const b = await world();
      const job = await queued(b);
      const gateway = counted(fakeGateway({ answers: { test: failure.answers }, wait: noSleep }));

      const response = await deliver(await runnerWith(gateway), job);

      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({ status: "failed", reason: failure.reason, costUsd: failure.costUsd });
      expect(gateway.calls).toHaveLength(failure.calls);
      expect(await jobRow(job)).toMatchObject({ state: "failed", ended_reason: failure.reason, cost_usd: String(failure.costUsd) });
      expect(await refundsOf(job)).toBe(1);
      expect(await balance(b.ben)).toBe(5);
    });
  }

  test("M4c-4, K-02, K-04: a gateway that throws fails the job with the reason error, refunds it, and the delivery still answers 200", async () => {
    const b = await world();
    const job = await queued(b);
    let calls = 0;
    const gateway: Gateway = {
      async call() {
        calls++;
        if (calls === 2) throw new Error("The connection reset.");
        return { status: "answered", output: {}, model: "fake", costUsd: 0.002 };
      },
    };

    const response = await deliver(await runnerWith(gateway), job);

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ status: "failed", reason: "error", costUsd: 0.002 });
    expect(await jobRow(job)).toMatchObject({ state: "failed", ended_reason: "error", cost_usd: "0.002" });
    expect(await refundsOf(job)).toBe(1);
  });
});

describe("no transaction stays open across a model call", () => {
  test("M4c-4, K-02: while the gateway is called, no connection to this database is idle in a transaction", async () => {
    const b = await world();
    const job = await queued(b);
    const seen: number[] = [];
    const inner = fakeGateway({ wait: noSleep });
    const gateway: Gateway = {
      async call(request) {
        const open = await db.client.query("select count(*)::int as n from pg_stat_activity where datname = current_database() and state like 'idle in transaction%'");
        seen.push(open.rows[0].n);
        return inner.call(request);
      },
    };

    await deliver(await runnerWith(gateway), job);

    expect(seen).toEqual([0, 0, 0]);
    expect((await jobRow(job)).state).toBe("done");
  });
});

describe("starting and queueing", () => {
  test("M4c-4, K-02, K-04: a queue that refuses leaves a failed job, one refund, and the starting balance", async () => {
    const b = await world();
    const refusing: JobQueue = { add: async () => ({ status: "refused", reason: "Cloud Tasks refused the task with status 403." }) };

    const answer = await startAndQueue(services, refusing, { kind: "test", board: b.board, person: b.ben }, () => {});

    expect(answer).toMatchObject({ status: "queue_refused", reason: "Cloud Tasks refused the task with status 403." });
    if (answer.status !== "queue_refused") return;
    expect(await jobRow(answer.job)).toMatchObject({ state: "failed", ended_reason: "queue" });
    expect(await refundsOf(answer.job)).toBe(1);
    expect(await balance(b.ben)).toBe(5);
  });

  test("M4c-4, K-02, K-04: a queue that adds the job answers the start, and a refused start never reaches the queue", async () => {
    const b = await world();
    const added: string[] = [];
    const queue: JobQueue = { add: async (job) => (added.push(job), { status: "added" }) };

    const answer = await startAndQueue(services, queue, { kind: "test", board: b.board, person: b.ben }, () => {});
    await db.client.query("update board set ai_on = false where id = $1", [b.board]);
    const refused = await startAndQueue(services, queue, { kind: "test", board: b.board, person: b.ben }, () => {});

    expect(answer).toMatchObject({ status: "started", balance: 4, job: { state: "queued" } });
    if (answer.status !== "started") return;
    expect(added).toEqual([answer.job.job]);
    expect(refused).toEqual({ status: "refused", reason: "ai_off", offBy: "steelman" });
  });
});
