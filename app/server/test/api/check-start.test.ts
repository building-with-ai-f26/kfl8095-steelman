import { describe, expect, test } from "vitest";
import { createSeededIds } from "@steelman/shared/testing";
import { grantCredits, lockCredits, movePurchaseCredits, spendCredits } from "../../src/credits.ts";
import { hideWording } from "../../src/moderation.ts";
import { checkRunner } from "../../src/runner/check.ts";
import type { RecordedAnswer } from "../../src/runner/fake-answers.ts";
import { fakeGateway } from "../../src/runner/gateway.ts";
import { DAILY_CEILING_USD, HOURLY_JOBS, NEW_BUYER_DAILY_CREDITS, NEW_BUYER_DAYS, claimJob } from "../../src/runner/jobs.ts";
import type { ReaderAnswer } from "../../src/runner/reader.ts";
import { runJob } from "../../src/runner/run.ts";
import { editWording } from "../../src/writing.ts";
import { write } from "../support/board.ts";
import { useCheckApi } from "../support/check-start.ts";
import { useTestDatabase } from "../support/database.ts";
import { addSpace, addSpaceMember } from "../support/space.ts";
import { checkBoard, noSleep, notRead, readPage, readers, said, savedPages } from "../runner/check-world.ts";
import type { CheckBoard, Cited } from "../runner/check-world.ts";

// Starting an evidence check (K-02, K-04, M4e-6; plans/ai-buildout.md §4,
// "Credits, step by step", and the M4e backlog's choices). POST
// /api/boards/:board/versions/:version/checks takes the revision the reader
// saw and starts one check of it for 1 credit. Besides M4c's refusals (AI
// off, too few credits, the hourly limit, and the daily ceiling), it refuses
// an old revision, a deleted or hidden wording, a wording with no source AI
// can read, a wording whose check is already queued or running, a wording
// whose check is current and has a verdict, and a new buyer past the first
// week's limit. Each refusal answers its own reason word and spends
// nothing. A check that failed or is out of date may be asked for again, and
// one that gave no verdict only when that can help (check-again.test.ts).

const db = useTestDatabase({ migrated: true });
const api = useCheckApi(db, 6611);
const ids = createSeededIds(6613);
const read = readers(db);
const DAY = 24 * 60 * 60_000;

const link = (n: number) => `https://news.example/story-${n}`;

/** A steelman with AI on whose wording cites these sources, with 5 granted credits for Ben, a Contributor. */
const world = (cited: Cited[] = [link(1)]): Promise<CheckBoard> => checkBoard(db.client, api.db, ids, api.clock, cited);
/** Asks for a check of the wording's revision `rev`, as Ben unless another is named. */
const ask = (b: CheckBoard, { rev = 1 as unknown, as = b.ben, version = b.version } = {}) => api.check(b.board, version, rev, as);
const jobCount = async (person: string): Promise<number> => (await db.client.query("select count(*)::int as n from ai_job where asked_by = $1", [person])).rows[0].n;
const grant = (account: string, amount: number) => api.db.transaction().execute((trx) => grantCredits(trx, { account, amount, causedBy: null, at: api.clock.now() }));

/** The answer is this refusal, and Ben has the balance and the jobs he had before. */
async function refusedForNothing(b: CheckBoard, answer: { status: number; body: unknown }, status: number, body: object, before = { balance: 5, jobs: 0 }) {
  expect(answer).toEqual({ status, body: { status: "refused", ...body } });
  expect(await read.balance(b.ben)).toBe(before.balance);
  expect(await jobCount(b.ben)).toBe(before.jobs);
}

/** Ben asks for a check, and the runner runs it with these recorded answers and pages: every link read, unless pages are named. */
async function checked(b: CheckBoard, answers: RecordedAnswer[], pages?: Record<string, ReaderAnswer>): Promise<string> {
  const started = await ask(b);
  expect(started.status).toBe(200);
  const job = started.body.job.job as string;
  const reader = savedPages(pages ?? Object.fromEntries(b.links.map((page) => [page, readPage(page)])));
  await runJob(api.services, fakeGateway({ answers: { check: answers }, wait: noSleep }), job, { check: checkRunner({ reader, log: () => {} }) });
  return job;
}

