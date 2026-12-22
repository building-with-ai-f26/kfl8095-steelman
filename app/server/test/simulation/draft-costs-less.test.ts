import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createSeededIds } from "@steelman/shared/testing";
import { deleteAccount } from "../../src/account.ts";
import { chargeLess, lockCredits, movePurchaseCredits, spendCredits } from "../../src/credits.ts";
import { createDatabase } from "../../src/db/database.ts";
import type { Db } from "../../src/db/database.ts";
import { creditLots } from "../../src/payments/lots.ts";
import { argumentDraftRunner } from "../../src/runner/argument-draft.ts";
import { fakeGateway } from "../../src/runner/gateway.ts";
import { claimJob, finishJob, jobsOf, recordLateCost, startJob, stopJob, sweepJobs } from "../../src/runner/jobs.ts";
import type { JobServices } from "../../src/runner/jobs.ts";
import { priceOf } from "../../src/runner/prices.ts";
import { runJob } from "../../src/runner/run.ts";
import type { RunResult } from "../../src/runner/run.ts";
import { useApi } from "../support/api.ts";
import { useTestDatabase } from "../support/database.ts";
import { START_CREDITS, argumentBoard, argumentReaders, queuedArgument, searchFound } from "../runner/argument-world.ts";
import { savedPages } from "../runner/check-world.ts";
import type { CheckBoard } from "../runner/check-world.ts";

// The credits of a draft with Search on that found no source and was written
// without one (K-04, K-03; the builder's decision of December 21): the job's
// whole spend comes back and a smaller one is made, in the save's own
// transaction. Here the credits go back to where they came from, a balance
// under zero doesn't stop the save, the job list and Download your data say
// what it cost, and a Stop, Delete account, the sweep, or a second delivery
// that lands at the same moment never moves the credits twice. As
// draft-save-races.test.ts does, a race holds a lock from the test's own
// connection until the calls wait on it.

const db = useTestDatabase({ migrated: true });
const api = useApi(db, { seed: 7801 });
const ids = createSeededIds(7802);
const PLAIN = "People who work on weekdays would finally get a day when they can borrow books in person.";
const PRICE = priceOf("argument_draft").credits;
let appDb: Db;
let watch: Db;
let services: JobServices;
const read = argumentReaders(db);
beforeAll(() => {
  const url = new URL(db.url);
  url.searchParams.set("options", "-c role=steelman_app");
  appDb = createDatabase(url.href);
  watch = createDatabase(db.url);
  services = { db: appDb, clock: api.clock, ids };
});
afterAll(async () => {
  await appDb.destroy();
  await watch.destroy();
});

const world = () => argumentBoard(db.client, appDb, ids, api.clock);
/** Runs a side's draft whose search finds nothing, so it is written without sources. `during` runs while that is being written. */
function run(job: string, during: () => Promise<unknown> = async () => {}, searchCost = 0.01, wording = PLAIN): Promise<RunResult> {
  const inner = fakeGateway({ answers: { argument_draft: [searchFound([], searchCost)], argument_sketch: [{ delayMs: 0, costUsd: 0.003, outcome: { kind: "answer", output: { option: "Yes", wording, context: "" } } }] }, wait: async () => {} });
  return runJob(services, { call: async (request) => {
    const answer = await inner.call(request);
    if (request.kind === "argument_sketch") await during();
    return answer;
  } }, job, { argument_draft: argumentDraftRunner({ reader: savedPages({}), ids, log: () => {} }) });
}
const ledger = async (person: string) => (await db.client.query("select id, amount, reason, refund_of, purchase_id, job_id from credit_ledger where account_id = $1 order by id", [person])).rows as { id: string; amount: number; reason: string; refund_of: string | null; purchase_id: string | null; job_id: string | null }[];
const lotsOf = async (person: string) => creditLots((await ledger(person)).map((row) => ({ id: row.id, amount: row.amount, reason: row.reason, refundOf: row.refund_of, purchase: row.purchase_id })));
const movesOf = async (job: string) => (await db.client.query("select amount, reason from credit_ledger where job_id = $1 order by id", [job])).rows.map((row) => [row.reason, row.amount]);
const LESS = [["spend", -PRICE], ["refund", PRICE], ["spend", -1]];
const ALL_BACK = [["spend", -PRICE], ["refund", PRICE]];

