import { sql } from "kysely";
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "vitest";
import { DELETED_STEELMAN_KEPT_DAYS } from "@steelman/shared";
import { createSeededIds } from "@steelman/shared/testing";
import { grantCredits } from "../../src/credits.ts";
import { saveSnapshot } from "../../src/check-results.ts";
import { createDatabase } from "../../src/db/database.ts";
import type { Db } from "../../src/db/database.ts";
import { eraseDeletedBoards } from "../../src/deleted-boards.ts";
import { dailyRun } from "../../src/jobs/daily.ts";
import { sendDigests } from "../../src/jobs/digest.ts";
import { DAILY_UNPAID_USD, claimJob, finishJob, recordLateCost, startJob, stopJob } from "../../src/runner/jobs.ts";
import type { JobServices } from "../../src/runner/jobs.ts";
import { useApi } from "../support/api.ts";
import { NOON, addAccount, addMember, seedBoard, write } from "../support/board.ts";
import type { SeededBoard } from "../support/board.ts";
import { useTestDatabase } from "../support/database.ts";
import { addSpace, addSpaceMember } from "../support/space.ts";

// Deleting a steelman (I-08; the builder, December 17: "Build deleting a
// steelman next"). Its Owner deletes it, and it is gone for everyone at once.
// For 30 days the Owner can restore it, and then the daily run erases it with
// the erasure that deleting an account uses. The Owner can also erase one
// sooner, from Recently deleted.

const db = useTestDatabase({ migrated: true });
const api = useApi(db, { seed: 3801 });
const ids = createSeededIds(3802);
const DAY = 86_400_000;
const KEPT = DELETED_STEELMAN_KEPT_DAYS * DAY;

let appDb: Db;
let services: JobServices;
beforeAll(() => {
  // The app's own database role, as in a deployment.
  const url = new URL(db.url);
  url.searchParams.set("options", "-c role=steelman_app");
  appDb = createDatabase(url.href);
  services = { db: appDb, clock: api.clock, ids };
});
afterAll(async () => {
  await appDb.destroy();
});

let b: SeededBoard;
beforeEach(async () => {
  b = await seedBoard(db.client, ids);
  await db.client.query("update board set general_access = 'invited' where id = $1", [b.board]);
});

const rows = async (text: string, values: unknown[] = []) => (await db.client.query(text, values)).rows;
const remove = (who: string | undefined = b.ana, board = b.board) => api.delete(`/api/boards/${board}`, who ? { as: who } : {});
const restore = (who: string | undefined = b.ana, board = b.board) => api.put(`/api/boards/${board}/restore`, who ? { as: who } : {});
const eraseNow = (who: string | undefined = b.ana, board = b.board) => api.delete(`/api/boards/deleted/${board}`, who ? { as: who } : {});
const deleted = async (who: string = b.ana) => (await api.get("/api/boards/deleted", { as: who })).body.boards;
const list = async (who: string) => (await api.get("/api/boards", { as: who })).body;
const seqOf = async (board = b.board) => Number((await rows("select last_seq from board where id = $1", [board]))[0].last_seq);
const usernameOf = async (account: string): Promise<string> => (await rows("select username from account where id = $1", [account]))[0].username;

/** Everything a person wrote on the board that could still be read in the database. */
async function textLeft(board: string): Promise<unknown[]> {
  return rows(
    `select 'question' as what, question as text from board where id = $1 and question <> ''
     union all select 'option', name from option where board_id = $1 and name <> ''
     union all select 'wording', coalesce(wording, context) from version_revision where board_id = $1 and (wording is not null or context is not null)
     union all select 'source', name || locator || finding || backs_up || limits from source where board_id = $1 and name || locator || finding || backs_up || limits <> ''
     union all select 'comment', body from comment where board_id = $1 and body is not null
     union all select 'report', note from report where board_id = $1
     union all select 'snapshot', text from source_snapshot where board_id = $1
     union all select 'focus', focus from ai_job where board_id = $1 and focus is not null
     union all select 'invite', email from invite where board_id = $1`,
    [board],
  );
}
const membersOf = (board: string) => rows("select account_id from board_member where board_id = $1", [board]);

