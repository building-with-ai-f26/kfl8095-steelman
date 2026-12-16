import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createFakeClock, createSeededIds } from "@steelman/shared/testing";
import { deleteAccount } from "../../src/account.ts";
import { setBoardAi, setOwnAi } from "../../src/ai-switches.ts";
import { createDatabase } from "../../src/db/database.ts";
import type { Db } from "../../src/db/database.ts";
import type { RecordedAnswer } from "../../src/runner/fake-answers.ts";
import { fakeGateway } from "../../src/runner/gateway.ts";
import type { Gateway } from "../../src/runner/gateway.ts";
import { claimJob, stopJob, sweepJobs } from "../../src/runner/jobs.ts";
import type { JobServices } from "../../src/runner/jobs.ts";
import { PRICE_LIST } from "../../src/runner/prices.ts";
import type { Reader } from "../../src/runner/reader.ts";
import { runJob } from "../../src/runner/run.ts";
import { buildRunner } from "../../src/runner/server.ts";
import { wordingDraftRunner } from "../../src/runner/wording-draft.ts";
import { setSpaceAi } from "../../src/spaces.ts";
import { deleteWording } from "../../src/writing.ts";
import { NOON } from "../support/board.ts";
import { useTestDatabase } from "../support/database.ts";
import { addSpace, addSpaceMember } from "../support/space.ts";
import { counted, noSleep, readPage, savedPages } from "../runner/check-world.ts";
import type { CheckBoard } from "../runner/check-world.ts";
import { draftBoard, draftReaders, link, queuedDraft, wrote } from "../runner/draft-world.ts";

// The wording draft against everything that may change while it runs (M4f-2,
// K-03, K-04; plans/build-plan.md, M4f, "It is the asker's ordinary write").
// The draft asks again whether it may still post: after its claim, and in the
// save's own write, whose load step refuses a suspended or deleted account and
// asks whether AI and the space's drafts are still on, and whose policy step
// refuses a closed steelman or a lower role. Each way ends failed and refunded
// with nothing posted, and the note is cleared whenever a draft ends. A draft
// delivered twice runs once, and no transaction is open while the reader or the
// model is called.

const db = useTestDatabase({ migrated: true });
const ids = createSeededIds(6301);
const clock = createFakeClock(new Date(NOON));
let appDb: Db;
let services: JobServices;
const read = draftReaders(db);

beforeAll(() => {
  const url = new URL(db.url);
  url.searchParams.set("options", "-c role=steelman_app");
  appDb = createDatabase(url.href);
  services = { db: appDb, clock, ids };
});
afterAll(async () => {
  await appDb.destroy();
});

const ANSWER: RecordedAnswer[] = [wrote("Many people can only visit on Sunday.")];

async function queued(): Promise<{ b: CheckBoard; job: string }> {
  const b = await draftBoard(db.client, appDb, ids, clock, [link(1)]);
  return { b, job: await queuedDraft(services, b, "Make it shorter.") };
}

/** As queued, on a board in a space whose AI and drafts are on, which Ana owns and Ben is a member of. */
async function queuedInSpace(): Promise<{ b: CheckBoard; job: string; space: string }> {
  const b = await draftBoard(db.client, appDb, ids, clock, [link(1)]);
  const space = await addSpace(db.client, ids, b.ana);
  await addSpaceMember(db.client, space, b.ben, "member");
  await db.client.query("update space set ai_on = true, ai_drafts = true where id = $1", [space]);
  await db.client.query("update board set space_id = $2 where id = $1", [b.board, space]);
  return { b, job: await queuedDraft(services, b, "Make it shorter."), space };
}

/** Runs the draft, with `during` done while the model is asked, after the read. */
async function run(job: string, during: () => Promise<unknown> = noSleep, reader: Reader = savedPages({ [link(1)]: readPage(link(1)) })) {
  const gateway = counted(fakeGateway({ answers: { wording_draft: ANSWER }, wait: async () => void (await during()) }));
  const result = await runJob(services, gateway, job, { wording_draft: wordingDraftRunner({ reader, ids, log: () => {} }) });
  return { result, calls: gateway.calls };
}