/** Ben buys a pack, now. */
async function bought(b: CheckBoard, credits: number): Promise<string> {
  const purchase = ids.itemId();
  const at = api.clock.now();
  await db.client.query("insert into credit_purchase (id, buyer, pack, credits, cents, price_version, state, created_at, paid_at, credits_expire_at) values ($1, $2, 'pack10', $3, 1000, 'test', 'paid', $4, $4, $4::timestamptz + interval '1 year')", [purchase, b.ben, credits, at]);
  await appDb.transaction().execute(async (trx) => {
    await lockCredits(trx, b.ben, at);
    await movePurchaseCredits(trx, { account: b.ben, purchase, reason: "purchase", credits, at });
  });
  return purchase;
}

const waiting = async () => Number((await sql<{ n: string }>`select count(*) as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`.execute(watch)).rows[0]!.n);
async function untilWaiting(n: number): Promise<void> {
  for (let tries = 0; (await waiting()) < n; tries++) {
    if (tries > 4000) throw new Error(`Expected ${n} calls to wait on a lock, and they didn't`);
    await new Promise((resolve) => setImmediate(resolve));
  }
}

describe("where the credits go", () => {
  test("K-04, K-03: they go back to the grant and the purchase they came from, as if the draft had cost 1 credit from the start", async () => {
    const b = await world();
    const purchase = await bought(b, 100);
    // 4 granted credits are left, so the draft's 6 take those and 2 bought ones.
    await appDb.transaction().execute((trx) => spendCredits(trx, { account: b.ben, price: START_CREDITS() - 4, at: api.clock.now() }));
    const job = await queuedArgument(services, b);
    expect(await lotsOf(b.ben)).toMatchObject({ granted: 0, purchases: [{ purchase, left: 100 - (PRICE - 4) }] });

    expect(await run(job)).toMatchObject({ status: "done" });

    expect(await movesOf(job)).toEqual(LESS);
    const lots = await lotsOf(b.ben);
    expect(lots).toMatchObject({ granted: 3, purchases: [{ purchase, left: 100 }], debt: 0 });
    // The new buyer's limit reads these spends: the draft's own took nothing in the end, and the second took one granted credit.
    expect(lots.spends.slice(-2)).toMatchObject([{ granted: 0, purchases: [], refunded: true }, { granted: 1, purchases: [], refunded: false }]);
    expect(await read.balance(b.ben)).toBe(103);
  });

  test("K-04: a balance that went below zero while the draft ran doesn't stop it, and the debt shrinks by what came back", async () => {
    const b = await world();
    const purchase = await bought(b, 100);
    const job = await queuedArgument(services, b);
    const result = await run(job, () =>
      appDb.transaction().execute(async (trx) => {
        await lockCredits(trx, b.ben, api.clock.now());
        await spendCredits(trx, { account: b.ben, price: 105, at: api.clock.now() });
        await movePurchaseCredits(trx, { account: b.ben, purchase, reason: "reversal", credits: 100, at: api.clock.now() });
      }),
    );
    expect(result).toMatchObject({ status: "done" });
    expect(await movesOf(job)).toEqual(LESS);
    expect(await read.balance(b.ben)).toBe(START_CREDITS() - 105 - 1);
  });

  test("K-04: a smaller price is charged once, must be smaller, and changes nothing when it is refused", async () => {
    const b = await world();
    const job = await queuedArgument(services, b);
    const [spend] = (await ledger(b.ben)).filter((row) => row.job_id === job);
    const less = (credits: number) => appDb.transaction().execute((trx) => chargeLess(trx, { spend: spend!.id, credits, note: "without_sources", job, at: api.clock.now() }));
    await expect(less(PRICE)).rejects.toThrow("must be less");
    await expect(less(0)).rejects.toThrow("above zero");
    expect(await movesOf(job)).toEqual([["spend", -PRICE]]);
    expect(await less(1)).toMatchObject({ balance: START_CREDITS() - 1 });
    await expect(less(1)).rejects.toThrow("already given back");
    expect(await movesOf(job)).toEqual(LESS);
  });
});

