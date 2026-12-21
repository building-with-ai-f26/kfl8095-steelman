import { describe, expect, test } from "vitest";
import { createSeededIds } from "@steelman/shared/testing";
import { grantCredits } from "../../src/credits.ts";
import { HOURLY_JOBS, JOBS_AT_ONCE, QUEUED_TOO_LONG_MINUTES, claimJob, failJob, finishJob, startJob, stopJob } from "../../src/runner/jobs.ts";
import type { JobKind } from "../../src/runner/prices.ts";
import { addMember } from "../support/board.ts";
import { useCheckApi } from "../support/check-start.ts";
import { useDraftApi } from "../support/draft-start.ts";
import { useTestDatabase } from "../support/database.ts";
import { checkBoard } from "../runner/check-world.ts";
import type { CheckBoard } from "../runner/check-world.ts";

// The most AI jobs one person may have at once (K-04, K-02, K-03; the
// builder's decision of December 21). A start of any kind is refused with
// `running_limit` while the person already has 3 jobs queued or running, on
// any steelman, and nothing is spent, written, or queued. A job that ends
// for any reason frees its place at once. Another person's jobs never count.

const db = useTestDatabase({ migrated: true });
const checks = useCheckApi(db, 9811);
const drafts = useDraftApi(db, 9821);
const ids = createSeededIds(9831);
const MINUTE = 60_000;
const REFUSED = { status: "refused", reason: "running_limit", limit: 3 };

/** A steelman with AI on, whose wording has a link a check can read, where Ben has 5 credits and `more`. */
async function world(more = 95): Promise<CheckBoard> {
  const b = await checkBoard(db.client, checks.db, ids, drafts.clock, ["https://news.example/story-1"]);
  await grant(b.ben, more);
  return b;
}
const grant = (account: string, amount: number) => checks.db.transaction().execute((trx) => grantCredits(trx, { account, amount, causedBy: null, at: drafts.clock.now() }));
const balance = async (person: string): Promise<number> => (await db.client.query("select balance from credit_account where account_id = $1", [person])).rows[0]?.balance ?? 0;
const jobCount = async (person: string): Promise<number> => (await db.client.query("select count(*)::int as n from ai_job where asked_by = $1", [person])).rows[0].n;
const ledgerRows = async (person: string): Promise<number> => (await db.client.query("select count(*)::int as n from credit_ledger where account_id = $1", [person])).rows[0].n;

const start = (b: CheckBoard, person: string) => startJob(drafts.services, { kind: "test", board: b.board, person }, () => {});
async function started(b: CheckBoard, person: string): Promise<string> {
  const answer = await start(b, person);
  if (answer.status !== "started") throw new Error(`The start was refused: ${JSON.stringify(answer)}`);
  return answer.job.job;
}
/** Starts as many jobs as one person may have at once. */
async function full(b: CheckBoard, person: string): Promise<string[]> {
  const jobs: string[] = [];
  for (let n = 0; n < JOBS_AT_ONCE; n++) jobs.push(await started(b, person));
  return jobs;
}