async function expectFailedAndRefunded(b: CheckBoard, job: string, reason: string): Promise<void> {
  expect(await read.job(job)).toMatchObject({ state: "failed", ended_reason: reason, focus: null, version_id: null, draft_counts: null });
  expect(await read.spends(job)).toBe(1);
  expect(await read.refunds(job)).toBe(1);
  expect(await read.balance(b.ben)).toBe(12);
  expect(await read.posted(b.board)).toEqual([]);
}

describe("a draft whose row or steelman changes while it runs", () => {
  test("M4f-2, K-03, K-04: the argument deleted during the run fails it with argument_gone, refunded, with nothing posted", async () => {
    const { b, job } = await queued();
    const { result } = await run(job, () => deleteWording(services, b.board, b.ana, b.version));
    expect(result).toEqual({ status: "failed", reason: "argument_gone", costUsd: 0.002 });
    await expectFailedAndRefunded(b, job, "argument_gone");
  });

  test("M4f-2, K-03, K-04: the argument deleted before the run fails it with argument_gone, with no read and no model call", async () => {
    const { b, job } = await queued();
    await deleteWording(services, b.board, b.ana, b.version);
    const reader = savedPages({ [link(1)]: readPage(link(1)) });
    const { result, calls } = await run(job, noSleep, reader);
    expect(result).toEqual({ status: "failed", reason: "argument_gone", costUsd: 0 });
    expect(reader.calls).toEqual([]);
    expect(calls).toEqual([]);
    await expectFailedAndRefunded(b, job, "argument_gone");
  });

  test("M4f-2, K-03, K-04: the steelman closed during the run fails it with no_longer_allowed, refunded", async () => {
    const { b, job } = await queued();
    const { result } = await run(job, () => db.client.query("update board set closed_at = $2 where id = $1", [b.board, clock.now()]));
    expect(result).toEqual({ status: "failed", reason: "no_longer_allowed", costUsd: 0.002 });
    await expectFailedAndRefunded(b, job, "no_longer_allowed");
  });

  test("M4f-2, K-03, K-04: the steelman closed before the run fails it with no_longer_allowed, with no read and no model call", async () => {
    const { b, job } = await queued();
    await db.client.query("update board set closed_at = $2 where id = $1", [b.board, clock.now()]);
    const reader = savedPages({ [link(1)]: readPage(link(1)) });
    const { result, calls } = await run(job, noSleep, reader);
    expect(result).toEqual({ status: "failed", reason: "no_longer_allowed", costUsd: 0 });
    expect([reader.calls, calls]).toEqual([[], []]);
    await expectFailedAndRefunded(b, job, "no_longer_allowed");
  });

  test("M4f-2, K-03, K-04: the asker made a Voter during the run fails it with no_longer_allowed, refunded", async () => {
    const { b, job } = await queued();
    await db.client.query("update board set general_access = 'invited' where id = $1", [b.board]);
    const { result } = await run(job, () => db.client.query("update board_member set role = 'voter' where board_id = $1 and account_id = $2", [b.board, b.ben]));
    expect(result).toEqual({ status: "failed", reason: "no_longer_allowed", costUsd: 0.002 });
    await expectFailedAndRefunded(b, job, "no_longer_allowed");
  });

  test("M4f-2, K-03, K-04: the asker suspended during the run fails it with no_longer_allowed, refunded", async () => {
    const { b, job } = await queued();
    const { result } = await run(job, () => db.client.query("update account set suspended_at = $2 where id = $1", [b.ben, clock.now()]));
    expect(result).toEqual({ status: "failed", reason: "no_longer_allowed", costUsd: 0.002 });
    await expectFailedAndRefunded(b, job, "no_longer_allowed");
  });

  test("M4f-2, K-03, K-04: an account marked deleted during the run fails it with no_longer_allowed, refunded", async () => {
    const { b, job } = await queued();
    const { result } = await run(job, () => db.client.query("update account set deleted_at = $2 where id = $1", [b.ben, clock.now()]));
    expect(result).toEqual({ status: "failed", reason: "no_longer_allowed", costUsd: 0.002 });
    await expectFailedAndRefunded(b, job, "no_longer_allowed");
  });

  test("M4f-2, K-03, K-04: Delete account during the run stops the draft with its credits back, and nothing is posted", async () => {
    const { b, job } = await queued();
    const username = (await db.client.query("select username from account where id = $1", [b.ben])).rows[0].username as string;
    const { result } = await run(job, () => deleteAccount(appDb, clock, b.ben, username));
    expect(result).toEqual({ status: "ended_meanwhile", costUsd: 0.002 });
    expect(await read.job(job)).toMatchObject({ state: "stopped", ended_reason: "account_deleted", version_id: null });
    expect(await read.refunds(job)).toBe(1);
    expect(await read.posted(b.board)).toEqual([]);
  });
});

