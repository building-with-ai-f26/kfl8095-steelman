import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createFakeClock, createSeededIds } from "@steelman/shared/testing";
import { DELETED_ACCOUNT, deleteAccount } from "../../src/account.ts";
import { grantCredits } from "../../src/credits.ts";
import { createDatabase } from "../../src/db/database.ts";
import type { Db } from "../../src/db/database.ts";
import { fakeGateway } from "../../src/runner/gateway.ts";
import { startJob, stopJob } from "../../src/runner/jobs.ts";
import type { JobServices } from "../../src/runner/jobs.ts";
import { runJob } from "../../src/runner/run.ts";
import type { RunResult } from "../../src/runner/run.ts";
import { wordingDraftRunner } from "../../src/runner/wording-draft.ts";
import { NOON, addAccount } from "../support/board.ts";
import { useTestDatabase } from "../support/database.ts";
import { addSpace, addSpaceMember } from "../support/space.ts";
import { readPage, savedPages } from "../runner/check-world.ts";
import type { CheckBoard } from "../runner/check-world.ts";
import { draftBoard, draftReaders, link, queuedDraft, wrote } from "../runner/draft-world.ts";

// The wording draft's save against Delete account and a Stop (M4f-2, K-03,
// K-04; the second reader's fixes). As draft-start-races.test.ts does, the
// test holds a lock from its own connection so that each call stops at a
// known place, watches pg_stat_activity until the calls wait, and lets go.
//
// Delete account. Cleo reaches the steelman through its space, so she has no
// member row and left no mark on it, and Delete account's list of boards to
// lock wouldn't name it. Her draft's save takes the board's change number,
// finds her account still active (the deletion hasn't committed), and holds
// the job's row. Delete account must still leave no wording under her ID.
//
// Stop. A person's Stop that lands after the model answered, while the save
// waits for the board's change number, ends the job stopped and refunded,
// and the save then finds the job ended and posts nothing.

const db = useTestDatabase({ migrated: true });
const ids = createSeededIds(6501);
const clock = createFakeClock(new Date(NOON));
let appDb: Db;
let watch: Db;
let services: JobServices;
const read = draftReaders(db);

beforeAll(() => {
  const url = new URL(db.url);
  url.searchParams.set("options", "-c role=steelman_app");
  appDb = createDatabase(url.href);
  watch = createDatabase(db.url);
  services = { db: appDb, clock, ids };
});
afterAll(async () => {
  await appDb.destroy();
  await watch.destroy();
});

const waiting = async () =>
  Number((await sql<{ n: string }>`select count(*) as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`.execute(watch)).rows[0]!.n);
async function untilWaiting(n: number): Promise<void> {
  for (let tries = 0; (await waiting()) < n; tries++) {
    if (tries > 4000) throw new Error(`Expected ${n} calls to wait on a lock, and they didn't`);
    await new Promise((resolve) => setImmediate(resolve));
  }
}

/** What each call waiting on a lock is doing, in short. */
async function waitingOn(): Promise<string[]> {
  const rows = (await sql<{ query: string }>`select query from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`.execute(watch)).rows;
  return rows
    .map(({ query }) => (/take_change_number/.test(query) ? "take change number" : /delete from "sign_in"."session"/.test(query) ? "delete session" : query.slice(0, 60)))
    .sort();
}

const ANSWER = [wrote("Many people can only visit on Sunday.")];

/** Runs the draft with the recorded answer, calling `during` while the model is asked, after every read. */
function run(job: string, during: () => Promise<unknown> = async () => {}): Promise<RunResult> {
  const gateway = fakeGateway({ answers: { wording_draft: ANSWER }, wait: async () => void (await during()) });
  const reader = savedPages({ [link(1)]: readPage(link(1)) });
  return runJob(services, gateway, job, { wording_draft: wordingDraftRunner({ reader, ids, log: () => {} }) });
}

/** A board in a space whose AI and drafts are on, where Cleo, a member of the space only, has queued a draft with 5 credits. */
async function cleosDraft(): Promise<{ b: CheckBoard; cleo: string; username: string; job: string }> {
  const b = await draftBoard(db.client, appDb, ids, clock, [link(1)]);
  const space = await addSpace(db.client, ids, b.ana);
  const cleo = await addAccount(db.client, ids, "cleo");
  await addSpaceMember(db.client, space, cleo, "member");
  await db.client.query("update space set ai_on = true, ai_drafts = true where id = $1", [space]);
  await db.client.query("update board set space_id = $2, general_access = 'space', link_role = 'contributor' where id = $1", [b.board, space]);
  await appDb.transaction().execute((trx) => grantCredits(trx, { account: cleo, amount: 12, causedBy: null, at: clock.now() }));
  const started = await startJob(services, { kind: "wording_draft", board: b.board, person: cleo, argument: b.argument, focus: "" }, () => {});
  if (started.status !== "started") throw new Error(`The start was refused: ${JSON.stringify(started)}`);
  const username = (await db.client.query("select username from account where id = $1", [cleo])).rows[0].username as string;
  // A signed-in browser, whose row the test holds to stop the deletion after it has chosen its boards.
  await db.client.query("insert into sign_in.session (id, account_id, token, expires_at, created_at, updated_at) values ($1, $2, $3, $4, $5, $5)", [
    ids.itemId(),
    cleo,
    ids.itemId(),
    "2027-01-01T00:00:00Z",
    NOON,
  ]);
  return { b, cleo, username, job: started.job.job };
}