describe("what a person can read", () => {
  test("K-02, K-04, M-07: the job list and Download your data give its price and what it cost, and a draft that paid its price has only the price", async () => {
    const b = await world();
    const job = await queuedArgument(services, b);
    // The list the job route sends as it is (app.ts, /api/account/jobs).
    const jobs = () => jobsOf(services, b.ben, () => {});
    expect((await jobs()).running[0]).not.toHaveProperty("withoutSources");
    expect(await run(job)).toMatchObject({ status: "done" });

    const listed = await jobs();
    expect(listed.ended[0]).toMatchObject({ job, state: "done", endedReason: "nothing_found", price: PRICE, paid: 1, withoutSources: true });
    const data = (await api.get("/api/account/data", { as: b.ben })).body as { aiJobs: object[]; credits: { balance: number; rows: object[] } };
    expect(data.aiJobs).toEqual([expect.objectContaining({ job, state: "done", price: PRICE, paid: 1, draft: expect.objectContaining({ wording: PLAIN }) })]);
    expect(data.credits.rows.slice(0, 3)).toMatchObject([{ reason: "spend", amount: -1 }, { reason: "refund", amount: PRICE, note: "without_sources" }, { reason: "spend", amount: -PRICE }]);

    const stopped = await queuedArgument(services, b);
    await stopJob(services, stopped, b.ben);
    expect((await jobs()).ended.find((one) => one.job === stopped)).not.toHaveProperty("paid");
  });

  describe("the 50 cents of unpaid jobs a day", () => {
    const startTest = async (b: CheckBoard) => {
      const answer = await startJob(services, { kind: "test", board: b.board, person: b.ben }, () => {});
      return answer.status === "started" ? answer.status : answer.reason;
    };
    /** A draft that ended without sources and cost Steelman this much in all. */
    async function plainDraft(b: CheckBoard, costUsd: number, wording = PLAIN): Promise<void> {
      const job = await queuedArgument(services, b);
      expect(await run(job, undefined, costUsd - 0.003, wording)).toMatchObject({ status: "done", costUsd });
    }
    /** A job Ben stopped, whose run then cost this much. */
    async function stopped(b: CheckBoard, costUsd: number): Promise<void> {
      const answer = await startJob(services, { kind: "test", board: b.board, person: b.ben }, () => {});
      if (answer.status !== "started") throw new Error(`The start was refused: ${answer.reason}`);
      await stopJob(services, answer.job.job, b.ben);
      await recordLateCost(services, answer.job.job, costUsd);
    }

    test("K-04: the part of its cost that wasn't paid for counts, 5 sixths of a 6-credit draft that cost 1, beside the jobs that weren't paid for at all", async () => {
      const b = await world();
      await plainDraft(b, 0.48);
      // 40 cents of it count, so 9 cents more is still under the limit, and 2 more is over it.
      await stopped(b, 0.09);
      expect(await startTest(b)).toBe("started");
      await stopped(b, 0.02);
      expect(await startTest(b)).toBe("unpaid_limit");
      api.clock.advance(24 * 60 * 60_000);
      expect(await startTest(b)).toBe("started");
    });

    test("K-04: several such drafts in a day add up to it, and reach nobody else", async () => {
      const b = await world();
      await plainDraft(b, 0.33);
      expect(await startTest(b)).toBe("started");
      await plainDraft(b, 0.33, "A quiet desk matters most to students in the weeks before their exams.");
      expect(await startTest(b)).toBe("unpaid_limit");
      expect(await startTest(await world())).toBe("started");
    });

    test("K-04: a job that paid its whole price counts nothing, whatever it cost", async () => {
      const b = await world();
      const answer = await startJob(services, { kind: "test", board: b.board, person: b.ben }, () => {});
      if (answer.status !== "started") throw new Error("The start was refused");
      await claimJob(services, answer.job.job);
      expect(await finishJob(services, answer.job.job, { costUsd: 1, model: "fake" })).toEqual({ status: "done" });
      expect(await startTest(b)).toBe("started");
    });
  });
});