describe("AI turned off while a draft runs", () => {
  test("M4f-2, K-04: the steelman's AI turned off during the run fails it with ai_turned_off, refunded", async () => {
    const { b, job } = await queued();
    const { result } = await run(job, () => setBoardAi(services, b.board, b.ana, false));
    expect(result).toEqual({ status: "failed", reason: "ai_turned_off", costUsd: 0.002 });
    await expectFailedAndRefunded(b, job, "ai_turned_off");
  });

  test("M4f-2, K-04: the space's AI turned off during the run fails it with ai_turned_off, refunded", async () => {
    const { b, job, space } = await queuedInSpace();
    const { result } = await run(job, () => setSpaceAi(services, space, b.ana, { on: false }));
    expect(result).toEqual({ status: "failed", reason: "ai_turned_off", costUsd: 0.002 });
    await expectFailedAndRefunded(b, job, "ai_turned_off");
  });

  test("M4f-2, K-04: the space's drafts turned off during the run fails it with ai_turned_off, refunded", async () => {
    const { b, job, space } = await queuedInSpace();
    const { result } = await run(job, () => setSpaceAi(services, space, b.ana, { drafts: false }));
    expect(result).toEqual({ status: "failed", reason: "ai_turned_off", costUsd: 0.002 });
    await expectFailedAndRefunded(b, job, "ai_turned_off");
  });

  test("M4f-2, K-04: the asker's own AI turned off during the run fails it with ai_turned_off, refunded", async () => {
    const { b, job } = await queued();
    const { result } = await run(job, () => setOwnAi(services, b.ben, false));
    expect(result).toEqual({ status: "failed", reason: "ai_turned_off", costUsd: 0.002 });
    await expectFailedAndRefunded(b, job, "ai_turned_off");
  });
});

describe("the note is kept only while the draft runs", () => {
  const noteOf = async (job: string) => (await read.job(job)).focus;

  test("M4f-2, K-03: a draft stopped while queued clears its note", async () => {
    const { b, job } = await queued();
    expect(await noteOf(job)).toBe("Make it shorter.");
    expect(await stopJob(services, job, b.ben)).toEqual({ status: "stopped" });
    expect(await noteOf(job)).toBeNull();
  });

  test("M4f-2, K-03: a queued draft cancelled by a switch clears its note", async () => {
    const { b, job } = await queued();
    await setBoardAi(services, b.board, b.ana, false);
    expect(await read.job(job)).toMatchObject({ state: "cancelled", focus: null });
  });

  test("M4f-2, K-03: a draft the sweep fails for running too long clears its note", async () => {
    const { job } = await queued();
    expect(await claimJob(services, job)).toBe("claimed");
    clock.advance((PRICE_LIST.kinds.wording_draft.timeCapMinutes + 1) * 60_000);
    expect(await sweepJobs(services, {}, () => {})).toBeGreaterThanOrEqual(1);
    expect(await read.job(job)).toMatchObject({ state: "failed", ended_reason: "ran_too_long", focus: null });
  });

  test("M4f-2, K-03: Delete account, whose role may not clear a note, leaves it until the next sweep clears it", async () => {
    const { b, job } = await queued();
    const username = (await db.client.query("select username from account where id = $1", [b.ben])).rows[0].username as string;
    expect(await deleteAccount(appDb, clock, b.ben, username)).toBe("done");
    expect(await read.job(job)).toMatchObject({ state: "stopped", ended_reason: "account_deleted", focus: "Make it shorter." });
    await sweepJobs(services, {}, () => {});
    expect(await noteOf(job)).toBeNull();
  });
});

