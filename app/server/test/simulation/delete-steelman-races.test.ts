import { sql } from "kysely";
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "vitest";
import { createFakeClock, createSeededIds } from "@steelman/shared/testing";
import { deleteAccount } from "../../src/account.ts";
import { setBoardAi } from "../../src/ai-switches.ts";
import { grantCredits } from "../../src/credits.ts";
import { createDatabase } from "../../src/db/database.ts";
import type { Db } from "../../src/db/database.ts";
import { deleteSteelman, eraseSteelman } from "../../src/deleted-boards.ts";
import { takeUpInvite } from "../../src/invites.ts";
import { startJob } from "../../src/runner/jobs.ts";
import type { JobServices } from "../../src/runner/jobs.ts";
import { joinSpace, setSpaceAi } from "../../src/spaces.ts";
import { setImportance } from "../../src/votes.ts";
import { NOON, addAccount, seedBoard } from "../support/board.ts";
import type { SeededBoard } from "../support/board.ts";
import { useTestDatabase } from "../support/database.ts";
import { addSpace, addSpaceMember } from "../support/space.ts";

// Deleting a steelman, and the AI switches, together with Delete account
// (I-08, K-04, M-07; the second reader's findings of December 17). Each one
// refunds the people whose jobs it ends. Postgres takes a key share of the
// person's account row for a refund, and for the change row that names who
// made the change, while it holds the board or the space. Delete account
// held that account row FOR UPDATE and waited for the same board or space,
// so the two waited on each other until Postgres ended one of them with
// error 40P01.
//
// As draft-save-races.test.ts does, the test holds a row from its own
// connection, so each call stops at a known place, and then lets go.

const db = useTestDatabase({ migrated: true });
const ids = createSeededIds(3821);
const clock = createFakeClock(new Date(NOON));
let appDb: Db;
let watch: Db;
let services: JobServices;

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

const rows = async (text: string, values: unknown[] = []) => (await db.client.query(text, values)).rows;
const waiting = async () =>
  Number((await sql<{ n: string }>`select count(*) as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`.execute(watch)).rows[0]!.n);
async function untilWaiting(n: number): Promise<void> {
  for (let tries = 0; (await waiting()) < n; tries++) {
    if (tries > 4000) throw new Error(`Expected ${n} calls to wait on a lock, and they didn't`);
    await new Promise((resolve) => setImmediate(resolve));
  }
}

/** Runs the calls one after another, each once the one before it waits, while the test holds the rows; then lets go and answers how each ended. */
async function together(hold: string, params: unknown[], calls: (() => Promise<unknown>)[]): Promise<unknown[]> {
  const ends: Promise<unknown>[] = [];
  await db.client.query("begin");
  try {
    await db.client.query(hold, params);
    for (const call of calls) {
      ends.push(call().then((answer) => (typeof answer === "object" ? (answer as { status: string }).status : answer), (error: { code?: string; message: string }) => `${error.code ?? ""} ${error.message}`));
      await untilWaiting(ends.length);
    }
  } finally {
    await db.client.query("rollback");
  }
  return Promise.all(ends);
}

let b: SeededBoard;
let space: string;
beforeEach(async () => {
  // A new day in UTC, so no test meets the limits that another one spent.
  clock.advance(24 * 60 * 60_000);
  b = await seedBoard(db.client, ids);
  space = await addSpace(db.client, ids, b.ana);
  await addSpaceMember(db.client, space, b.ben, "member");
  await db.client.query("update space set ai_on = true where id = $1", [space]);
  await db.client.query("update board set ai_on = true, space_id = $2, general_access = 'space' where id = $1", [b.board, space]);
  for (const person of [b.ana, b.ben]) await appDb.transaction().execute((trx) => grantCredits(trx, { account: person, amount: 5, causedBy: null, at: clock.now() }));
});

