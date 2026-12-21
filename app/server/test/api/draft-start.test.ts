import { afterEach, describe, expect, test } from "vitest";
import { createSeededIds } from "@steelman/shared/testing";
import { spendCredits } from "../../src/credits.ts";
import { hideWording } from "../../src/moderation.ts";
import { DAILY_CEILING_USD, DRAFTS_PER_HOUR, HOURLY_JOBS, claimJob } from "../../src/runner/jobs.ts";
import { addArgument, write } from "../support/board.ts";
import type { SeededBoard } from "../support/board.ts";
import { draftBoard, useDraftApi } from "../support/draft-start.ts";
import { useTestDatabase } from "../support/database.ts";
import { addSpace, addSpaceMember } from "../support/space.ts";

// Starting a wording draft (K-03, K-04, M4f-1; the M4f backlog's opening
// paragraphs). POST /api/boards/:board/arguments/:argument/drafts takes the
// asker's note, `{ focus }`, trimmed and at most 200 characters, and starts
// one draft of the row for 6 credits. Besides M4c's refusals (AI off, too
// few credits, the hourly limit, and the daily ceiling), it refuses a
// deleted argument, a row with no wording anyone can read, a draft of the
// same row by the same person already queued or running, and a sixth draft
// in an hour. Each refusal answers its own reason word and spends nothing.

const db = useTestDatabase({ migrated: true });
const api = useDraftApi(db, 7111);
const production = useDraftApi(db, 7115, "production");
const ids = createSeededIds(7113);
const MINUTE = 60_000;

const world = (credits = 12): Promise<SeededBoard> => draftBoard(db.client, api, ids, credits);
/** Ben asks for a draft of the row, with this note, unless another person, argument, or body is named. */
const ask = (b: SeededBoard, { as = b.ben, argument = b.argument, body = { focus: "" } as unknown } = {}) => api.draft(b.board, argument, body, as);

const balance = async (person: string): Promise<number> => (await db.client.query("select balance from credit_account where account_id = $1", [person])).rows[0]?.balance ?? 0;
const jobCount = async (person: string): Promise<number> => (await db.client.query("select count(*)::int as n from ai_job where asked_by = $1", [person])).rows[0].n;

/** The answer is this refusal, and Ben has the balance and the jobs he had before. */
async function refusedForNothing(b: SeededBoard, answer: { status: number; body: unknown }, status: number, body: object, before = { balance: 12, jobs: 0 }) {
  expect(answer).toEqual({ status, body: { status: "refused", ...body } });
  expect(await balance(b.ben)).toBe(before.balance);
  expect(await jobCount(b.ben)).toBe(before.jobs);
}

/** A job of Ben's written straight to the table, `minutesAgo` minutes ago, already stopped. */
async function pastJob(b: SeededBoard, kind: string, minutesAgo: number): Promise<void> {
  const at = new Date(api.clock.now().getTime() - minutesAgo * MINUTE);
  await db.client.query(
    "insert into ai_job (id, kind, board_id, argument_id, asked_by, price, price_version, cost_cap_usd, state, created_at, ended_at) values ($1, $2, $3, $4, $5, 1, 'v1', 0.01, 'stopped', $6, $6)",
    [ids.itemId(), kind, b.board, kind === "test" ? null : b.argument, b.ben, at],
  );
}