describe("who may delete a steelman", () => {
  for (const closed of [false, true]) {
    test(`I-08, H-03: only its Owner may delete, restore, or erase ${closed ? "a closed steelman" : "an open steelman"}; everyone else is refused and nothing changes`, async () => {
      const others: Record<string, string | undefined> = { contributor: b.ben, "signed out": undefined, "non-member": await addAccount(db.client, ids, "sam", { confirmed: true }) };
      for (const role of ["editor", "voter", "viewer"] as const) {
        others[role] = await addAccount(db.client, ids, role, { confirmed: true });
        await addMember(db.client, b.board, others[role]!, role);
      }
      if (closed) await api.put(`/api/boards/${b.board}/closed`, { as: b.ana });
      const as = (who: string | undefined) => (who ? { as: who } : {});
      const before = await seqOf();
      for (const [persona, who] of Object.entries(others)) {
        for (const answer of [await api.delete(`/api/boards/${b.board}`, as(who)), await api.put(`/api/boards/${b.board}/restore`, as(who))]) expect(answer.status, persona).toBe(who === undefined ? 401 : 403);
      }
      expect(await seqOf()).toBe(before);
      expect((await remove()).body).toMatchObject({ status: "done" });
      // Once it is deleted, nobody but the Owner learns anything from a write to it: it answers as a missing one does.
      for (const [persona, who] of Object.entries(others)) {
        expect((await api.put(`/api/boards/${b.board}/restore`, as(who))).status, persona).toBe(404);
        expect((await api.delete(`/api/boards/deleted/${b.board}`, as(who))).status, persona).toBe(404);
      }
      expect((await restore()).body).toMatchObject({ status: "done" });
      // Deleting is the way to Recently deleted, so one that isn't there can't be erased.
      expect((await eraseNow()).status).toBe(404);
      expect((await list(b.ana)).boards).toHaveLength(1);
    });
  }

  test("I-08: no steelman by that ID is not found, and Recently deleted is for someone signed in", async () => {
    expect((await remove(b.ana, "nosuchboard1")).status).toBe(404);
    expect((await api.get("/api/boards/deleted")).status).toBe(401);
  });

  test("I-08: deleting twice and restoring twice each leave what doing it once does", async () => {
    expect((await remove()).body).toMatchObject({ status: "done" });
    const seq = await seqOf();
    api.clock.advance(1000);
    expect((await remove()).body).toEqual({ status: "already_done" });
    expect(await seqOf()).toBe(seq);
    expect(await deleted()).toHaveLength(1);
    expect((await restore()).body).toMatchObject({ status: "done" });
    expect((await restore()).body).toEqual({ status: "already_done" });
    expect(await deleted()).toEqual([]);
  });

  test("I-08, G-05: in a space, the steelman's own Owner deletes it, and the space's Owner can't", async () => {
    const lead = await addAccount(db.client, ids, "lead", { confirmed: true });
    const space = await addSpace(db.client, ids, lead);
    await addSpaceMember(db.client, space, b.ana, "member");
    await db.client.query("update board set space_id = $2, general_access = 'space' where id = $1", [b.board, space]);
    expect((await remove(lead)).status).toBe(403);
    expect((await list(lead)).boards).toHaveLength(1);
    expect((await remove()).status).toBe(200);
    expect((await list(lead)).boards).toEqual([]);
    expect((await api.get(`/api/boards/${b.board}`, { as: lead })).body).toEqual({ reason: "deleted" });
    expect(await deleted(lead)).toEqual([]);
  });
});

