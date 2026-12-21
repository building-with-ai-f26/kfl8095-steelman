import { afterEach, describe, expect, test } from "vitest";
import { createSeededIds } from "@steelman/shared/testing";
import { spendCredits } from "../../src/credits.ts";
import { DAILY_CEILING_USD, DRAFTS_PER_HOUR, HOURLY_JOBS, claimJob } from "../../src/runner/jobs.ts";
import { priceOf } from "../../src/runner/prices.ts";
import { addAccount, addMember, seedBoard, write } from "../support/board.ts";
import type { SeededBoard } from "../support/board.ts";
import { draftBoard, useDraftApi } from "../support/draft-start.ts";
import { useTestDatabase } from "../support/database.ts";
import { addSpace, addSpaceMember } from "../support/space.ts";

// Who may ask AI for a draft (K-03, K-04, M4f-1; the M4f backlog's "Who may
// ask"): the rule book's existing `add` action, a Contributor's and every
// role above, never on a closed steelman. Each of the seven personas asks
// through POST /api/boards/:board/arguments/:argument/drafts, on an open
// steelman and on a closed one. A person who may not ask spends nothing, and
// no job is written for them.

const db = useTestDatabase({ migrated: true });
const api = useDraftApi(db, 7101);
const production = useDraftApi(db, 7105, "production");
const ids = createSeededIds(7103);

const PERSONAS = ["owner", "editor", "contributor", "voter", "viewer", "signed out", "non-member"] as const;
type Persona = (typeof PERSONAS)[number];

/** An invited-only steelman with AI on, one of each persona, and 5 credits for each who is signed in. */
async function cast() {
  const b = await seedBoard(db.client, ids);
  await db.client.query("update board set general_access = 'invited', ai_on = true where id = $1", [b.board]);
  const person = { owner: b.ana, contributor: b.ben, "signed out": undefined } as Record<Persona, string | undefined>;
  for (const [persona, name] of [["editor", "eve"], ["voter", "vic"], ["viewer", "val"]] as const) {
    person[persona] = await addAccount(db.client, ids, name, { confirmed: true });
    await addMember(db.client, b.board, person[persona]!, persona);
  }
  person["non-member"] = await addAccount(db.client, ids, "sam", { confirmed: true });
  for (const persona of PERSONAS) {
    const account = person[persona];
    if (account) await api.grant(account, 5);
  }
  return { b, person };
}

const balance = async (person: string): Promise<number> => (await db.client.query("select balance from credit_account where account_id = $1", [person])).rows[0]?.balance ?? 0;
const jobsOf = async (person: string): Promise<number> => (await db.client.query("select count(*)::int as n from ai_job where asked_by = $1", [person])).rows[0].n;

const OPEN: Record<Persona, { status: number; reason?: string }> = {
  owner: { status: 200 },
  editor: { status: 200 },
  contributor: { status: 200 },
  voter: { status: 403, reason: "not_allowed" },
  viewer: { status: 403, reason: "not_allowed" },
  "signed out": { status: 401, reason: "signed_out" },
  "non-member": { status: 403, reason: "no_access" },
};
const CLOSED: Record<Persona, { status: number; reason: string }> = {
  owner: { status: 409, reason: "board_closed" },
  editor: { status: 409, reason: "board_closed" },
  contributor: { status: 409, reason: "board_closed" },
  voter: { status: 403, reason: "not_allowed" },
  viewer: { status: 403, reason: "not_allowed" },
  "signed out": { status: 401, reason: "signed_out" },
  "non-member": { status: 403, reason: "no_access" },
};