describe("starting a wording draft", () => {
  test("M4f-1, K-03, K-04: Ben asks for a draft of a row with a note, pays 6 credits, and the draft is queued for that argument with the note trimmed", async () => {
    const b = await world();
    const answer = await ask(b, { body: { focus: "  Make it shorter and plainer.  " } });
    expect(answer.status).toBe(200);
    expect(answer.body).toEqual({
      status: "started",
      balance: 6,
      job: expect.objectContaining({ kind: "wording_draft", board: b.board, argument: b.argument, revision: null, state: "queued", step: null, price: 6 }),
    });
    expect(answer.body.job).not.toHaveProperty("option");
    expect(answer.body.job).not.toHaveProperty("focus");
    expect(api.queued).toContain(answer.body.job.job);
    expect(await balance(b.ben)).toBe(6);
    const row = (await db.client.query("select argument_id, option_id, focus, version_id, rev, price, price_version from ai_job where id = $1", [answer.body.job.job])).rows[0];
    expect(row).toMatchObject({ argument_id: b.argument, option_id: null, focus: "Make it shorter and plainer.", version_id: null, rev: null, price: 6 });
    expect(row.price_version).toMatch(/wording-draft/);
  });

  test("M4f-1, K-03: an empty note, or none, is kept as no note", async () => {
    const b = await world(10);
    const empty = await ask(b, { body: { focus: "   " } });
    expect(empty.status).toBe(200);
    await api.call("POST", `/api/account/jobs/${empty.body.job.job}/stop`, b.ben);
    const none = await ask(b, { body: {} });
    expect(none.status).toBe(200);
    const notes = (await db.client.query("select focus from ai_job where id in ($1, $2)", [empty.body.job.job, none.body.job.job])).rows;
    expect(notes).toEqual([{ focus: null }, { focus: null }]);
  });

  test("M4f-1, K-03: a draft of an argument that was combined away is for the argument it went into", async () => {
    const b = await world();
    const gone = await write(db.client, b.board, async (seq) => {
      const made = await addArgument(db.client, ids, { board: b.board, option: b.yes, author: b.ana, seq, wording: "Sunday suits families." });
      await db.client.query("update argument set merged_into = $2, changed_seq = $3 where id = $1", [made.argument, b.argument, seq]);
      return made.argument;
    });
    const answer = await ask(b, { argument: gone });
    expect(answer.status).toBe(200);
    expect(answer.body.job.argument).toBe(b.argument);
  });

  test("M4f-1, K-03: another steelman's argument, a steelman that isn't there, or an ID that isn't one answers 404", async () => {
    const b = await world();
    const other = await world();
    expect(await ask(b, { argument: other.argument })).toEqual({ status: 404, body: { reason: "not_found" } });
    expect(await ask(b, { argument: "not-an-id" })).toEqual({ status: 404, body: { reason: "not_found" } });
    expect(await api.draft("nosuchboard1", b.argument, { focus: "" }, b.ben)).toEqual({ status: 404, body: { reason: "not_found" } });
    expect(await balance(b.ben)).toBe(12);
    expect(await jobCount(b.ben)).toBe(0);
  });

  test("M4f-1, K-03: a note over 200 characters, or a body that isn't a note, answers 400 and spends nothing", async () => {
    const b = await world();
    for (const body of [{ focus: "x".repeat(201) }, { focus: 7 }, { focus: "", extra: true }, ["Make it shorter."]]) {
      expect((await ask(b, { body })).status, JSON.stringify(body)).toBe(400);
    }
    expect(await balance(b.ben)).toBe(12);
    expect(await jobCount(b.ben)).toBe(0);
    // Exactly 200 characters, with spaces around them that the trim removes, is taken.
    expect((await ask(b, { body: { focus: ` ${"x".repeat(200)} ` } })).status).toBe(200);
  });

  test("M4f-1, K-03: in production the route takes a start, since record 007 names the draft's model", async () => {
    const b = await world();
    expect(await production.draft(b.board, b.argument, { focus: "" }, b.ben)).toMatchObject({ status: 200, body: { job: { kind: "wording_draft" } } });
    expect(await jobCount(b.ben)).toBe(1);
  });
});

/**
 * Stops every job still queued or running, as the person who asked, after each test (M4f-6), as the matrix file's
 * stopActive does. A queued draft counts toward the daily ceiling at its 54¢ cap, so drafts left queued by the tests
 * before would reach the ceiling across the file.
 */
async function stopActive(): Promise<void> {
  const active = (await db.client.query("select id, asked_by from ai_job where state in ('queued', 'running')")).rows;
  for (const { id, asked_by } of active) await api.call("POST", `/api/account/jobs/${id}/stop`, asked_by);
}