describe("a draft delivered twice, and the transactions around its calls", () => {
  test("M4f-2, K-03: a draft delivered twice at once runs once: one read, one search and one write call, one wording, and one spend", async () => {
    const { b, job } = await queued();
    const reader = savedPages({ [link(1)]: readPage(link(1)) });
    const gateway = counted(fakeGateway({ answers: { wording_draft: ANSWER }, wait: noSleep }));
    const runner = buildRunner({ services: { db: appDb, clock }, gateway, kinds: { wording_draft: wordingDraftRunner({ reader, ids, log: () => {} }) } });

    const answers = await Promise.all([1, 2].map(() => runner.inject({ method: "POST", url: `/jobs/${job}/run` })));
    await runner.close();

    expect(answers.map((response) => response.json().status).sort()).toEqual(["done", "skipped"]);
    expect(reader.calls).toEqual([link(1)]);
    expect(gateway.calls).toHaveLength(2);
    expect(await read.posted(b.board)).toHaveLength(1);
    expect(await read.spends(job)).toBe(1);
    expect(await read.refunds(job)).toBe(0);
  });

  test("M4f-2, K-03: while the reader and the gateway are called, no connection to this database is idle in a transaction", async () => {
    const { job } = await queued();
    const open = async () =>
      (await db.client.query("select count(*)::int as n from pg_stat_activity where datname = current_database() and state like 'idle in transaction%'")).rows[0].n as number;
    const seen: { reader: number[]; gateway: number[] } = { reader: [], gateway: [] };
    const reader = savedPages({ [link(1)]: readPage(link(1)) }, { before: async () => void seen.reader.push(await open()) });
    const inner = fakeGateway({ answers: { wording_draft: ANSWER }, wait: noSleep });
    const gateway: Gateway = {
      async call(request) {
        seen.gateway.push(await open());
        return inner.call(request);
      },
    };

    expect(await runJob(services, gateway, job, { wording_draft: wordingDraftRunner({ reader, ids, log: () => {} }) })).toMatchObject({ status: "done" });
    expect(seen).toEqual({ reader: [0], gateway: [0, 0] });
  });

  test("M4f-2, K-04: slow reads stop before the time cap leaves too little for the model call, and the draft is posted with what it read", async () => {
    const b = await draftBoard(db.client, appDb, ids, clock, [1, 2, 3, 4, 5].map(link));
    const job = await queuedDraft(services, b);
    const reader = savedPages(Object.fromEntries(b.links.map((page) => [page, readPage(page)])), { before: async () => clock.advance(350_000) });
    const started = clock.now().getTime();

    const { result } = await run(job, noSleep, reader);

    expect(result).toMatchObject({ status: "done" });
    expect(reader.calls).toEqual(b.links.slice(0, 3));
    expect(clock.now().getTime() - started).toBeLessThan(PRICE_LIST.kinds.wording_draft.timeCapMinutes * 60_000);
    expect(await read.job(job)).toMatchObject({ draft_counts: { wordings: 1, sources: 5, sourcesRead: 3 } });
  });
});