describe("while a steelman is deleted", () => {
  test("I-08, M-06: its link says it was deleted to the people who could open it, and nothing to anyone else", async () => {
    const stranger = await addAccount(db.client, ids, "stranger", { confirmed: true });
    const invitee = await addAccount(db.client, ids, "invitee", { confirmed: true });
    await api.post(`/api/boards/${b.board}/invites`, { as: b.ana, body: { email: `${await usernameOf(invitee)}@example.test`, role: "voter" } });
    await remove();
    for (const path of ["", "/changes?after=0", "/people", "/history", `/comments/${ids.itemId()}`]) {
      for (const who of [b.ana, b.ben, invitee]) expect(await api.get(`/api/boards/${b.board}${path}`, { as: who }), path).toEqual({ status: 404, body: { reason: "deleted" } });
      expect(await api.get(`/api/boards/${b.board}${path}`, { as: stranger }), path).toEqual({ status: 404, body: { reason: "not_found" } });
      expect(await api.get(`/api/boards/${b.board}${path}`), path).toEqual({ status: 404, body: { reason: "not_found" } });
    }
    expect((await api.get(`/api/boards/${b.board}/versions/${b.version}/check`, { as: b.ben })).status).toBe(404);
    // Nobody is added by looking, and the invitation waits in case the steelman is restored.
    expect((await membersOf(b.board)).map((row) => row.account_id).sort()).toEqual([b.ana, b.ben].sort());
    await restore();
    expect((await api.get(`/api/boards/${b.board}`, { as: invitee })).body.role).toBe("voter");
  });

  test("I-08, H-02: a link that let anyone in lets nobody in, and says it was deleted", async () => {
    await db.client.query("update board set general_access = 'link' where id = $1", [b.board]);
    const visitor = await addAccount(db.client, ids, "visitor", { confirmed: true });
    await remove();
    expect((await api.get(`/api/boards/${b.board}`, { as: visitor })).body).toEqual({ reason: "deleted" });
    expect(await membersOf(b.board)).toHaveLength(2);
  });

  test("I-08: every write is refused and changes nothing", async () => {
    const comment = ids.itemId();
    await api.post(`/api/boards/${b.board}/comments`, { as: b.ben, body: { id: comment, body: "Nice." } });
    await remove();
    const before = await seqOf();
    const base = `/api/boards/${b.board}`;
    const writes: [string, () => Promise<{ status: number }>][] = [
      ["vote", () => api.put(`${base}/arguments/${b.argument}/importance`, { as: b.ana, body: { value: 1 } })],
      ["wording vote", () => api.put(`${base}/versions/${b.version}/articulation`, { as: b.ana, body: { value: 1 } })],
      ["assess", () => api.put(`${base}/versions/${b.version}/assessment`, { as: b.ana, body: { rev: 1, supported: true } })],
      ["agree", () => api.put(`${base}/options/${b.yes}/agreement`, { as: b.ana, body: { agree: true } })],
      ["argument", () => api.post(`${base}/arguments`, { as: b.ana, body: { id: ids.itemId(), optionId: b.yes, versionId: ids.itemId(), wording: "Late.", context: "" } })],
      ["edit", () => api.put(`${base}/versions/${b.version}`, { as: b.ana, body: { baseRev: 1, wording: "Late.", context: "" } })],
      ["delete wording", () => api.delete(`${base}/versions/${b.version}`, { as: b.ana })],
      ["rename", () => api.put(`${base}/question`, { as: b.ana, body: { question: "New?" } })],
      ["access", () => api.put(`${base}/access`, { as: b.ana, body: { general: "link", linkRole: "viewer" } })],
      ["close", () => api.put(`${base}/closed`, { as: b.ana })],
      ["reopen", () => api.delete(`${base}/closed`, { as: b.ana })],
      ["closing", () => api.put(`${base}/closing`, { as: b.ana, body: { closesAt: null } })],
      ["AI", () => api.put(`${base}/ai`, { as: b.ana, body: { on: true } })],
      ["invite", () => api.post(`${base}/invites`, { as: b.ana, body: { username: "someone", role: "voter" } })],
      ["comment", () => api.post(`${base}/comments`, { as: b.ben, body: { id: ids.itemId(), body: "Late." } })],
      ["delete comment", () => api.delete(`${base}/comments/${comment}`, { as: b.ben })],
      ["report", () => api.put(`${base}/versions/${b.version}/report`, { as: b.ben, body: { reason: "spam", note: "" } })],
      ["option", () => api.post(`${base}/options`, { as: b.ana, body: { id: ids.itemId(), name: "Maybe" } })],
    ];
    for (const [name, send] of writes) expect((await send()).status, name).toBe(404);
    expect(await seqOf()).toBe(before);
  });

  test("I-08, E-03, L-03, L-09: it leaves everyone's list, profiles, and statistics, and restoring brings them back as they were", async () => {
    await api.put(`/api/boards/${b.board}/arguments/${b.argument}/importance`, { as: b.ben, body: { value: 1 } });
    const before = {
      read: (await api.get(`/api/boards/${b.board}`, { as: b.ben })).body,
      profile: (await api.get(`/api/people/${await usernameOf(b.ana)}`, { as: b.ben })).body,
      statistics: (await api.get("/api/account/statistics", { as: b.ana })).body,
    };
    expect(before.profile.arguments.length).toBeGreaterThan(0);
    expect(before.statistics.arguments).toBeGreaterThan(0);
    await remove();
    expect((await list(b.ana)).boards).toEqual([]);
    expect((await list(b.ben)).boards).toEqual([]);
    expect((await api.get(`/api/people/${await usernameOf(b.ana)}`, { as: b.ben })).body).toMatchObject({ arguments: [], wordings: [], sources: [] });
    expect((await api.get("/api/account/statistics", { as: b.ana })).body).toMatchObject({ arguments: 0, wordings: 0, sources: 0, boards: 0 });
    await restore();
    const after = (await api.get(`/api/boards/${b.board}`, { as: b.ben })).body;
    expect({ ...after, board: { ...after.board, seq: 0 } }).toEqual({ ...before.read, board: { ...before.read.board, seq: 0 } });
    expect((await api.get(`/api/people/${await usernameOf(b.ana)}`, { as: b.ben })).body).toEqual(before.profile);
    expect((await api.get("/api/account/statistics", { as: b.ana })).body).toEqual(before.statistics);
  });

  test("I-08, G-05, H-01: restoring brings back its space and an invitation that nobody has taken up yet", async () => {
    const lead = await addAccount(db.client, ids, "lead", { confirmed: true });
    const invitee = await addAccount(db.client, ids, "invitee", { confirmed: true });
    const space = await addSpace(db.client, ids, lead);
    await addSpaceMember(db.client, space, b.ana, "member");
    await db.client.query("update board set space_id = $2, general_access = 'space' where id = $1", [b.board, space]);
    await api.post(`/api/boards/${b.board}/invites`, { as: b.ana, body: { email: `${await usernameOf(invitee)}@example.test`, role: "voter" } });
    await remove();
    await restore();
    expect((await list(lead)).boards).toMatchObject([{ id: b.board, space }]);
    expect((await api.get(`/api/boards/${b.board}`, { as: invitee })).body).toMatchObject({ role: "voter" });
  });

  test("I-08, E-03: a restored steelman keeps its place in everyone's list, between one changed after it and one changed before it", async () => {
    const older = await seedBoard(db.client, ids);
    const newer = await seedBoard(db.client, ids);
    for (const s of [older, newer]) {
      await addMember(db.client, s.board, b.ana, "editor");
      await addMember(db.client, s.board, b.ben, "voter");
    }
    for (const s of [older, b, newer]) {
      api.clock.advance(1000);
      expect((await api.put(`/api/boards/${s.board}/arguments/${s.argument}/importance`, { as: b.ben, body: { value: 1 } })).status).toBe(200);
    }
    const order = async (who: string) => (await list(who)).boards.map((board: { id: string; changedAt: string }) => [board.id, board.changedAt]);
    const before = [await order(b.ana), await order(b.ben)];
    expect(before[0]!.map(([id]: [string]) => id)).toEqual([newer.board, b.board, older.board]);
    api.clock.advance(DAY);
    await remove();
    api.clock.advance(DAY);
    await restore();
    expect([await order(b.ana), await order(b.ben)]).toEqual(before);
  });

  test("I-08: the Owner's list says how many are in Recently deleted, only when there are some, and it lists each with when it goes", async () => {
    expect(await list(b.ana)).not.toHaveProperty("deleted");
    await remove();
    const at = api.clock.now();
    expect((await list(b.ana)).deleted).toBe(1);
    expect(await list(b.ben)).not.toHaveProperty("deleted");
    expect(await deleted()).toEqual([
      { id: b.board, question: "Should our library open on Sundays?", deletedAt: at.toISOString(), erasedAt: new Date(at.getTime() + KEPT).toISOString() },
    ]);
    expect(await deleted(b.ben)).toEqual([]);
  });

  test("I-08, L-07: the daily email says nothing about it, neither a reply nor a closing time", async () => {
    const standing = await seedBoard(db.client, ids);
    /** Someone with a reply to their comment on the board, which closes within the day. */
    const reader = async (board: string, owner: string) => {
      const id = await addAccount(db.client, ids, "digest", { confirmed: true });
      await addMember(db.client, board, id, "voter");
      const first = ids.itemId();
      await api.post(`/api/boards/${board}/comments`, { as: id, body: { id: first, body: "Is this so?" } });
      await api.post(`/api/boards/${board}/comments`, { as: owner, body: { id: ids.itemId(), parentId: first, body: "It is." } });
      await api.put(`/api/boards/${board}/closing`, { as: owner, body: { closesAt: new Date(api.clock.now().getTime() + DAY / 2).toISOString() } });
      return `${await usernameOf(id)}@example.test`;
    };
    const there = await reader(standing.board, standing.ana);
    const gone = await reader(b.board, b.ana);
    await remove();
    const sent: string[] = [];
    const digest = { sender: { sendDigest: async (to: string) => void sent.push(to) }, origin: "https://example.test", secret: "a-secret-for-this-test-only-0123456789" };
    api.clock.advance(1000);
    await sendDigests({ db: appDb, clock: api.clock }, digest);
    expect(sent).toContain(there);
    expect(sent).not.toContain(gone);
  });

  test("I-08, I-05: a closing time that passes while it is deleted writes nothing", async () => {
    await api.put(`/api/boards/${b.board}/closing`, { as: b.ana, body: { closesAt: new Date(api.clock.now().getTime() + DAY).toISOString() } });
    await remove();
    const before = await seqOf();
    api.clock.advance(2 * DAY);
    await dailyRun(appDb, api.clock);
    expect(await seqOf()).toBe(before);
  });

  test("I-08, G-07: one shared with a space that is made public while it is deleted comes back open only to invited people", async () => {
    const lead = await addAccount(db.client, ids, "lead", { confirmed: true });
    const space = await addSpace(db.client, ids, lead);
    await addSpaceMember(db.client, space, b.ana, "member");
    await db.client.query("update board set space_id = $2, general_access = 'space' where id = $1", [b.board, space]);
    await remove();
    expect((await api.get(`/api/spaces/${space}/visibility`, { as: lead })).body.unshared).toBe(0);
    expect((await api.put(`/api/spaces/${space}/visibility`, { as: lead, body: { visibility: "public" } })).status).toBe(200);
    await restore();
    expect((await api.get(`/api/boards/${b.board}`, { as: b.ana })).body.access.general).toBe("invited");
    expect((await api.get(`/api/boards/${b.board}`, { as: lead })).status).toBe(403);
  });

  test("I-08, M-09: an account that deletes its last steelman is never given an example one for it", async () => {
    await db.client.query("update account set starter_given = false where id = $1", [b.ana]);
    await remove();
    expect((await rows("select starter_given from account where id = $1", [b.ana]))[0].starter_given).toBe(true);
  });
});