describe("each refusal answers its reason and spends nothing", () => {
  afterEach(stopActive);

  test("M4f-1, K-04: AI off for the steelman answers ai_off by the steelman", async () => {
    const b = await world();
    await db.client.query("update board set ai_on = false where id = $1", [b.board]);
    await refusedForNothing(b, await ask(b), 409, { reason: "ai_off", offBy: "steelman" });
  });

  for (const [name, switches] of [
    ["AI off for the space", { on: false, drafts: true }],
    ["the space's drafts off", { on: true, drafts: false }],
  ] as const) {
    test(`M4f-1, K-04: ${name} answers ai_off by the space`, async () => {
      const b = await world();
      const space = await addSpace(db.client, ids, b.ana);
      await addSpaceMember(db.client, space, b.ben, "member");
      await db.client.query("update space set ai_on = $2, ai_drafts = $3 where id = $1", [space, switches.on, switches.drafts]);
      await db.client.query("update board set space_id = $2 where id = $1", [b.board, space]);
      await refusedForNothing(b, await ask(b), 409, { reason: "ai_off", offBy: "space" });
    });
  }

  test("M4f-1, K-04: the space's checks off leaves drafts on", async () => {
    const b = await world();
    const space = await addSpace(db.client, ids, b.ana);
    await addSpaceMember(db.client, space, b.ben, "member");
    await db.client.query("update space set ai_on = true, ai_checks = false, ai_drafts = true where id = $1", [space]);
    await db.client.query("update board set space_id = $2 where id = $1", [b.board, space]);
    expect((await ask(b)).status).toBe(200);
  });

  test("M4f-1, K-04: the reader's own AI off answers ai_off by the reader", async () => {
    const b = await world();
    await db.client.query("update account set ai_on = false where id = $1", [b.ben]);
    await refusedForNothing(b, await ask(b), 409, { reason: "ai_off", offBy: "reader" });
  });

  test("M4f-1, K-04: too few credits answers short with the price and the balance", async () => {
    const b = await world();
    await api.db.transaction().execute((trx) => spendCredits(trx, { account: b.ben, price: 10, at: api.clock.now() }));
    await refusedForNothing(b, await ask(b), 409, { reason: "short", price: 6, balance: 2 }, { balance: 2, jobs: 0 });
  });

  test("M4f-1, K-03: a deleted argument answers argument_deleted", async () => {
    const b = await world();
    await write(db.client, b.board, (seq) => db.client.query("update argument set deleted_at = $2, changed_seq = $3 where id = $1", [b.argument, api.clock.now(), seq]));
    await refusedForNothing(b, await ask(b), 409, { reason: "argument_deleted" });
  });

  test("M4f-1, K-03: a row whose every wording is hidden or deleted answers no_wording, to its Owner too", async () => {
    const b = await world();
    const second = ids.itemId();
    await write(db.client, b.board, async (seq) => {
      await db.client.query("insert into version (id, board_id, argument_id, author_id, created_at, created_seq, current_rev, changed_seq) values ($1, $2, $3, $4, $5, $6, 1, $6)", [
        second,
        b.board,
        b.argument,
        b.ana,
        api.clock.now(),
        seq,
      ]);
      await db.client.query("insert into version_revision (version_id, board_id, rev, wording, context, why, created_by, created_at) values ($1, $2, 1, null, null, 'created', $3, $4)", [
        second,
        b.board,
        b.ana,
        api.clock.now(),
      ]);
      await db.client.query("update version set deleted_at = $2, changed_seq = $3 where id = $1", [second, api.clock.now(), seq]);
    });
    expect(await hideWording(api.services, b.board, b.ana, b.version, "spam")).toMatchObject({ status: "done" });
    await refusedForNothing(b, await ask(b), 409, { reason: "no_wording" });
    await api.grant(b.ana, 5);
    expect(await ask(b, { as: b.ana })).toEqual({ status: 409, body: { status: "refused", reason: "no_wording" } });
  });

  test("M4f-1, K-03, K-04: a draft of the same row by the same person, queued or running, answers already_drafting", async () => {
    const b = await world(17);
    const first = await ask(b);
    expect(first.status).toBe(200);
    await refusedForNothing(b, await ask(b), 409, { reason: "already_drafting" }, { balance: 11, jobs: 1 });
    expect(await claimJob(api.services, first.body.job.job)).toBe("claimed");
    await refusedForNothing(b, await ask(b), 409, { reason: "already_drafting" }, { balance: 11, jobs: 1 });
  });

  test("M4f-1, K-03: another person's draft of the row, or Ben's of another row, doesn't stop Ben's", async () => {
    const b = await world(20);
    await api.grant(b.ana, 10);
    expect((await ask(b, { as: b.ana })).status).toBe(200);
    expect((await ask(b, { argument: b.otherArgument })).status).toBe(200);
    expect((await ask(b)).status).toBe(200);
  });

  test("M4f-1, K-03: a draft that ended may be asked for again", async () => {
    const b = await world(10);
    const first = await ask(b);
    await api.call("POST", `/api/account/jobs/${first.body.job.job}/stop`, b.ben);
    expect((await ask(b)).status).toBe(200);
  });

  test("M4f-1, K-04: the sixth draft in an hour, with five stopped ones, answers draft_hourly_limit with the limit", async () => {
    expect(DRAFTS_PER_HOUR).toBe(5);
    const b = await world();
    for (let n = 0; n < DRAFTS_PER_HOUR; n++) await pastJob(b, "wording_draft", 30);
    await refusedForNothing(b, await ask(b), 429, { reason: "draft_hourly_limit", limit: DRAFTS_PER_HOUR }, { balance: 12, jobs: DRAFTS_PER_HOUR });
  });

  test("M4f-1, K-04: a draft started more than an hour ago, and other kinds of job, don't count toward the drafts' limit", async () => {
    const b = await world();
    for (let n = 0; n < DRAFTS_PER_HOUR - 1; n++) await pastJob(b, "wording_draft", 30);
    await pastJob(b, "wording_draft", 61);
    await pastJob(b, "test", 10);
    await pastJob(b, "check", 10);
    expect((await ask(b)).status).toBe(200);
  });

  test("M4f-1, K-04: the twenty-first job in an hour answers hourly_limit with the limit", async () => {
    const b = await world();
    for (let n = 0; n < HOURLY_JOBS; n++) await pastJob(b, "test", 30);
    await refusedForNothing(b, await ask(b), 429, { reason: "hourly_limit", limit: HOURLY_JOBS }, { balance: 12, jobs: HOURLY_JOBS });
  });

  test("M4f-1, K-04: the daily ceiling answers daily_ceiling", async () => {
    const b = await world();
    const spent = ids.itemId();
    await db.client.query(
      "insert into ai_job (id, kind, board_id, asked_by, price, price_version, cost_cap_usd, cost_usd, state, created_at, ended_at) values ($1, 'test', $2, $3, 1, 'v1', 0.01, $4, 'done', $5, $5)",
      [spent, b.board, b.ana, DAILY_CEILING_USD, api.clock.now()],
    );
    try {
      await refusedForNothing(b, await ask(b), 429, { reason: "daily_ceiling" });
    } finally {
      // The ceiling is the whole service's, so the day's dollars go back to what the other tests expect.
      await db.client.query("delete from ai_job where id = $1", [spent]);
    }
  });
});