describe("who may ask for a wording draft", () => {
  test("M4f-1, K-03, K-04: on an open steelman, a Contributor and every role above start a draft for 6 credits, and the others are refused and spend nothing", async () => {
    const { b, person } = await cast();
    // 7 credits more than cast's 5, so a draft of 6 credits leaves 6 (M4f-6).
    for (const persona of PERSONAS) if (person[persona]) await api.grant(person[persona]!, 7);
    for (const persona of PERSONAS) {
      const account = person[persona];
      const answer = await api.draft(b.board, b.argument, { focus: "" }, account);
      const expected = OPEN[persona];
      expect(answer.status, persona).toBe(expected.status);
      if (expected.status === 200) {
        expect(answer.body, persona).toMatchObject({ status: "started", balance: 6, job: { kind: "wording_draft", board: b.board, argument: b.argument, revision: null, state: "queued", price: 6 } });
        expect(answer.body.job, persona).not.toHaveProperty("option");
        expect(api.queued, persona).toContain(answer.body.job.job);
        // Stopped at once, so the next persona's start isn't the same thing twice.
        expect((await api.call("POST", `/api/account/jobs/${answer.body.job.job}/stop`, account)).body, persona).toEqual({ status: "stopped" });
        expect(await balance(account!), persona).toBe(12);
      } else {
        expect(answer.body, persona).toEqual({ status: "refused", reason: expected.reason });
        if (account) {
          expect(await balance(account), persona).toBe(12);
          expect(await jobsOf(account), persona).toBe(0);
        }
      }
    }
  });

  test("M4f-1, K-03: on a closed steelman nobody may ask for a draft, and nobody spends anything", async () => {
    const { b, person } = await cast();
    await db.client.query("update board set closed_at = $2 where id = $1", [b.board, api.clock.now()]);
    for (const persona of PERSONAS) {
      const account = person[persona];
      expect(await api.draft(b.board, b.argument, { focus: "" }, account), persona).toEqual({ status: CLOSED[persona].status, body: { status: "refused", reason: CLOSED[persona].reason } });
      if (account) {
        expect(await balance(account), persona).toBe(5);
        expect(await jobsOf(account), persona).toBe(0);
      }
    }
  });
});

// The side's draft (K-03, K-04, M4g-1; the M4g backlog's "Who may ask, and
// the limits"): POST /api/boards/:board/options/:option/drafts, with the same
// roles and refusals as a row's draft, for 6 credits. It refuses an option
// that isn't on the steelman (404) or is deleted (option_deleted), and a
// running draft of the same person for the same side (already_drafting).
// Wording drafts and argument drafts count together toward the 5 an hour.

const SIDE_PRICE = 6;

/**
 * Stops every job still queued or running, as the person who asked, after each of the side's tests. A queued job counts
 * toward the daily ceiling at its cap, and an argument draft's cap is 54¢, so jobs left queued would add up to the
 * ceiling across the file's tests.
 */
async function stopActive(): Promise<void> {
  const active = (await db.client.query("select id, asked_by from ai_job where state in ('queued', 'running')")).rows;
  for (const { id, asked_by } of active) await api.call("POST", `/api/account/jobs/${id}/stop`, asked_by);
}

describe("who may ask for a side's argument draft", () => {
  afterEach(stopActive);

  test("M4g-1, K-03, K-04: on an open steelman, a Contributor and every role above start a side's draft for 6 credits, and the others are refused and spend nothing", async () => {
    const { b, person } = await cast();
    for (const persona of PERSONAS) {
      const account = person[persona];
      if (account) await api.grant(account, SIDE_PRICE);
      const answer = await api.sideDraft(b.board, b.yes, { focus: "" }, account);
      const expected = OPEN[persona];
      expect(answer.status, persona).toBe(expected.status);
      if (expected.status === 200) {
        expect(answer.body, persona).toMatchObject({ status: "started", balance: 5, job: { kind: "argument_draft", board: b.board, option: b.yes, revision: null, state: "queued", price: SIDE_PRICE } });
        expect(answer.body.job, persona).not.toHaveProperty("argument");
        expect(api.queued, persona).toContain(answer.body.job.job);
        expect((await api.call("POST", `/api/account/jobs/${answer.body.job.job}/stop`, account)).body, persona).toEqual({ status: "stopped" });
        expect(await balance(account!), persona).toBe(5 + SIDE_PRICE);
      } else {
        expect(answer.body, persona).toEqual({ status: "refused", reason: expected.reason });
        if (account) {
          expect(await balance(account), persona).toBe(5 + SIDE_PRICE);
          expect(await jobsOf(account), persona).toBe(0);
        }
      }
    }
  });

  test("M4g-1, K-03: on a closed steelman nobody may ask for a side's draft, and nobody spends anything", async () => {
    const { b, person } = await cast();
    await db.client.query("update board set closed_at = $2 where id = $1", [b.board, api.clock.now()]);
    for (const persona of PERSONAS) {
      const account = person[persona];
      if (account) await api.grant(account, SIDE_PRICE);
      expect(await api.sideDraft(b.board, b.yes, { focus: "" }, account), persona).toEqual({ status: CLOSED[persona].status, body: { status: "refused", reason: CLOSED[persona].reason } });
      if (account) {
        expect(await balance(account), persona).toBe(5 + SIDE_PRICE);
        expect(await jobsOf(account), persona).toBe(0);
      }
    }
  });
});