describe("AI jobs on a steelman that is deleted", () => {
  test("I-08, K-04: queued and running jobs stop, each person's credit comes back once, and a run that ends later saves nothing", async () => {
    await db.client.query("update board set ai_on = true where id = $1", [b.board]);
    const balance = async (person: string) => (await rows("select balance from credit_account where account_id = $1", [person]))[0].balance;
    const start = async (person: string) => {
      await appDb.transaction().execute((trx) => grantCredits(trx, { account: person, amount: 5, causedBy: null, at: api.clock.now() }));
      const answer = await startJob(services, { kind: "test", board: b.board, person });
      if (answer.status !== "started") throw new Error(JSON.stringify(answer));
      return answer.job.job;
    };
    const queued = await start(b.ana);
    const running = await start(b.ben);
    expect(await claimJob(services, running)).toBe("claimed");
    expect([await balance(b.ana), await balance(b.ben)]).toEqual([4, 4]);

    await remove();

    expect(await rows("select id, state, ended_reason from ai_job where board_id = $1 order by created_at, id", [b.board])).toEqual(
      expect.arrayContaining([queued, running].map((id) => ({ id, state: "cancelled", ended_reason: "steelman_deleted" }))),
    );
    expect([await balance(b.ana), await balance(b.ben)]).toEqual([5, 5]);
    expect(await finishJob(services, running, { costUsd: 0.001, model: "test" })).toEqual({ status: "not_running" });
    expect(await claimJob(services, queued)).toBe("not_queued");
    expect(await startJob(services, { kind: "test", board: b.board, person: b.ana })).toMatchObject({ status: "refused", reason: "not_found" });
    await restore();
    expect([await balance(b.ana), await balance(b.ben)]).toEqual([5, 5]);
    expect(await rows("select count(*)::int as n from credit_ledger where reason = 'refund' and job_id = any($1)", [[queued, running]])).toEqual([{ n: 2 }]);
  });

  test("I-08, K-04: a start and a deletion sent together never leave a job on a deleted steelman, or a credit spent on one", async () => {
    for (let round = 0; round < 6; round++) {
      const s = await seedBoard(db.client, ids);
      await db.client.query("update board set ai_on = true where id = $1", [s.board]);
      await appDb.transaction().execute((trx) => grantCredits(trx, { account: s.ben, amount: 5, causedBy: null, at: api.clock.now() }));
      const start = () => startJob(services, { kind: "test", board: s.board, person: s.ben });
      if (round % 2) await Promise.all([remove(s.ana, s.board), start()]);
      else await Promise.all([start(), remove(s.ana, s.board)]);
      expect(await rows("select 1 from ai_job where board_id = $1 and state in ('queued', 'running')", [s.board])).toEqual([]);
      expect((await rows("select balance from credit_account where account_id = $1", [s.ben]))[0].balance).toBe(5);
    }
  });

  // The day's allowance of unpaid jobs (K-04, December 16), and a job that a deletion ended.
  const spendTheDay = async (person: string) => {
    api.clock.advance(DAY);
    await db.client.query("update board set ai_on = true where id = $1", [b.board]);
    await appDb.transaction().execute((trx) => grantCredits(trx, { account: person, amount: 5, causedBy: null, at: api.clock.now() }));
    const answer = await startJob(services, { kind: "test", board: b.board, person });
    if (answer.status !== "started") throw new Error(JSON.stringify(answer));
    await claimJob(services, answer.job.job);
    await remove();
    // Its run was out, and it records what it spent once it ends.
    await recordLateCost(services, answer.job.job, DAILY_UNPAID_USD);
    await restore();
    return startJob(services, { kind: "test", board: b.board, person });
  };

  test("I-08, K-04: a job that someone else's deletion ended doesn't count toward the asker's unpaid jobs for the day", async () => {
    expect(await spendTheDay(b.ben)).toMatchObject({ status: "started" });
  });

  /** A steelman of Ana's with AI on, where Ben may ask. */
  const anasSteelman = async () => {
    const s = await seedBoard(db.client, ids);
    await db.client.query("update board set ai_on = true where id = $1", [s.board]);
    await db.client.query("update board_member set account_id = $2 where board_id = $1 and role = 'owner'", [s.board, b.ana]);
    await addMember(db.client, s.board, b.ben, "editor");
    return s.board;
  };
  const startOn = (board: string, person: string) => startJob(services, { kind: "test", board, person });
  /** Starts this many of the person's jobs, then has Ana delete the steelman while they run, each having cost this much. */
  const endedByAna = async (board: string, person: string, costs: number[]) => {
    const jobs: string[] = [];
    while (jobs.length < costs.length) {
      const answer = await startOn(board, person);
      if (answer.status !== "started") return answer;
      await claimJob(services, answer.job.job);
      jobs.push(answer.job.job);
    }
    api.clock.advance(1000);
    expect((await remove(b.ana, board)).status).toBe(200);
    for (const [index, job] of jobs.entries()) await recordLateCost(services, job, costs[index]!);
    await restore(b.ana, board);
    return { status: "started" };
  };
  const newDay = async () => {
    api.clock.advance(DAY);
    for (const person of [b.ana, b.ben]) await appDb.transaction().execute((trx) => grantCredits(trx, { account: person, amount: 20, causedBy: null, at: api.clock.now() }));
  };

  test("I-08, K-04: only the first deletion by someone else in a day is excused, however many of the person's jobs it ended, and tomorrow there is one again", async () => {
    await newDay();
    const board = await anasSteelman();
    await endedByAna(board, b.ben, [DAILY_UNPAID_USD, DAILY_UNPAID_USD]);
    // The first is excused whole. The second counts, and one more job is refused.
    expect(await endedByAna(board, b.ben, [DAILY_UNPAID_USD])).toEqual({ status: "started" });
    expect(await startOn(board, b.ben)).toEqual({ status: "refused", reason: "unpaid_limit" });
    await newDay();
    expect(await endedByAna(board, b.ben, [DAILY_UNPAID_USD])).toEqual({ status: "started" });
    expect(await startOn(board, b.ben)).toMatchObject({ status: "started" });
  });

  test("I-08, K-04: two people who start and delete in turn are refused, on one steelman or on a new one each time", async () => {
    for (const fresh of [false, true]) {
      await newDay();
      let board = await anasSteelman();
      const answers: string[] = [];
      let ran = 0;
      for (let round = 0; round < 8; round++) {
        if (fresh) board = await anasSteelman();
        const answer = await endedByAna(board, b.ben, [0.2]);
        answers.push(answer.status === "started" ? "started" : (answer as { reason: string }).reason);
        if (answer.status === "started") ran++;
        else break;
      }
      // One excused, then three that cost 60 cents together, as three jobs that Ben stopped himself would.
      expect(answers, fresh ? "new steelmen" : "one steelman").toEqual(["started", "started", "started", "started", "unpaid_limit"]);
      expect(ran).toBe(4);
    }
  });

  test("I-08, K-04: a job that the asker's own deletion ended counts, so deleting and restoring doesn't run AI for nothing", async () => {
    expect(await spendTheDay(b.ana)).toEqual({ status: "refused", reason: "unpaid_limit" });
    // Deleting it again, or someone else's deletion, later, doesn't take that back.
    api.clock.advance(1000);
    await remove();
    await restore();
    expect(await startJob(services, { kind: "test", board: b.board, person: b.ana })).toEqual({ status: "refused", reason: "unpaid_limit" });
    // Nor does erasing it: the person is still refused on another steelman that day.
    await remove();
    await eraseNow();
    const other = await seedBoard(db.client, ids);
    await db.client.query("update board set ai_on = true where id = $1", [other.board]);
    await addMember(db.client, other.board, b.ana, "editor");
    expect(await startJob(services, { kind: "test", board: other.board, person: b.ana })).toEqual({ status: "refused", reason: "unpaid_limit" });
  });

  test("I-08, K-04: a job the asker stopped themselves still counts after someone else deletes the steelman", async () => {
    api.clock.advance(DAY);
    await db.client.query("update board set ai_on = true where id = $1", [b.board]);
    await appDb.transaction().execute((trx) => grantCredits(trx, { account: b.ben, amount: 5, causedBy: null, at: api.clock.now() }));
    const answer = await startJob(services, { kind: "test", board: b.board, person: b.ben });
    if (answer.status !== "started") throw new Error(JSON.stringify(answer));
    await claimJob(services, answer.job.job);
    await stopJob(services, answer.job.job, b.ben);
    await recordLateCost(services, answer.job.job, DAILY_UNPAID_USD);
    await remove();
    await restore();
    expect(await startJob(services, { kind: "test", board: b.board, person: b.ben })).toEqual({ status: "refused", reason: "unpaid_limit" });
  });
});

