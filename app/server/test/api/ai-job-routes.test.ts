import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createFakeClock, createSeededIds } from "@steelman/shared/testing";
import { buildApp } from "../../src/app.ts";
import { grantCredits } from "../../src/credits.ts";
import { createDatabase } from "../../src/db/database.ts";
import type { Db } from "../../src/db/database.ts";
import { DAILY_CEILING_USD, HOURLY_JOBS } from "../../src/runner/jobs.ts";
import type { QueueAnswer } from "../../src/runner/queue.ts";
import type { Environment } from "../../src/runner/settings.ts";
import { jobsWith } from "../../src/runner/start.ts";
import { NOON, addAccount, addMember, seedBoard } from "../support/board.ts";
import type { SeededBoard } from "../support/board.ts";
import { useTestDatabase } from "../support/database.ts";
import { addSpace, addSpaceMember } from "../support/space.ts";

// A person's job list, Stop, and the test job's start (K-04, K-02, M4c-5;
// plans/ai-buildout.md §4, "Progress has its own endpoint", and §5). Three
// routes, each a thin call: GET /api/account/jobs answers the asker's own
// running and recent jobs, whether the test job may be started here, its
// price, the balance, and the service's time; POST
// /api/account/jobs/:job/stop stops one of the asker's own; POST
// /api/boards/:board/test-jobs starts a test job, and doesn't exist in
// production or without a queue. Each refusal carries its own reason and the
// numbers its sentence needs.

const db = useTestDatabase({ migrated: true });
const ids = createSeededIds(5501);
const clock = createFakeClock(new Date(NOON));
let direct: Db;
/** What the fake queue answers next, and the jobs it was given. */
let queueAnswer: QueueAnswer = { status: "added" };
const queued: string[] = [];
const apps: FastifyInstance[] = [];
let staging: FastifyInstance;
let production: FastifyInstance;
let withoutJobs: FastifyInstance;

function appIn(environment: Environment | null): FastifyInstance {
  const database = createDatabase(db.url);
  const queue = {
    async add(job: string) {
      queued.push(job);
      return queueAnswer;
    },
  };
  const jobs = environment === null ? undefined : jobsWith({ db: database, clock, ids }, queue, environment);
  const app = buildApp({ clock, ids: createSeededIds(5502), database, mode: "test", ...(jobs ? { jobs } : {}) });
  apps.push(app);
  return app;
}

beforeAll(async () => {
  direct = createDatabase(db.url);
  staging = appIn("staging");
  production = appIn("production");
  withoutJobs = appIn(null);
  await Promise.all(apps.map((app) => app.ready()));
});
afterAll(async () => {
  await Promise.all(apps.map((app) => app.close()));
  await direct.destroy();
});

async function call(app: FastifyInstance, method: "GET" | "POST", url: string, as?: string) {
  const response = await app.inject({ method, url, headers: as ? { "x-steelman-test-user": as } : {} });
  return { status: response.statusCode, body: response.body ? response.json() : undefined };
}
const list = (as?: string, app = staging) => call(app, "GET", "/api/account/jobs", as);
const startTest = (board: string, as?: string, app = staging) => call(app, "POST", `/api/boards/${board}/test-jobs`, as);
const stop = (job: string, as?: string) => call(staging, "POST", `/api/account/jobs/${job}/stop`, as);

/** A board with AI on, and `credits` granted to Ana (its Owner) and Ben (a Contributor). */
async function world(credits = 5): Promise<SeededBoard> {
  const b = await seedBoard(db.client, ids);
  await db.client.query("update board set ai_on = true where id = $1", [b.board]);
  for (const person of [b.ana, b.ben]) {
    if (credits > 0) await direct.transaction().execute((trx) => grantCredits(trx, { account: person, amount: credits, causedBy: null, at: clock.now() }));
  }
  return b;
}
const balance = async (person: string): Promise<number> => (await db.client.query("select balance from credit_account where account_id = $1", [person])).rows[0]?.balance ?? 0;
const jobRow = async (job: string) => (await db.client.query("select state, ended_reason from ai_job where id = $1", [job])).rows[0];