const username = async (account: string): Promise<string> => (await rows("select username from account where id = $1", [account]))[0].username;
async function queue(person: string): Promise<string> {
  const started = await startJob(services, { kind: "test", board: b.board, person }, () => {});
  if (started.status !== "started") throw new Error(`The start was refused: ${JSON.stringify(started)}`);
  return started.job.job;
}
const jobNow = async (job: string) =>
  (await rows("select state, ended_reason, (select count(*)::int from credit_ledger l where l.job_id = j.id and l.reason = 'refund') as refunds from ai_job j where id = $1", [job]))[0];
/** Each person's balance is what their ledger adds up to. */
const balances = async () =>
  Object.fromEntries((await rows("select c.account_id, c.balance, (select sum(amount)::int from credit_ledger l where l.account_id = c.account_id) as sum from credit_account c where account_id = any($1)", [[b.ana, b.ben]])).map((row) => [row.account_id === b.ana ? "ana" : "ben", [row.balance, row.sum]]));
const HOLD_CREDITS = "select 1 from credit_account where account_id = $1 for update";

describe("with Delete account at the same moment", () => {
  for (const [what, end, reason] of [
    ["deleting a steelman", () => deleteSteelman(services, b.board, b.ana), "steelman_deleted"],
    ["turning a steelman's AI off", () => setBoardAi(services, b.board, b.ana, false), "ai_off_steelman"],
    ["turning a space's AI off", () => setSpaceAi(services, space, b.ana, { on: false }), "ai_off_space"],
  ] as const) {
    test(`I-08, K-04, M-07: ${what}, while the person whose job it ends deletes their account, finishes both, and the job is refunded once`, async () => {
      const job = await queue(b.ben);
      const name = await username(b.ben);
      // The first call holds the board or the space, and waits for Ben's credits. His deletion holds his account, and waits for what the first holds.
      expect(await together(HOLD_CREDITS, [b.ben], [end, () => deleteAccount(appDb, clock, b.ben, name)])).toEqual(["done", "done"]);
      expect(await jobNow(job)).toEqual({ state: "cancelled", ended_reason: reason, refunds: 1 });
      expect(await balances()).toEqual({ ana: [5, 5], ben: [0, 0] });
      expect((await rows("select deleted_at is not null as gone from account where id = $1", [b.ben]))[0].gone).toBe(true);
    });

    test(`I-08, K-04, M-07: ${what}, while the same person deletes their own account, finishes both`, async () => {
      const job = await queue(b.ben);
      const name = await username(b.ana);
      expect(await together(HOLD_CREDITS, [b.ben], [end, () => deleteAccount(appDb, clock, b.ana, name)])).toEqual(["done", "done"]);
      expect(await jobNow(job)).toEqual({ state: "cancelled", ended_reason: reason, refunds: 1 });
      expect(await balances()).toEqual({ ana: [0, 0], ben: [5, 5] });
      expect(await rows("select 1 from change where actor_id = $1", [b.ana])).toEqual([]);
    });
  }

  test("I-08, K-04, G-03: deleting a steelman, while its space's AI is turned off, finishes both, and the job is refunded once", async () => {
    const job = await queue(b.ben);
    // The deletion holds the board and its job, and waits for Ben's credits. The switch holds the space, and waits for the job.
    expect(await together(HOLD_CREDITS, [b.ben], [() => deleteSteelman(services, b.board, b.ana), () => setSpaceAi(services, space, b.ana, { on: false })])).toEqual(["done", "done"]);
    expect(await jobNow(job)).toEqual({ state: "cancelled", ended_reason: "steelman_deleted", refunds: 1 });
    expect(await balances()).toEqual({ ana: [5, 5], ben: [5, 5] });
  });

  test("I-08, M-07: the Owner erasing a steelman now, while they delete their account, finishes both", async () => {
    await deleteSteelman(services, b.board, b.ana);
    const name = await username(b.ana);
    expect(await together("select 1 from option where board_id = $1 for update", [b.board], [() => eraseSteelman(services, b.board, b.ana), () => deleteAccount(appDb, clock, b.ana, name)])).toEqual(["done", "done"]);
    expect((await rows("select question from board where id = $1", [b.board]))[0].question).toBe("");
  });

  test("I-08, H-01: erasing a steelman, while someone with an invitation to it opens it, finishes both, and lets nobody in", async () => {
    const invitee = await addAccount(db.client, ids, "invitee", { confirmed: true });
    await db.client.query("insert into invite (id, board_id, email, role, invited_by, invited_at) select $1, $2, lower(email), 'voter', $3, $4 from account where id = $5", [ids.itemId(), b.board, b.ana, clock.now(), invitee]);
    // The test holds the invitation, so the one who opens the steelman stops at it, and then the erasure does what it does
    // up to the same invitation.
    const open = () => takeUpInvite(appDb, clock, b.board, invitee).then(() => "done");
    const name = await username(b.ana);
    await db.client.query("delete from board_member where board_id = $1 and role <> 'owner'", [b.board]);
    expect(await together("select 1 from invite where board_id = $1 for update", [b.board], [open, () => deleteAccount(appDb, clock, b.ana, name)])).toEqual(["done", "done"]);
    expect(await rows("select question from board where id = $1", [b.board])).toEqual([{ question: "" }]);
    expect(await rows("select 1 from board_member where board_id = $1", [b.board])).toEqual([]);
    expect(await rows("select 1 from invite where board_id = $1", [b.board])).toEqual([]);
  });

  test("I-08, H-01: someone with an invitation who opens a steelman while it is being erased waits, and isn't let in", async () => {
    const invitee = await addAccount(db.client, ids, "invitee", { confirmed: true });
    await db.client.query("insert into invite (id, board_id, email, role, invited_by, invited_at) select $1, $2, lower(email), 'voter', $3, $4 from account where id = $5", [ids.itemId(), b.board, b.ana, clock.now(), invitee]);
    await db.client.query("delete from board_member where board_id = $1 and role <> 'owner'", [b.board]);
    const name = await username(b.ana);
    const open = () => takeUpInvite(appDb, clock, b.board, invitee).then(() => "done");
    expect(await together("select 1 from option where board_id = $1 for update", [b.board], [() => deleteAccount(appDb, clock, b.ana, name), open])).toEqual(["done", "done"]);
    expect(await rows("select 1 from board_member where board_id = $1", [b.board])).toEqual([]);
  });

  test("M-07: Delete account waits for a vote that is still being saved, though nothing yet says where it is, and takes it back", async () => {
    // Cleo reaches the steelman through its space, so before this vote she has left no mark on it.
    const cleo = await addAccount(db.client, ids, "cleo");
    await addSpaceMember(db.client, space, cleo, "member");
    await db.client.query("update board set link_role = 'voter' where id = $1", [b.board]);
    const name = await username(cleo);
    const before = (await rows("select importance, importance_voters from argument where id = $1", [b.argument]))[0];
    // The vote's row is in, and the vote waits to count it.
    expect(
      await together("select 1 from argument where id = $1 for no key update", [b.argument], [() => setImportance(services, b.board, cleo, b.argument, 1), () => deleteAccount(appDb, clock, cleo, name)]),
    ).toEqual(["done", "done"]);
    expect(await rows("select 1 from importance_vote where account_id = $1", [cleo])).toEqual([]);
    expect((await rows("select importance, importance_voters from argument where id = $1", [b.argument]))[0]).toEqual(before);
  });

  test("M-07, G-07: someone who joins a space while their account is being deleted finds that they can't, and no membership is left", async () => {
    const cleo = await addAccount(db.client, ids, "cleo");
    await db.client.query("update space set visibility = 'public' where id = $1", [space]);
    await db.client.query("insert into sign_in.session (id, account_id, token, expires_at, created_at, updated_at) values ($1, $2, $3, $4, $5, $5)", [ids.itemId(), cleo, ids.itemId(), "2027-06-01T00:00:00Z", NOON]);
    const name = await username(cleo);
    expect(await together("select 1 from sign_in.session where account_id = $1 for update", [cleo], [() => deleteAccount(appDb, clock, cleo, name), () => joinSpace(services, space, cleo)])).toEqual(["done", "not_found"]);
    expect(await rows("select 1 from space_member where account_id = $1", [cleo])).toEqual([]);
  });
});