/** Words a person or an AI job left on the steelman, each planted once, in every place that holds some. */
const PLANTED = ["question", "option", "wording", "context", "source-name", "source-link", "source-finding", "source-backs", "source-limits", "comment", "report", "invited", "focus", "asked-address", "final-address", "page-text", "quote", "basis", "result-limits"].map((what) => `zq-${what}-zq`);
/** The tables whose rows go with the steelman, and those whose rows stay, with their words taken out (invariant 6). */
const ERASED = ["ai_result", "ai_result_source", "source_snapshot", "importance_vote", "combine_vote", "articulation_vote", "assessment", "case_vote", "report", "comment_report", "board_member", "invite"];
const ROWS_STAY = ["option", "argument", "version", "version_revision", "source", "revision_source", "comment", "published_order", "change", "ai_job"];

/** Ben's marks on the steelman, and planted words, in every table that names one. */
async function fill(): Promise<void> {
  const at = `/api/boards/${b.board}`;
  const ok = async (answer: Promise<{ status: number; body: unknown }>) => {
    const { status, body } = await answer;
    expect(status, JSON.stringify(body)).toBe(200);
  };
  await ok(api.put(`${at}/arguments/${b.argument}/importance`, { as: b.ben, body: { value: 1 } }));
  await ok(api.put(`${at}/versions/${b.version}/articulation`, { as: b.ben, body: { value: 1 } }));
  await ok(api.put(`${at}/versions/${b.version}/assessment`, { as: b.ben, body: { rev: 1, supported: true } }));
  await ok(api.put(`${at}/options/${b.yes}/agreement`, { as: b.ben, body: { agree: true } }));
  await ok(api.post(`${at}/comments`, { as: b.ben, body: { id: ids.itemId(), body: "zq-comment-zq" } }));
  // Ben reports Ana's comment (J-01, migration 0040): a comment report holds no words, only a reason.
  const anas = ids.itemId();
  await ok(api.post(`${at}/comments`, { as: b.ana, body: { id: anas, body: "zq-comment-zq" } }));
  await ok(api.put(`${at}/comments/${anas}/report`, { as: b.ben, body: { reason: "spam" } }));
  await ok(api.put(`${at}/versions/${b.version}/report`, { as: b.ben, body: { reason: "other", note: "zq-report-zq" } }));
  await ok(api.post(`${at}/invites`, { as: b.ana, body: { email: `zq-invited-zq@${ids.itemId().toLowerCase().replace(/[^a-z0-9]/g, "x")}.test`, role: "voter" } }));
  const job = ids.itemId();
  await write(db.client, b.board, async (seq) => {
    await db.client.query("update board set question = 'zq-question-zq' where id = $1", [b.board]);
    await db.client.query("update option set name = 'zq-option-zq', changed_seq = $2 where id = $1", [b.yes, seq]);
    await db.client.query("insert into version_revision (version_id, board_id, rev, wording, context, why, created_by, created_at) values ($1, $2, 2, 'zq-wording-zq', 'zq-context-zq', 'edited', $3, $4)", [b.version, b.board, b.ana, NOON]);
    await db.client.query(
      "update source set name = 'zq-source-name-zq', locator = 'zq-source-link-zq', finding = 'zq-source-finding-zq', backs_up = 'zq-source-backs-zq', limits = 'zq-source-limits-zq', changed_seq = $2 where id = $1",
      [b.source, seq],
    );
    await db.client.query("insert into combine_vote (board_id, seq, account_id, from_id, into_id, from_value, into_value, after_value, asked_again) values ($1, $2, $3, $4, $4, 1, null, 1, false)", [b.board, seq, b.ben, b.argument]);
    // A check that ended, its page, and its result; and a draft still queued, with the asker's note.
    await db.client.query("insert into ai_job (id, kind, board_id, version_id, rev, asked_by, price, price_version, cost_cap_usd, cost_usd, state, created_at, ended_at) values ($1, 'check', $2, $3, 1, $4, 1, 'v1', 0.01, 0.001, 'done', $5, $5)", [job, b.board, b.version, b.ben, NOON]);
    await db.client.query("insert into ai_job (id, kind, board_id, argument_id, asked_by, price, price_version, cost_cap_usd, state, created_at, focus) values ($1, 'wording_draft', $2, $3, $4, 1, 'v1', 0.01, 'queued', $5, 'zq-focus-zq')", [ids.itemId(), b.board, b.argument, b.ben, api.clock.now()]);
    const snapshot = await saveSnapshot(appDb, {
      board: b.board,
      source: b.source,
      askedUrl: "https://example.test/zq-asked-address-zq",
      finalUrl: "https://example.test/zq-final-address-zq",
      fetchedAt: api.clock.now(),
      status: 200,
      contentType: "text/html",
      sizeBytes: 4,
      read: true,
      notReadReason: null,
      textHash: "x",
      text: "zq-page-text-zq",
    });
    await db.client.query("insert into ai_result (job_id, board_id, version_id, rev, verdict, sources_given, sources_unread, model, prompt_fingerprint, created_at, changed_seq) values ($1, $2, $3, 1, 'supports', 1, 0, 'test', 'x', $4, $5)", [job, b.board, b.version, NOON, seq]);
    await db.client.query("insert into ai_result_source (job_id, board_id, position, source_id, snapshot_id, outcome, quote, basis, limits) values ($1, $2, 1, $3, $4, 'supports', 'zq-quote-zq', 'zq-basis-zq', 'zq-result-limits-zq')", [job, b.board, b.source, snapshot]);
  });
}