const MINUTE = 60_000;
/** A steelman with AI on, where Ben, a Contributor, has 15 granted credits unless named. */
const sideWorld = (credits = 15): Promise<SeededBoard> => draftBoard(db.client, api, ids, credits);
/** Ben asks for a draft at the bottom of the Yes side, with an empty note, unless another person, option, or body is named. */
const askSide = (b: SeededBoard, { as = b.ben, option = b.yes, body = { focus: "" } as unknown } = {}) => api.sideDraft(b.board, option, body, as);

/** The answer is this refusal, and Ben has the balance and the jobs he had before. */
async function sideRefused(b: SeededBoard, answer: { status: number; body: unknown }, status: number, body: object, before = { balance: 15, jobs: 0 }) {
  expect(answer).toEqual({ status, body: { status: "refused", ...body } });
  expect(await balance(b.ben)).toBe(before.balance);
  expect(await jobsOf(b.ben)).toBe(before.jobs);
}

/** A job of Ben's written straight to the table, `minutesAgo` minutes ago, already stopped, for the row or the side its kind is for. */
async function pastJob(b: SeededBoard, kind: string, minutesAgo: number): Promise<void> {
  const at = new Date(api.clock.now().getTime() - minutesAgo * MINUTE);
  await db.client.query(
    "insert into ai_job (id, kind, board_id, argument_id, option_id, asked_by, price, price_version, cost_cap_usd, state, created_at, ended_at) values ($1, $2, $3, $4, $5, $6, 1, 'v1', 0.01, 'stopped', $7, $7)",
    [ids.itemId(), kind, b.board, kind === "wording_draft" ? b.argument : null, kind === "argument_draft" ? b.yes : null, b.ben, at],
  );
}

describe("starting a side's argument draft", () => {
  afterEach(stopActive);

  test("M4g-1, K-03, K-04: Ben asks for a side's draft with a note, pays 6 credits, and the draft is queued for that option with the note trimmed", async () => {
    const b = await sideWorld();
    const answer = await askSide(b, { body: { focus: "  Look into what families say.  " } });
    expect(answer.status).toBe(200);
    expect(answer.body).toEqual({
      status: "started",
      balance: 9,
      job: expect.objectContaining({ kind: "argument_draft", board: b.board, option: b.yes, revision: null, state: "queued", step: null, price: SIDE_PRICE }),
    });
    expect(answer.body.job).not.toHaveProperty("argument");
    expect(answer.body.job).not.toHaveProperty("focus");
    const row = (await db.client.query("select argument_id, option_id, focus, version_id, rev, price, price_version, cost_cap_usd from ai_job where id = $1", [answer.body.job.job])).rows[0];
    expect(row).toMatchObject({ argument_id: null, option_id: b.yes, focus: "Look into what families say.", version_id: null, rev: null, price: SIDE_PRICE });
    expect(Number(row.cost_cap_usd)).toBe(0.54);
  });

  test("M4g-1, K-03: a deleted option answers option_deleted, and another steelman's option, or an ID that isn't one, answers 404", async () => {
    const b = await sideWorld();
    const other = await sideWorld();
    expect(await askSide(b, { option: other.yes })).toEqual({ status: 404, body: { reason: "not_found" } });
    expect(await askSide(b, { option: "not-an-id" })).toEqual({ status: 404, body: { reason: "not_found" } });
    expect(await api.sideDraft("nosuchboard1", b.yes, { focus: "" }, b.ben)).toEqual({ status: 404, body: { reason: "not_found" } });
    await write(db.client, b.board, (seq) => db.client.query("update option set deleted_at = $2, changed_seq = $3 where id = $1", [b.yes, api.clock.now(), seq]));
    await sideRefused(b, await askSide(b), 409, { reason: "option_deleted" });
  });

  test("M4g-1, K-03: a note over 200 characters, or a body that isn't a note, answers 400 and spends nothing", async () => {
    const b = await sideWorld();
    for (const body of [{ focus: "x".repeat(201) }, { focus: 7 }, { focus: "", extra: true }, ["Look into costs."]]) {
      expect((await askSide(b, { body })).status, JSON.stringify(body)).toBe(400);
    }
    expect(await balance(b.ben)).toBe(15);
    expect(await jobsOf(b.ben)).toBe(0);
  });

  test("M4g-1, K-03: in production the route takes a start, since record 007 names the draft's model", async () => {
    const b = await sideWorld();
    expect(await production.sideDraft(b.board, b.yes, { focus: "" }, b.ben)).toMatchObject({ status: 200, body: { job: { kind: "argument_draft" } } });
    expect(await jobsOf(b.ben)).toBe(1);
  });
});