describe("starting a check", () => {
  test("M4e-6, K-02, K-04: Ben asks for a check of the revision he saw, pays 1 credit, and the check is queued for that revision", async () => {
    const b = await world();
    const answer = await ask(b);
    expect(answer.status).toBe(200);
    expect(answer.body).toEqual({
      status: "started",
      balance: 4,
      job: expect.objectContaining({ kind: "check", board: b.board, revision: { version: b.version, rev: 1 }, state: "queued", step: null, price: 1 }),
    });
    expect(api.queued).toContain(answer.body.job.job);
    expect(await read.balance(b.ben)).toBe(4);
  });

  test("M4e-6, K-02: a wording that isn't on the steelman, or a steelman that isn't there, answers 404, and a body without a whole revision answers 400", async () => {
    const b = await world();
    const other = await world();
    expect(await ask(b, { version: other.version })).toEqual({ status: 404, body: { reason: "not_found" } });
    expect(await ask(b, { version: "not-an-id" })).toEqual({ status: 404, body: { reason: "not_found" } });
    expect(await api.check("nosuchboard1", b.version, 1, b.ben)).toEqual({ status: 404, body: { reason: "not_found" } });
    for (const rev of [0, 1.5, "1", null]) expect((await ask(b, { rev })).status, String(rev)).toBe(400);
    expect(await read.balance(b.ben)).toBe(5);
    expect(await jobCount(b.ben)).toBe(0);
  });
});