/** Every table that names a steelman, read from the database itself, so a new one fails here until someone decides what erasing does to it. */
const boardTables = async (): Promise<string[]> =>
  (await rows("select table_name as name from information_schema.columns where table_schema = 'public' and column_name = 'board_id' order by 1")).map((row) => row.name);
async function countsOf(board: string): Promise<Record<string, number>> {
  const counts: Record<string, number> = {};
  for (const table of await boardTables()) counts[table] = (await rows(`select count(*)::int as n from ${table} where board_id = $1`, [board]))[0].n;
  return counts;
}
/** The planted words still held anywhere on the steelman, whatever the column. */
async function wordsLeft(board: string): Promise<string[]> {
  let held = (await rows("select b::text as row from board b where id = $1", [board]))[0].row as string;
  for (const table of await boardTables()) held += (await rows(`select coalesce(string_agg(t::text, ' '), '') as row from ${table} t where board_id = $1`, [board]))[0].row;
  return PLANTED.filter((word) => held.includes(word)).sort();
}
/** What the votes on it add up to, in the columns that keep count. */
const talliesOf = async (board: string) =>
  (
    await rows(
      `select (select sum(abs(importance) + importance_voters)::int from argument where board_id = $1) as arguments,
              (select sum(abs(articulation) + articulation_voters + yes + no)::int from version where board_id = $1) as versions,
              (select sum(agree_voters + strongest_yes + strongest_no)::int from option where board_id = $1) as options`,
      [board],
    )
  )[0];