describe("each refusal of a side's draft answers its reason and spends nothing", () => {
  afterEach(stopActive);

  test("M4g-1, K-04: AI off for the steelman answers ai_off by the steelman", async () => {
    const b = await sideWorld();
    await db.client.query("update board set ai_on = false where id = $1", [b.board]);
    await sideRefused(b, await askSide(b), 409, { reason: "ai_off", offBy: "steelman" });
  });

  for (const [name, switches] of [
    ["AI off for the space", { on: false, drafts: true }],
    ["the space's drafts off", { on: true, drafts: false }],
  ] as const) {
    test(`M4g-1, K-04: ${name} answers ai_off by the space`, async () => {
      const b = await sideWorld();
      const space = await addSpace(db.client, ids, b.ana);
      await addSpaceMember(db.client, space, b.ben, "member");
      await db.client.query("update space set ai_on = $2, ai_drafts = $3 where id = $1", [space, switches.on, switches.drafts]);
      await db.client.query("update board set space_id = $2 where id = $1", [b.board, space]);
      await sideRefused(b, await askSide(b), 409, { reason: "ai_off", offBy: "space" });
    });
  }

  test("M4g-1, K-04: the reader's own AI off answers ai_off by the reader", async () => {
    const b = await sideWorld();
    await db.client.query("update account set ai_on = false where id = $1", [b.ben]);
    await sideRefused(b, await askSide(b), 409, { reason: "ai_off", offBy: "reader" });
  });

  test("M4g-1, K-04: too few credits answers short with the price and the balance", async () => {
    const b = await sideWorld();
    await api.db.transaction().execute((trx) => spendCredits(trx, { account: b.ben, price: 10, at: api.clock.now() }));
    await sideRefused(b, await askSide(b), 409, { reason: "short", price: SIDE_PRICE, balance: 5 }, { balance: 5, jobs: 0 });
  });

  test("M4g-1, K-03, K-04: a draft of the same side by the same person, queued or running, answers already_drafting", async () => {
    const b = await sideWorld(30);
    const first = await askSide(b);
    expect(first.status).toBe(200);
    await sideRefused(b, await askSide(b), 409, { reason: "already_drafting" }, { balance: 24, jobs: 1 });
    expect(await claimJob(api.services, first.body.job.job)).toBe("claimed");
    await sideRefused(b, await askSide(b), 409, { reason: "already_drafting" }, { balance: 24, jobs: 1 });
  });

  test("M4g-1, K-03: another person's draft of the side, Ben's of the other side, and Ben's wording draft of a row on the side don't stop Ben's", async () => {
    const b = await sideWorld(40);
    await api.grant(b.ana, SIDE_PRICE);
    expect((await askSide(b, { as: b.ana })).status).toBe(200);
    expect((await askSide(b, { option: b.no })).status).toBe(200);
    expect((await api.draft(b.board, b.argument, { focus: "" }, b.ben)).status).toBe(200);
    expect((await askSide(b)).status).toBe(200);
  });

  test("M4g-1, K-03: a side's draft that ended may be asked for again", async () => {
    const b = await sideWorld(30);
    const first = await askSide(b);
    await api.call("POST", `/api/account/jobs/${first.body.job.job}/stop`, b.ben);
    expect((await askSide(b)).status).toBe(200);
  });

  test("M4g-1, K-04: wording drafts and argument drafts count together, so a sixth draft of either kind in an hour answers draft_hourly_limit", async () => {
    expect(DRAFTS_PER_HOUR).toBe(5);
    const b = await sideWorld();
    for (let n = 0; n < 3; n++) await pastJob(b, "wording_draft", 30);
    for (let n = 0; n < 2; n++) await pastJob(b, "argument_draft", 30);
    await sideRefused(b, await askSide(b), 429, { reason: "draft_hourly_limit", limit: DRAFTS_PER_HOUR }, { balance: 15, jobs: DRAFTS_PER_HOUR });
    await sideRefused(b, await api.draft(b.board, b.argument, { focus: "" }, b.ben), 429, { reason: "draft_hourly_limit", limit: DRAFTS_PER_HOUR }, { balance: 15, jobs: DRAFTS_PER_HOUR });
  });

  test("M4g-1, K-04: the twenty-first job in an hour answers hourly_limit with the limit", async () => {
    const b = await sideWorld();
    for (let n = 0; n < HOURLY_JOBS; n++) await pastJob(b, "test", 30);
    await sideRefused(b, await askSide(b), 429, { reason: "hourly_limit", limit: HOURLY_JOBS }, { balance: 15, jobs: HOURLY_JOBS });
  });

  test("M4g-1, K-04: the daily ceiling answers daily_ceiling", async () => {
    const b = await sideWorld();
    const spent = ids.itemId();
    await db.client.query(
      "insert into ai_job (id, kind, board_id, asked_by, price, price_version, cost_cap_usd, cost_usd, state, created_at, ended_at) values ($1, 'test', $2, $3, 1, 'v1', 0.01, $4, 'done', $5, $5)",
      [spent, b.board, b.ana, DAILY_CEILING_USD, api.clock.now()],
    );
    try {
      await sideRefused(b, await askSide(b), 429, { reason: "daily_ceiling" });
    } finally {
      // The ceiling is the whole service's, so the day's dollars go back to what the other tests expect.
      await db.client.query("delete from ai_job where id = $1", [spent]);
    }
  });
});