describe("each refusal answers its reason and spends nothing", () => {
  test("M4e-6, K-04: AI off for the steelman answers ai_off by the steelman", async () => {
    const b = await world();
    await db.client.query("update board set ai_on = false where id = $1", [b.board]);
    await refusedForNothing(b, await ask(b), 409, { reason: "ai_off", offBy: "steelman" });
  });

  for (const [name, switches] of [
    ["AI off for the space", { on: false, checks: true }],
    ["the space's checks off", { on: true, checks: false }],
  ] as const) {
    test(`M4e-6, K-04: ${name} answers ai_off by the space`, async () => {
      const b = await world();
      const space = await addSpace(db.client, ids, b.ana);
      await addSpaceMember(db.client, space, b.ben, "member");
      await db.client.query("update space set ai_on = $2, ai_checks = $3 where id = $1", [space, switches.on, switches.checks]);
      await db.client.query("update board set space_id = $2 where id = $1", [b.board, space]);
      await refusedForNothing(b, await ask(b), 409, { reason: "ai_off", offBy: "space" });
    });
  }

  test("M4e-6, K-04: the reader's own AI off answers ai_off by the reader", async () => {
    const b = await world();
    await db.client.query("update account set ai_on = false where id = $1", [b.ben]);
    await refusedForNothing(b, await ask(b), 409, { reason: "ai_off", offBy: "reader" });
  });

  test("M4e-6, K-04: no credits answers short with the price and the balance", async () => {
    const b = await world();
    await api.db.transaction().execute((trx) => spendCredits(trx, { account: b.ben, price: 5, at: api.clock.now() }));
    await refusedForNothing(b, await ask(b), 409, { reason: "short", price: 1, balance: 0 }, { balance: 0, jobs: 0 });
  });

  test("M4e-6, K-02: a wording whose sources have no web link or are marked unavailable answers no_readable_source", async () => {
    const b = await world([{ text: "Chapter 3, page 41" }, { link: link(2), unavailable: true }]);
    await refusedForNothing(b, await ask(b), 409, { reason: "no_readable_source" });
  });

  test("M4e-6, K-02: a deleted wording answers version_deleted", async () => {
    const b = await world();
    await write(db.client, b.board, (seq) => db.client.query("update version set deleted_at = $2, changed_seq = $3 where id = $1", [b.version, api.clock.now(), seq]));
    await refusedForNothing(b, await ask(b), 409, { reason: "version_deleted" });
  });

  test("M4e-6, K-02: a hidden wording answers version_hidden, to its Owner too", async () => {
    const b = await world();
    expect(await hideWording(api.services, b.board, b.ana, b.version, "spam")).toMatchObject({ status: "done" });
    await refusedForNothing(b, await ask(b), 409, { reason: "version_hidden" });
    await grant(b.ana, 5);
    expect(await ask(b, { as: b.ana })).toEqual({ status: 409, body: { status: "refused", reason: "version_hidden" } });
  });

  test("M4e-6, K-02: an old revision, or one that isn't there yet, answers revision_changed, so the browser refreshes", async () => {
    const b = await world();
    expect(await editWording(api.services, b.board, b.ana, b.version, { baseRev: 1, wording: "Sunday is the only free day for most working parents.", context: "" })).toMatchObject({ status: "done" });
    await refusedForNothing(b, await ask(b, { rev: 1 }), 409, { reason: "revision_changed" });
    await refusedForNothing(b, await ask(b, { rev: 3 }), 409, { reason: "revision_changed" });
  });

  test("M4e-6, K-02: a check of the wording already queued or running answers already_checking, to anyone who asks", async () => {
    const b = await world();
    await grant(b.ana, 5);
    const first = await ask(b);
    expect(first.status).toBe(200);
    expect(await ask(b, { as: b.ana })).toEqual({ status: 409, body: { status: "refused", reason: "already_checking" } });
    expect(await claimJob(api.services, first.body.job.job)).toBe("claimed");
    expect(await ask(b, { as: b.ana })).toEqual({ status: 409, body: { status: "refused", reason: "already_checking" } });
    await refusedForNothing(b, await ask(b), 409, { reason: "already_checking" }, { balance: 4, jobs: 1 });
    expect(await read.balance(b.ana)).toBe(5);
    expect(await jobCount(b.ana)).toBe(0);
  });

  test("M4e-6, K-02: a current check with a verdict answers already_checked, to anyone who asks", async () => {
    const b = await world();
    await grant(b.ana, 5);
    const job = await checked(b, [said("supports")]);
    expect(await read.job(job)).toMatchObject({ state: "done" });
    await refusedForNothing(b, await ask(b), 409, { reason: "already_checked" }, { balance: 4, jobs: 1 });
    expect(await ask(b, { as: b.ana })).toEqual({ status: 409, body: { status: "refused", reason: "already_checked" } });
    expect(await read.balance(b.ana)).toBe(5);
  });

  test("M4e-6, K-04: the twenty-first job in an hour answers hourly_limit with the limit", async () => {
    const b = await world();
    for (let n = 0; n < HOURLY_JOBS; n++) {
      await db.client.query(
        "insert into ai_job (id, kind, board_id, asked_by, price, price_version, cost_cap_usd, state, created_at, ended_at) values ($1, 'test', $2, $3, 1, 'v1', 0.01, 'stopped', $4, $4)",
        [ids.itemId(), b.board, b.ben, new Date(api.clock.now().getTime() - 30 * 60_000)],
      );
    }
    await refusedForNothing(b, await ask(b), 429, { reason: "hourly_limit", limit: HOURLY_JOBS }, { balance: 5, jobs: HOURLY_JOBS });
  });

  test("M4e-6, K-04: the daily ceiling answers daily_ceiling", async () => {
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

describe("the first week's limit for a new buyer", () => {
  /** Ben bought `credits` credits `daysAgo` days ago. */
  async function bought(b: CheckBoard, credits: number, daysAgo: number): Promise<void> {
    const paidAt = new Date(api.clock.now().getTime() - daysAgo * DAY);
    const purchase = ids.itemId();
    await db.client.query(
      "insert into credit_purchase (id, buyer, pack, credits, cents, price_version, state, created_at, paid_at) values ($1, $2, 'pack40', $3, 1000, 'v1', 'paid', $4, $4)",
      [purchase, b.ben, credits, paidAt],
    );
    await api.db.transaction().execute(async (trx) => {
      await lockCredits(trx, b.ben, paidAt);
      await movePurchaseCredits(trx, { account: b.ben, purchase, reason: "purchase", credits, at: paidAt });
    });
  }
  /** Ben spends this many credits today, outside any job: his granted ones first, then the ones he bought. */
  const spendToday = (b: CheckBoard, credits: number) => api.db.transaction().execute((trx) => spendCredits(trx, { account: b.ben, price: credits, at: api.clock.now() }));

  test("M4e-6, K-04: on day 6 after his first purchase, a buyer who has spent 235 bought credits today answers new_buyer_limit with the limit", async () => {
    expect(NEW_BUYER_DAYS).toBe(7);
    expect(NEW_BUYER_DAILY_CREDITS).toBe(235);
    const b = await world();
    await bought(b, 245, 6);
    // His 5 granted credits go first, so 235 of the 240 were bought.
    await spendToday(b, 240);
    await refusedForNothing(b, await ask(b), 429, { reason: "new_buyer_limit", limit: NEW_BUYER_DAILY_CREDITS }, { balance: 10, jobs: 0 });
  });

  test("M4e-6, K-04: on day 6, a buyer who has spent 234 bought credits today may spend a 235th on a check", async () => {
    const b = await world();
    await bought(b, 245, 6);
    await spendToday(b, 239);
    expect((await ask(b)).status).toBe(200);
  });

  test("M4e-6, K-04: on day 8 after his first purchase, the limit no longer holds", async () => {
    const b = await world();
    await bought(b, 245, 8);
    await spendToday(b, 240);
    expect((await ask(b)).status).toBe(200);
  });

  test("M4e-6, K-04: granted credits aren't counted, so a new buyer at the limit may still spend credits he was given", async () => {
    const b = await world();
    await bought(b, 245, 6);
    await spendToday(b, 240);
    await grant(b.ben, 2);
    const answer = await ask(b);
    expect(answer.status).toBe(200);
    expect(answer.body.balance).toBe(11);
  });

  test("M4e-6, K-04: a later purchase doesn't start the week again, and a person who never bought has no limit", async () => {
    const b = await world();
    await bought(b, 245, 9);
    await bought(b, 245, 1);
    // 240 of these were bought, more than the first week's limit, but the first purchase was 9 days ago.
    await spendToday(b, 245);
    expect((await ask(b)).status).toBe(200);

    const never = await world();
    await grant(never.ben, 40);
    await spendToday(never, 40);
    expect((await ask(never)).status).toBe(200);
  });
});

/** Marks a source unavailable, or clears its mark, as a write to the board does. */
const mark = (b: CheckBoard, source: string, unavailable: boolean) =>
  write(db.client, b.board, (seq) =>
    db.client.query("update source set unavailable_at = $2, unavailable_by = $3, changed_seq = $4 where id = $1", [source, unavailable ? api.clock.now() : null, unavailable ? b.ana : null, seq]),
  );

describe("asking again", () => {
  test("M4e-6, K-02: a check that read nothing because the link is dead may not be asked for again", async () => {
    const b = await world();
    const job = await checked(b, [], { [link(1)]: notRead(link(1), "dead_link", { status: 404 }) });
    expect(await read.job(job)).toMatchObject({ state: "failed", ended_reason: "read_nothing" });
    await refusedForNothing(b, await ask(b), 409, { reason: "nothing_changed" }, { balance: 5, jobs: 1 });
  });

  test("M4e-6, K-02: a check whose every source was not enough to judge has no verdict, and may not be asked for again", async () => {
    const b = await world([link(1), link(2)]);
    const job = await checked(b, [said("not enough to judge"), said("not enough to judge")]);
    expect(await read.result(job)).toMatchObject({ verdict: "unread", sources_unread: 0 });
    await refusedForNothing(b, await ask(b), 409, { reason: "nothing_changed" }, { balance: 5, jobs: 1 });
  });

  test("M4e-6, K-02: a check that failed may be asked for again", async () => {
    const b = await world();
    const job = await checked(b, [{ delayMs: 0, costUsd: 0.001, outcome: { kind: "failure", reason: "timeout" } }]);
    expect(await read.job(job)).toMatchObject({ state: "failed" });
    expect(await read.result(job)).toBeUndefined();
    expect((await ask(b)).status).toBe(200);
  });

  test("M4e-6, K-02: a check made out of date by an edit may be asked for again, of the new revision", async () => {
    const b = await world();
    await checked(b, [said("supports")]);
    expect(await editWording(api.services, b.board, b.ana, b.version, { baseRev: 1, wording: "Sunday is the only free day for most working parents.", context: "" })).toMatchObject({ status: "done" });
    const answer = await ask(b, { rev: 2 });
    expect(answer.status).toBe(200);
    expect(answer.body.job.revision).toEqual({ version: b.version, rev: 2 });
  });

  test("M4e-6, K-02: a check made out of date by a source it read being marked unavailable may be asked for again, and clearing the mark makes it current", async () => {
    const b = await world([link(1), link(2)]);
    await checked(b, [said("supports"), said("supports")]);
    await mark(b, b.sources[0]!, true);
    await mark(b, b.sources[0]!, false);
    expect(await ask(b)).toEqual({ status: 409, body: { status: "refused", reason: "already_checked" } });
    await mark(b, b.sources[0]!, true);
    expect((await ask(b)).status).toBe(200);
  });
});