async function expectErased(board: string): Promise<void> {
  expect(await wordsLeft(board)).toEqual([]);
  expect(await textLeft(board)).toEqual([]);
  const counts = await countsOf(board);
  for (const table of ERASED) expect(counts[table], table).toBe(0);
  expect(await talliesOf(board)).toEqual({ arguments: 0, versions: 0, options: 0 });
  // Who did what and when stays, and so do the jobs.
  expect(counts.change).toBeGreaterThan(0);
  expect(counts.ai_job).toBe(2);
}

describe("after 30 days", () => {
  test("I-08, M-07: the test's steelman has a row in every table that erasing one empties, and words everywhere a person can leave them", async () => {
    await fill();
    const counts = await countsOf(b.board);
    expect(Object.keys(counts).sort()).toEqual([...ERASED, ...ROWS_STAY].sort());
    for (const table of ERASED) expect(counts[table], table).toBeGreaterThan(0);
    expect(await wordsLeft(b.board)).toEqual([...PLANTED].sort());
    for (const [what, tally] of Object.entries(await talliesOf(b.board))) expect(tally, what).toBeGreaterThan(0);
  });

  test("I-08, M-07: the daily run erases it with everything on it, and not a moment sooner; its link then answers as a missing one", async () => {
    await fill();
    const kept = await seedBoard(db.client, ids);
    await remove();
    api.clock.advance(KEPT - 1);
    await dailyRun(appDb, api.clock);
    expect(await textLeft(b.board)).not.toEqual([]);
    expect(await deleted()).toHaveLength(1);

    api.clock.advance(1);
    // Its time is up, though the daily run hasn't come yet.
    expect(await deleted()).toEqual([]);
    expect((await restore()).status).toBe(404);
    // Other tests in this file leave deleted steelmen behind too.
    expect((await dailyRun(appDb, api.clock)).boardsErased).toBeGreaterThanOrEqual(1);

    await expectErased(b.board);
    expect(await textLeft(kept.board)).not.toEqual([]);
    for (const who of [b.ana, b.ben]) expect((await api.get(`/api/boards/${b.board}`, { as: who })).body).toEqual({ reason: "not_found" });
    expect((await remove()).status).toBe(404);
    expect((await restore()).status).toBe(404);
    // Once is enough: the next run finds nothing to erase.
    expect(await eraseDeletedBoards({ db: appDb, clock: api.clock })).toBe(0);
  });

  test("I-08, M-07: the Owner erases one now, and nothing brings it back", async () => {
    await fill();
    await remove();
    expect((await eraseNow()).body).toMatchObject({ status: "done" });
    await expectErased(b.board);
    expect(await deleted()).toEqual([]);
    expect((await restore()).status).toBe(404);
    expect((await eraseNow()).status).toBe(404);
    expect((await api.get(`/api/boards/${b.board}`, { as: b.ben })).body).toEqual({ reason: "not_found" });
  });

  test("I-08: one that its Owner restores while the daily run waits for it isn't erased", async () => {
    await fill();
    await remove();
    api.clock.advance(KEPT);
    const words = await wordsLeft(b.board);
    // The run has listed it and waits for the steelman, which the test holds as a restore does, and lets go once it is back.
    await db.client.query("begin");
    await db.client.query("select take_change_number($1)", [b.board]);
    const run = eraseDeletedBoards({ db: appDb, clock: api.clock });
    const watch = createDatabase(db.url);
    try {
      for (let tries = 0; ; tries++) {
        const waits = await sql<{ n: string }>`select count(*) as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`.execute(watch);
        if (Number(waits.rows[0]!.n) > 0) break;
        if (tries > 4000) throw new Error("Expected the daily run to wait for the steelman, and it didn't");
        await new Promise((resolve) => setImmediate(resolve));
      }
      await db.client.query("update board set deleted_at = null, trashed_at = null where id = $1", [b.board]);
    } finally {
      await db.client.query("commit");
      await watch.destroy();
    }
    expect(await run).toBe(0);
    expect(await wordsLeft(b.board)).toEqual(words);
    expect((await list(b.ana)).boards).toHaveLength(1);
  });

  test("I-08, J-06: an Owner who is suspended can't restore it, and it is erased after its 30 days all the same", async () => {
    await fill();
    await remove();
    await db.client.query("update account set suspended_at = $2 where id = $1", [b.ana, api.clock.now()]);
    // They are signed out, and to someone signed out a deleted steelman isn't there.
    expect((await restore()).status).toBe(404);
    expect((await api.get("/api/boards/deleted", { as: b.ana })).status).toBe(401);
    api.clock.advance(KEPT);
    expect(await eraseDeletedBoards({ db: appDb, clock: api.clock })).toBe(1);
    await expectErased(b.board);
  });

  test("I-08: a restored steelman isn't erased, and deleting it again starts the 30 days again", async () => {
    await remove();
    api.clock.advance(20 * DAY);
    await restore();
    api.clock.advance(20 * DAY);
    expect(await eraseDeletedBoards({ db: appDb, clock: api.clock })).toBe(0);
    await remove();
    api.clock.advance(20 * DAY);
    expect(await eraseDeletedBoards({ db: appDb, clock: api.clock })).toBe(0);
    expect((await restore()).status).toBe(200);
  });
});