// The draft without sources (K-03, K-04, M4g-7; the M4g backlog's M4g-7 row):
// the same two routes take `{ focus, research }`. `research: false` starts the
// 1-credit kind, and a body without the field starts the researched kind, as
// before. The roles and the refusals are the same, and the limit of 5 drafts
// an hour and one running draft for a row or a side count both kinds.

describe("a draft without sources", () => {
  afterEach(stopActive);

  const KINDS = [
    ["wording_sketch", (b: SeededBoard, as: string | undefined, body: unknown) => api.draft(b.board, b.argument, body, as), { argument: true }],
    ["argument_sketch", (b: SeededBoard, as: string | undefined, body: unknown) => api.sideDraft(b.board, b.yes, body, as), { option: true }],
  ] as const;

  for (const [kind, ask] of KINDS) {
    test(`M4g-7, K-03, K-04: on an open steelman, a Contributor and every role above start a ${kind} for 1 credit with research false, and the others are refused`, async () => {
      const { b, person } = await cast();
      for (const persona of PERSONAS) {
        const account = person[persona];
        const answer = await ask(b, account, { focus: "", research: false });
        const expected = OPEN[persona];
        expect(answer.status, persona).toBe(expected.status);
        if (expected.status === 200) {
          expect(answer.body, persona).toMatchObject({ status: "started", balance: 4, job: { kind, price: 1, state: "queued" } });
          expect((await api.call("POST", `/api/account/jobs/${answer.body.job.job}/stop`, account)).body, persona).toEqual({ status: "stopped" });
        } else {
          expect(answer.body, persona).toEqual({ status: "refused", reason: expected.reason });
          if (account) expect(await jobsOf(account), persona).toBe(0);
        }
      }
    });
  }

  test("M4g-7, K-03: research true, or no research field, starts the researched kind", async () => {
    const b = await sideWorld(40);
    expect((await askSide(b, { body: { focus: "", research: true } })).body.job).toMatchObject({ kind: "argument_draft" });
    expect((await api.draft(b.board, b.argument, { focus: "" }, b.ben)).body.job).toMatchObject({ kind: "wording_draft" });
  });

  test("M4g-7, K-03: research that isn't true or false answers 400", async () => {
    const b = await sideWorld();
    expect((await askSide(b, { body: { focus: "", research: "no" } })).status).toBe(400);
    expect(await jobsOf(b.ben)).toBe(0);
  });

  test("M4g-7, K-04: a running sketch of a side stops a researched draft of it, and the other way round", async () => {
    const b = await sideWorld(30);
    expect((await askSide(b, { body: { focus: "", research: false } })).status).toBe(200);
    const afterSketch = 30 - priceOf("argument_sketch").credits;
    await sideRefused(b, await askSide(b), 409, { reason: "already_drafting" }, { balance: afterSketch, jobs: 1 });
    expect((await api.draft(b.board, b.argument, { focus: "" }, b.ben)).status).toBe(200);
    await sideRefused(b, await api.draft(b.board, b.argument, { focus: "", research: false }, b.ben), 409, { reason: "already_drafting" }, { balance: afterSketch - priceOf("wording_draft").credits, jobs: 2 });
  });

  test("M4g-7, K-04: the hourly limit counts both kinds of draft together with the sketches", async () => {
    const b = await sideWorld();
    for (let n = 0; n < 2; n++) await pastJob(b, "wording_sketch", 30);
    for (let n = 0; n < 2; n++) await pastJob(b, "argument_sketch", 30);
    await pastJob(b, "argument_draft", 30);
    await sideRefused(b, await askSide(b, { body: { focus: "", research: false } }), 429, { reason: "draft_hourly_limit", limit: DRAFTS_PER_HOUR }, { balance: 15, jobs: DRAFTS_PER_HOUR });
    await sideRefused(b, await askSide(b), 429, { reason: "draft_hourly_limit", limit: DRAFTS_PER_HOUR }, { balance: 15, jobs: DRAFTS_PER_HOUR });
  });
});