describe("the job list", () => {
  test("M4c-5, K-04: signed out, each of the three routes answers 401", async () => {
    const b = await world();
    expect(await list()).toEqual({ status: 401, body: { status: "refused", reason: "signed_out" } });
    expect(await stop("nothing")).toEqual({ status: 401, body: { status: "refused", reason: "signed_out" } });
    expect((await startTest(b.board)).status).toBe(401);
  });

  test("M4c-5, K-02: a person lists only their own jobs, with the test job's price, their balance, and the service's time", async () => {
    const b = await world();
    const started = await startTest(b.board, b.ana);
    expect(started.status).toBe(200);
    expect(started.body).toMatchObject({ status: "started", balance: 4, job: { kind: "test", state: "queued", board: b.board, price: 1 } });
    expect(queued).toContain(started.body.job.job);

    const mine = await list(b.ana);
    expect(mine.status).toBe(200);
    expect(mine.body).toMatchObject({ canTest: true, testPrice: 1, balance: 4, now: clock.now().toISOString(), ended: [] });
    expect(mine.body.running.map((job: { job: string }) => job.job)).toEqual([started.body.job.job]);

    expect((await list(b.ben)).body).toMatchObject({ running: [], ended: [], canTest: true, balance: 5 });
  });

  test("M4c-5, K-02: a person stops their own job, gets the credit back, and reads it as ended; another person's or an unknown job answers 404", async () => {
    const b = await world();
    const job = (await startTest(b.board, b.ana)).body.job.job as string;

    expect(await stop(job, b.ben)).toEqual({ status: 404, body: { reason: "not_found" } });
    expect(await stop("not-a-job", b.ana)).toEqual({ status: 404, body: { reason: "not_found" } });
    expect(await jobRow(job)).toMatchObject({ state: "queued" });

    expect(await stop(job, b.ana)).toEqual({ status: 200, body: { status: "stopped" } });
    expect(await stop(job, b.ana)).toEqual({ status: 200, body: { status: "already_ended" } });
    expect(await balance(b.ana)).toBe(5);
    const after = (await list(b.ana)).body;
    expect(after.running).toEqual([]);
    expect(after.ended).toMatchObject([{ job, state: "stopped", endedReason: "stopped_by_person" }]);
  });

  test("M4c-5, K-04: in production, and with no queue, the list is empty and the test job can't be started", async () => {
    const b = await world();
    expect(await startTest(b.board, b.ana, production)).toEqual({ status: 404, body: { reason: "not_found" } });
    expect(await startTest(b.board, b.ana, withoutJobs)).toEqual({ status: 404, body: { reason: "not_found" } });
    expect((await list(b.ana, production)).body).toMatchObject({ canTest: false, running: [], ended: [] });
    expect((await list(b.ana, withoutJobs)).body).toMatchObject({ canTest: false, running: [], ended: [] });
    expect(await balance(b.ana)).toBe(5);
  });
});