describe("accounts and a deleted steelman", () => {
  const deleteAccount = async (who: string) => api.post("/api/account/delete", { as: who, body: { username: await usernameOf(who) } });

  test("I-08, M-07: deleting the Owner's account erases it at once and hands it to nobody, though an editor is there to take it", async () => {
    const editor = await addAccount(db.client, ids, "eve", { confirmed: true });
    await addMember(db.client, b.board, editor, "editor");
    const lead = await addAccount(db.client, ids, "lead", { confirmed: true });
    const space = await addSpace(db.client, ids, lead);
    await addSpaceMember(db.client, space, b.ana, "member");
    await db.client.query("update board set space_id = $2, general_access = 'space' where id = $1", [b.board, space]);
    await fill();
    await remove();
    expect((await deleteAccount(b.ana)).status).toBe(200);
    await expectErased(b.board);
    for (const who of [editor, lead]) {
      expect((await list(who)).boards).toEqual([]);
      expect(await deleted(who)).toEqual([]);
      expect((await api.get(`/api/boards/${b.board}`, { as: who })).body).toEqual({ reason: "not_found" });
    }
  });

  test("I-08, M-07: deleting another member's account takes their part off it, and the Owner can still restore it", async () => {
    await api.put(`/api/boards/${b.board}/arguments/${b.argument}/importance`, { as: b.ben, body: { value: 1 } });
    await remove();
    expect((await deleteAccount(b.ben)).status).toBe(200);
    expect((await restore()).status).toBe(200);
    const read = (await api.get(`/api/boards/${b.board}`, { as: b.ana })).body;
    expect(read.arguments.find((argument: { id: string }) => argument.id === b.argument).importance).toBe(0);
  });

  test("I-08, M-07: Download your data lists it while it exists and says when it was deleted and will be erased, and not once it is erased", async () => {
    const exported = async (who: string) => (await api.get("/api/account/data", { as: who })).body.boards;
    expect((await exported(b.ana))[0]).not.toHaveProperty("deleted");
    await remove();
    const at = api.clock.now();
    const entry = { deleted: at.toISOString(), erasedAfter: new Date(at.getTime() + KEPT).toISOString() };
    expect(await exported(b.ana)).toEqual([expect.objectContaining({ board: b.board, role: "owner", ...entry, asked: expect.objectContaining({ question: "Should our library open on Sundays?" }) })]);
    expect(await exported(b.ben)).toEqual([expect.objectContaining({ board: b.board, role: "contributor", ...entry })]);
    await eraseNow();
    expect(await exported(b.ana)).toEqual([]);
    expect(await exported(b.ben)).toEqual([]);
  });
});