/** Settles a promise as a value or the error it threw, so a deadlock the database broke can be looked at. */
const settled = <T>(promise: Promise<T>): Promise<{ ok: T } | { error: unknown }> => promise.then((ok) => ({ ok }), (error: unknown) => ({ error }));

describe("Delete account while the draft is saved", () => {
  test("M4f-2, K-03, K-04: a member of the space only, deleted while their draft is saved, leaves no wording, revision, or change under their ID, and the job is stopped and refunded", async () => {
    const { b, cleo, username, job } = await cleosDraft();
    expect((await db.client.query("select count(*)::int as n from board_member where board_id = $1 and account_id = $2", [b.board, cleo])).rows[0].n).toBe(0);

    await db.client.query("begin");
    let deletion: Promise<{ ok: string } | { error: unknown }>;
    let draft: Promise<{ ok: RunResult } | { error: unknown }>;
    try {
      // The deletion chooses its boards, then waits for the session row the test holds.
      await db.client.query("select 1 from sign_in.session where account_id = $1 for update", [cleo]);
      deletion = settled(deleteAccount(appDb, clock, cleo, username));
      await untilWaiting(1);
      // The draft runs to its save, which waits too: on the account the deletion holds, or on the board.
      draft = settled(run(job));
      await untilWaiting(2);
      // The save waits for the board's change number, which the deletion took for the board of Cleo's running draft.
      // Without that, the save got as far as its new wording, waited on the account the deletion holds, and the two
      // then waited on each other until the database broke the deadlock.
      expect(await waitingOn()).toEqual(["delete session", "take change number"]);
    } finally {
      await db.client.query("rollback");
    }
    const [deleted, drafted] = await Promise.all([deletion, draft]);

    expect(deleted).toEqual({ ok: "done" });
    expect(drafted).toEqual({ ok: { status: "ended_meanwhile", costUsd: 0.002 } });
    expect(await read.job(job)).toMatchObject({ state: "stopped", ended_reason: "account_deleted", version_id: null });
    expect(await read.refunds(job)).toBe(1);
    expect(await read.posted(b.board)).toEqual([]);
    const left = await db.client.query(
      `select (select count(*)::int from version where author_id = $1) as versions,
              (select count(*)::int from version_revision where created_by = $1) as revisions,
              (select count(*)::int from change where actor_id = $1) as changes`,
      [cleo],
    );
    expect(left.rows[0]).toEqual({ versions: 0, revisions: 0, changes: 0 });
    expect((await db.client.query("select deleted_at is not null as gone from account where id = $1", [cleo])).rows[0].gone).toBe(true);
    expect((await db.client.query("select count(*)::int as n from version where board_id = $1 and author_id = $2", [b.board, DELETED_ACCOUNT])).rows[0].n).toBe(0);
  });
});

describe("a Stop while the draft is saved", () => {
  test("M4f-2, K-03, K-04: a Stop after the model answered, while the save waits for the board, ends the job stopped and refunded with no wording on the board", async () => {
    const b = await draftBoard(db.client, appDb, ids, clock, [link(1)]);
    const job = await queuedDraft(services, b, "Make it shorter.");

    let draft: Promise<RunResult>;
    // While the model is asked, the test takes the board's change number and keeps its transaction open.
    const holdBoard = async () => {
      await db.client.query("begin");
      await db.client.query("select take_change_number($1)", [b.board]);
    };
    try {
      draft = run(job, holdBoard);
      await untilWaiting(1);
      expect(await stopJob(services, job, b.ben)).toEqual({ status: "stopped" });
    } finally {
      await db.client.query("rollback");
    }

    expect(await draft).toEqual({ status: "ended_meanwhile", costUsd: 0.002 });
    expect(await read.job(job)).toMatchObject({ state: "stopped", ended_reason: "stopped_by_person", focus: null, version_id: null, draft_counts: null });
    expect(await read.spends(job)).toBe(1);
    expect(await read.refunds(job)).toBe(1);
    expect(await read.balance(b.ben)).toBe(12);
    expect(await read.posted(b.board)).toEqual([]);
  });

  test("M4f-2, K-03, K-04: a Stop that lands once the save holds the job's row waits for it, finds the job done, and gives nothing back", async () => {
    const b = await draftBoard(db.client, appDb, ids, clock, [link(1)]);
    const job = await queuedDraft(services, b);

    let draft: Promise<RunResult>;
    let stop: Promise<unknown>;
    // While the model is asked, the test holds the argument's row, so the save's new wording waits on it after the
    // save has taken the board's change number and the job's row.
    const holdArgument = async () => {
      await db.client.query("begin");
      await db.client.query("select 1 from argument where id = $1 for update", [b.argument]);
    };
    try {
      draft = run(job, holdArgument);
      await untilWaiting(1);
      stop = stopJob(services, job, b.ben);
      await untilWaiting(2);
    } finally {
      await db.client.query("rollback");
    }

    expect(await draft).toMatchObject({ status: "done" });
    expect(await stop).toEqual({ status: "already_ended" });
    expect(await read.job(job)).toMatchObject({ state: "done" });
    expect(await read.refunds(job)).toBe(0);
    expect(await read.posted(b.board)).toHaveLength(1);
  });
});