describe("the limit on one person's jobs at once", () => {
  test("K-04: the limit is 3, and the third start is taken", async () => {
    expect(JOBS_AT_ONCE).toBe(3);
    const b = await world();
    expect(await full(b, b.ben)).toHaveLength(3);
    expect(await balance(b.ben)).toBe(97);
  });

  const kinds: [string, (b: CheckBoard) => Promise<{ status: number; body: unknown }>][] = [
    ["a check", (b) => checks.check(b.board, b.version, 1, b.ben)],
    ["a wording draft", (b) => drafts.draft(b.board, b.argument, { focus: "" }, b.ben)],
    ["a wording draft without sources", (b) => drafts.draft(b.board, b.argument, { focus: "", research: false }, b.ben)],
    ["an argument draft", (b) => drafts.sideDraft(b.board, b.yes, { focus: "" }, b.ben)],
    ["an argument draft without sources", (b) => drafts.sideDraft(b.board, b.yes, { focus: "", research: false }, b.ben)],
    ["a test job", (b) => drafts.call("POST", `/api/boards/${b.board}/test-jobs`, b.ben)],
  ];
  for (const [name, ask] of kinds) {
    test(`K-04, K-02, K-03: a fourth start is refused when it is ${name}, with 429 and the limit, and nothing is spent, written, or queued`, async () => {
      const b = await world();
      await full(b, b.ben);
      const before = { balance: await balance(b.ben), jobs: await jobCount(b.ben), ledger: await ledgerRows(b.ben), queued: checks.queued.length + drafts.queued.length };

      expect(await ask(b)).toEqual({ status: 429, body: REFUSED });

      expect({ balance: await balance(b.ben), jobs: await jobCount(b.ben), ledger: await ledgerRows(b.ben), queued: checks.queued.length + drafts.queued.length }).toEqual(before);
    });
  }

  test("K-04, K-03: jobs of every kind count together, on every steelman, whether queued or running", async () => {
    const one = await world();
    const two = await world();
    await addMember(db.client, two.board, one.ben, "contributor");
    expect((await checks.check(one.board, one.version, 1, one.ben)).status).toBe(200);
    const draft = await drafts.draft(two.board, two.argument, { focus: "" }, one.ben);
    expect(draft.status).toBe(200);
    await claimJob(drafts.services, draft.body.job.job);
    expect((await drafts.sideDraft(two.board, two.yes, { focus: "" }, one.ben)).status).toBe(200);

    expect(await start(one, one.ben)).toEqual(REFUSED);
    expect(await start(two, one.ben)).toEqual(REFUSED);
  });

  test("K-04: another person on the same steelman may still start a job", async () => {
    const b = await world();
    await grant(b.ana, 5);
    await full(b, b.ben);
    expect((await start(b, b.ana)).status).toBe("started");
  });

  const endings: [string, (job: string, b: CheckBoard) => Promise<unknown>][] = [
    ["finishes", async (job) => (await claimJob(drafts.services, job), finishJob(drafts.services, job, { costUsd: 0, model: "fake" }))],
    ["fails, and its credits come back", async (job) => (await claimJob(drafts.services, job), failJob(drafts.services, job, "failed"))],
    ["is stopped by its person", (job, b) => stopJob(drafts.services, job, b.ben)],
    ["is refused by the queue", (job) => failJob(drafts.services, job, "queue")],
  ];
  for (const [name, end] of endings) {
    test(`K-04: a job that ${name} frees its place at once`, async () => {
      const b = await world();
      const [first] = await full(b, b.ben);
      expect(await start(b, b.ben)).toEqual(REFUSED);
      await end(first!, b);
      expect((await start(b, b.ben)).status).toBe("started");
      expect(await start(b, b.ben)).toEqual(REFUSED);
    });
  }

  test("K-04: jobs that waited in the queue too long are swept by the person's next start, so they never hold its place", async () => {
    const b = await world();
    await full(b, b.ben);
    drafts.clock.advance((QUEUED_TOO_LONG_MINUTES + 1) * MINUTE);
    expect((await start(b, b.ben)).status).toBe("started");
    expect(await balance(b.ben)).toBe(99);
  });

  test("K-04: a person past the hourly limit too hears the hourly limit, since a job that finishes wouldn't help them", async () => {
    const b = await world();
    await full(b, b.ben);
    for (let n = JOBS_AT_ONCE; n < HOURLY_JOBS; n++) {
      await db.client.query(
        "insert into ai_job (id, kind, board_id, asked_by, price, price_version, cost_cap_usd, cost_usd, state, created_at, ended_at) values ($1, $2, $3, $4, 1, 'v1', 0.01, 0, 'stopped', $5, $5)",
        [ids.itemId(), "test" satisfies JobKind, b.board, b.ben, drafts.clock.now()],
      );
    }
    expect(await start(b, b.ben)).toEqual({ status: "refused", reason: "hourly_limit", limit: HOURLY_JOBS });
  });
});
