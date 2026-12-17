import { afterAll, beforeAll, beforeEach, describe, expect, test } from "vitest";
import { DELETED_STEELMAN_KEPT_DAYS } from "@steelman/shared";
import { createSeededIds } from "@steelman/shared/testing";
import { grantCredits } from "../../src/credits.ts";
import { createDatabase } from "../../src/db/database.ts";
import type { Db } from "../../src/db/database.ts";
import { eraseDeletedBoards } from "../../src/deleted-boards.ts";
import { dailyRun } from "../../src/jobs/daily.ts";
import { sendDigests } from "../../src/jobs/digest.ts";
import { claimJob, finishJob, startJob } from "../../src/runner/jobs.ts";
import type { JobServices } from "../../src/runner/jobs.ts";
import { useApi } from "../support/api.ts";
import { addAccount, addMember, seedBoard } from "../support/board.ts";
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
});

describe("after 30 days", () => {
  /** A steelman with text of every kind from two people. */
  async function full(): Promise<void> {
    await api.post(`/api/boards/${b.board}/comments`, { as: b.ben, body: { id: ids.itemId(), body: "Ben's comment." } });
    await api.put(`/api/boards/${b.board}/versions/${b.version}/report`, { as: b.ben, body: { reason: "other", note: "Ben's note." } });
    await api.post(`/api/boards/${b.board}/invites`, { as: b.ana, body: { email: `${ids.itemId().toLowerCase()}@example.test`, role: "voter" } });
    await db.client.query(
      "insert into source_snapshot (board_id, source_id, asked_url, final_url, fetched_at, status, content_type, size_bytes, read, text_hash, text) values ($1, $2, 'https://example.test', 'https://example.test', $3, 200, 'text/html', 4, true, 'x', 'Text')",
      [b.board, b.source, api.clock.now()],
    );
  }

  test("I-08, M-07: the daily run erases it with everything on it, and not a moment sooner; its link then answers as a missing one", async () => {
    await full();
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

    expect(await textLeft(b.board)).toEqual([]);
    expect(await membersOf(b.board)).toEqual([]);
    for (const table of ["importance_vote", "articulation_vote", "assessment", "case_vote", "report", "ai_result"]) expect(await rows(`select 1 from ${table} where board_id = $1`, [b.board]), table).toEqual([]);
    expect(await textLeft(kept.board)).not.toEqual([]);
    for (const who of [b.ana, b.ben]) expect((await api.get(`/api/boards/${b.board}`, { as: who })).body).toEqual({ reason: "not_found" });
    expect((await remove()).status).toBe(404);
    expect((await restore()).status).toBe(404);
    // Once is enough: the next run finds nothing to erase.
    expect(await eraseDeletedBoards({ db: appDb, clock: api.clock })).toBe(0);
  });

  test("I-08, M-07: the Owner erases one now, and nothing brings it back", async () => {
    await full();
    await remove();
    expect((await eraseNow()).body).toMatchObject({ status: "done" });
    expect(await textLeft(b.board)).toEqual([]);
    expect(await membersOf(b.board)).toEqual([]);
    expect(await deleted()).toEqual([]);
    expect((await restore()).status).toBe(404);
    expect((await eraseNow()).status).toBe(404);
    expect((await api.get(`/api/boards/${b.board}`, { as: b.ben })).body).toEqual({ reason: "not_found" });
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
    await remove();
    expect((await deleteAccount(b.ana)).status).toBe(200);
    expect(await textLeft(b.board)).toEqual([]);
    expect(await membersOf(b.board)).toEqual([]);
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