describe("the test job's refusals", () => {
  test("M4c-5, K-04: a Viewer is refused with 403, and a closed steelman with the app's closed-board refusal", async () => {
    const b = await world();
    const viewer = await addAccount(db.client, ids, "route_viewer", { confirmed: true });
    await addMember(db.client, b.board, viewer, "viewer");
    await direct.transaction().execute((trx) => grantCredits(trx, { account: viewer, amount: 5, causedBy: null, at: clock.now() }));

    expect(await startTest(b.board, viewer)).toEqual({ status: 403, body: { status: "refused", reason: "not_allowed" } });
    await db.client.query("update board set closed_at = $2 where id = $1", [b.board, NOON]);
    expect(await startTest(b.board, b.ana)).toEqual({ status: 409, body: { status: "refused", reason: "board_closed" } });
    expect(await balance(b.ana)).toBe(5);
  });

  test("M4c-5, K-04: with no credits the refusal carries the price and the balance", async () => {
    const b = await world(0);
    expect(await startTest(b.board, b.ana)).toEqual({ status: 409, body: { status: "refused", reason: "short", price: 1, balance: 0 } });
  });

  test("M4c-5, K-04: AI off for the person, the steelman, and the space each says which switch", async () => {
    const b = await world();
    await db.client.query("update account set ai_on = false where id = $1", [b.ana]);
    expect(await startTest(b.board, b.ana)).toEqual({ status: 409, body: { status: "refused", reason: "ai_off", offBy: "reader" } });
    await db.client.query("update account set ai_on = true where id = $1", [b.ana]);

    const space = await addSpace(db.client, ids, b.ana);
    await addSpaceMember(db.client, space, b.ben, "member");
    await db.client.query("update board set space_id = $2 where id = $1", [b.board, space]);
    await db.client.query("update space set ai_on = false where id = $1", [space]);
    expect(await startTest(b.board, b.ana)).toEqual({ status: 409, body: { status: "refused", reason: "ai_off", offBy: "space" } });
    await db.client.query("update space set ai_on = true where id = $1", [space]);

    await db.client.query("update board set ai_on = false where id = $1", [b.board]);
    expect(await startTest(b.board, b.ana)).toEqual({ status: 409, body: { status: "refused", reason: "ai_off", offBy: "steelman" } });
    expect(await balance(b.ana)).toBe(5);
  });

  test("M4c-5, K-04: a person with no role on a board in a private space gets the same refusal whether the space's AI is on or off", async () => {
    const b = await world();
    await db.client.query("update board set general_access = 'invited' where id = $1", [b.board]);
    const space = await addSpace(db.client, ids, b.ana);
    await db.client.query("update board set space_id = $2 where id = $1", [b.board, space]);
    const stranger = await addAccount(db.client, ids, "route_stranger", { confirmed: true });
    await direct.transaction().execute((trx) => grantCredits(trx, { account: stranger, amount: 5, causedBy: null, at: clock.now() }));

    await db.client.query("update space set ai_on = true where id = $1", [space]);
    const withAiOn = await startTest(b.board, stranger);
    await db.client.query("update space set ai_on = false where id = $1", [space]);
    const withAiOff = await startTest(b.board, stranger);
    expect(withAiOff).toEqual(withAiOn);
    expect(withAiOn.status).toBe(403);
    expect(await balance(stranger)).toBe(5);
  });

  test("M4c-5, K-04: AI the space turned off is said to be off by the steelman to a board Voter outside the space, and by the space to a member", async () => {
    const b = await world();
    const space = await addSpace(db.client, ids, b.ana);
    await db.client.query("update board set space_id = $2 where id = $1", [b.board, space]);
    await db.client.query("update space set ai_on = false where id = $1", [space]);
    const outsider = await addAccount(db.client, ids, "route_outsider", { confirmed: true });
    await addMember(db.client, b.board, outsider, "voter");
    const member = await addAccount(db.client, ids, "route_member", { confirmed: true });
    await addMember(db.client, b.board, member, "voter");
    await addSpaceMember(db.client, space, member, "member");

    expect(await startTest(b.board, outsider)).toEqual({ status: 409, body: { status: "refused", reason: "ai_off", offBy: "steelman" } });
    expect(await startTest(b.board, member)).toEqual({ status: 409, body: { status: "refused", reason: "ai_off", offBy: "space" } });
  });

  test("M4c-5, K-04: the hourly limit and the daily ceiling each answer 429 with their own reason", async () => {
    const b = await world();
    for (let count = 0; count < HOURLY_JOBS; count++) {
      await db.client.query(
        "insert into ai_job (id, kind, board_id, asked_by, price, price_version, cost_cap_usd, cost_usd, state, created_at, ended_at) values ($1, 'test', $2, $3, 1, 'v1', 0.01, 0, 'stopped', $4, $4)",
        [ids.itemId(), b.board, b.ben, clock.now()],
      );
    }
    expect(await startTest(b.board, b.ben)).toEqual({ status: 429, body: { status: "refused", reason: "hourly_limit", limit: HOURLY_JOBS } });

    await db.client.query(
      "insert into ai_job (id, kind, board_id, asked_by, price, price_version, cost_cap_usd, cost_usd, state, created_at, ended_at) values ($1, 'test', $2, $3, 1, 'v1', 0.01, $4, 'done', $5, $5)",
      [ids.itemId(), b.board, b.ana, DAILY_CEILING_USD, clock.now()],
    );
    expect(await startTest(b.board, b.ana)).toEqual({ status: 429, body: { status: "refused", reason: "daily_ceiling" } });
    // Tomorrow, for the next tests.
    clock.advance(24 * 60 * 60_000);
  });

  test("M4c-5, K-02: a queue that refuses leaves the credit back and says so", async () => {
    const b = await world();
    queueAnswer = { status: "refused", reason: "Cloud Tasks refused the task with status 500." };
    try {
      const answer = await startTest(b.board, b.ana);
      expect(answer.status).toBe(503);
      expect(answer.body).toEqual({ status: "queue_refused", job: expect.any(String) });
      expect(await balance(b.ana)).toBe(5);
      expect(await jobRow(answer.body.job)).toMatchObject({ state: "failed", ended_reason: "queue" });
    } finally {
      queueAnswer = { status: "added" };
    }
  });
});