describe("races", () => {
  /** Runs the draft until its save waits on a lock the test holds, does `then`, and lets go. */
  async function atSave<T>(b: CheckBoard, job: string, lock: string, values: unknown[], then: () => Promise<T>): Promise<{ draft: RunResult; other: T }> {
    let draft: Promise<RunResult>;
    let other: Promise<T>;
    try {
      draft = run(job, async () => {
        await db.client.query("begin");
        await db.client.query(lock, values);
      });
      await untilWaiting(1);
      other = then();
      // Either it finishes while the save waits for the board, or it waits behind the save.
      await Promise.race([other, untilWaiting(2)]);
    } finally {
      await db.client.query("rollback");
    }
    return { draft: await draft!, other: await other! };
  }

  test("K-04, K-02: a Stop before the save has the job stops it, gives every credit back once, and posts nothing", async () => {
    const b = await world();
    const job = await queuedArgument(services, b);
    const { draft, other } = await atSave(b, job, "select take_change_number($1)", [b.board], () => stopJob(services, job, b.ben));
    expect([draft.status, other.status]).toEqual(["ended_meanwhile", "stopped"]);
    expect(await movesOf(job)).toEqual(ALL_BACK);
    expect(await read.balance(b.ben)).toBe(START_CREDITS());
    expect(await read.posted(b.board)).toEqual([]);
  });

  for (const [name, end] of [
    ["a Stop", (job: string, b: CheckBoard) => stopJob(services, job, b.ben)],
    ["a sweep", () => sweepJobs(services, {}, () => {})],
    ["a second delivery", (job: string) => run(job)],
  ] as const) {
    test(`K-04, K-02: ${name} once the save has the job finds it done, and the draft costs 1 credit`, async () => {
      const b = await world();
      const job = await queuedArgument(services, b);
      // The new argument waits for the option's row, after the save has taken the board and the job.
      const { draft } = await atSave(b, job, "select 1 from option where id = $1 for update", [b.yes], () => end(job, b) as Promise<unknown>);
      expect(draft).toMatchObject({ status: "done" });
      expect(await movesOf(job)).toEqual(LESS);
      expect(await read.balance(b.ben)).toBe(START_CREDITS() - 1);
      expect(await read.posted(b.board)).toHaveLength(1);
    });
  }

  test("K-04, M-07: Delete account during the draft gives the spend back once, before what is left is written off", async () => {
    const b = await world();
    const job = await queuedArgument(services, b);
    const username = (await db.client.query("select username from account where id = $1", [b.ben])).rows[0].username as string;
    const result = await run(job, () => deleteAccount(appDb, api.clock, b.ben, username));
    expect(result).toMatchObject({ status: "ended_meanwhile" });
    expect(await movesOf(job)).toEqual(ALL_BACK);
    expect(await read.balance(b.ben)).toBe(0);
    expect(await read.posted(b.board)).toEqual([]);
  });

  test("K-04, M-07: Delete account that meets the save waits for it, and the ledger still adds up to nothing", async () => {
    const b = await world();
    const job = await queuedArgument(services, b);
    const username = (await db.client.query("select username from account where id = $1", [b.ben])).rows[0].username as string;
    const { draft, other } = await atSave(b, job, "select 1 from option where id = $1 for update", [b.yes], () => deleteAccount(appDb, api.clock, b.ben, username));
    expect([draft.status, other]).toEqual(["done", "done"]);
    expect(await movesOf(job)).toEqual(LESS);
    expect(await read.balance(b.ben)).toBe(0);
    expect((await ledger(b.ben)).reduce((sum, row) => sum + row.amount, 0)).toBe(0);
  });
});
