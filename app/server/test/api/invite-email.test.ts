import { PassThrough } from "node:stream";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "vitest";
import { createFakeClock, createSeededIds } from "@steelman/shared/testing";
import { buildApp } from "../../src/app.ts";
import { createDatabase } from "../../src/db/database.ts";
import { NOON, addAccount, addMember, seedBoard } from "../support/board.ts";
import type { SeededBoard } from "../support/board.ts";
import { useApi } from "../support/api.ts";
import { useTestDatabase } from "../support/database.ts";

// Invitations by email, kept until that address signs in (M3e-1, H-01, M-07).
// The Owner invites an address at a role. The address is never looked up, so
// an address with an account and one without get the same answer and the same
// pending row, and nobody is added yet. Only the Owner's people answer lists
// pending invitations; the Owner changes one's role or cancels it. The change
// log keeps the role and never the address.

const db = useTestDatabase({ migrated: true });
const api = useApi(db);
const ids = createSeededIds(3901);

const PERSONAS = ["owner", "editor", "contributor", "voter", "viewer", "signed out", "non-member"] as const;
type Persona = (typeof PERSONAS)[number];

const seqOf = async (board: string) => Number((await db.client.query("select last_seq from board where id = $1", [board])).rows[0].last_seq);
const emailOf = async (account: string) => (await db.client.query("select email from account where id = $1", [account])).rows[0].email as string;
const pending = async (board: string) => (await db.client.query("select email, role, invited_by from invite where board_id = $1 order by email", [board])).rows;
const members = async (board: string) => Number((await db.client.query("select count(*) from board_member where board_id = $1", [board])).rows[0].count);

let b: SeededBoard;
beforeEach(async () => {
  b = await seedBoard(db.client, ids);
  await db.client.query("update board set general_access = 'invited' where id = $1", [b.board]);
});

const invite = (email: string, role: string, as: string | null = b.ana, board = b.board) =>
  api.post(`/api/boards/${board}/invites`, { ...(as === null ? {} : { as }), body: { email, role } });
const people = (as: string) => api.get(`/api/boards/${b.board}/people`, { as });
const invites = async (as = b.ana) => (await people(as)).body.invites as { id: string; email: string; role: string; invitedAt: string }[];

describe("inviting an email address", () => {
  test("H-01, M-07: an address with no account and one with an account get the same answer and the same pending row, and nobody is added", async () => {
    const lin = await addAccount(db.client, ids, "lin", { confirmed: true });
    const before = await members(b.board);

    const stranger = await invite("someone.new@example.test", "voter");
    const known = await invite(await emailOf(lin), "voter");

    expect(stranger.status).toBe(200);
    expect(known.status).toBe(200);
    const shape = (body: Record<string, unknown>) => ({ ...body, seq: typeof body.seq });
    expect(shape(known.body)).toEqual(shape(stranger.body));
    expect(stranger.body).toMatchObject({ status: "done", invitation: "new" });
    expect(await pending(b.board)).toEqual([
      // In its one form: a seeded username can have capitals.
      { email: (await emailOf(lin)).toLowerCase(), role: "voter", invited_by: b.ana },
      { email: "someone.new@example.test", role: "voter", invited_by: b.ana },
    ]);
    expect(await members(b.board)).toBe(before);
    // Their list doesn't show it: an invitation is taken up only when they open the board (M3e-2).
    expect(((await api.get("/api/boards", { as: lin })).body.boards as { id: string }[]).map((board) => board.id)).not.toContain(b.board);
  });

  test("H-01: the same address twice is one invitation, whatever its capitals, and a new role replaces the old", async () => {
    await invite("Maya.Chen@Example.test", "voter");
    const before = await seqOf(b.board);

    expect((await invite(" maya.chen@example.test ", "voter")).body).toEqual({ status: "already_done" });
    expect(await seqOf(b.board)).toBe(before);

    expect((await invite("MAYA.CHEN@example.test", "editor")).body).toMatchObject({ status: "done", invitation: "changed" });
    expect(await pending(b.board)).toEqual([{ email: "maya.chen@example.test", role: "editor", invited_by: b.ana }]);
  });

  test("H-01: a malformed or over-long address, and a role that isn't one of the four, are refused as invalid and keep nothing", async () => {
    for (const email of ["", "maya", "maya@", "@example.test", "maya chen@example.test", "maya@example", "a@b@example.test", `${"m".repeat(250)}@example.test`]) {
      const answer = await invite(email, "voter");
      expect(answer.status, email).toBe(400);
    }
    expect((await invite("maya@example.test", "owner")).status).toBe(400);
    expect(await pending(b.board)).toEqual([]);
  });
});

describe("pending invitations on Share", () => {
  test("H-01, M-07: the Owner's people answer lists pending invitations by address, and an Editor's and a Viewer's hold no address", async () => {
    await invite("maya.chen@example.test", "voter");
    await invite("lin.zhao@example.test", "editor");
    const eve = await addAccount(db.client, ids, "eve", { confirmed: true });
    const val = await addAccount(db.client, ids, "val", { confirmed: true });
    await addMember(db.client, b.board, eve, "editor");
    await addMember(db.client, b.board, val, "viewer");

    expect((await invites()).map(({ email, role, invitedAt }) => ({ email, role, invitedAt }))).toEqual([
      // Oldest first, and by address when two were sent at the same moment.
      { email: "lin.zhao@example.test", role: "editor", invitedAt: new Date(NOON).toISOString() },
      { email: "maya.chen@example.test", role: "voter", invitedAt: new Date(NOON).toISOString() },
    ]);
    for (const reader of [eve, val, b.ben]) {
      const answer = await people(reader);
      expect(answer.status).toBe(200);
      expect(answer.body.invites).toBeUndefined();
      expect(JSON.stringify(answer.body)).not.toContain("example.test\"");
      expect(JSON.stringify(answer.body)).not.toMatch(/maya\.chen|lin\.zhao/);
    }
  });

  test("H-01: the Owner changes a pending invitation's role, and the same role again is already done", async () => {
    await invite("maya.chen@example.test", "voter");
    const [sent] = await invites();

    expect((await api.put(`/api/boards/${b.board}/invites/${sent!.id}`, { as: b.ana, body: { role: "contributor" } })).body).toMatchObject({ status: "done" });
    expect((await invites())[0]!.role).toBe("contributor");
    expect((await api.put(`/api/boards/${b.board}/invites/${sent!.id}`, { as: b.ana, body: { role: "contributor" } })).body).toEqual({ status: "already_done" });
    expect((await api.put(`/api/boards/${b.board}/invites/${sent!.id}`, { as: b.ana, body: { role: "owner" } })).status).toBe(400);
  });

  test("H-01: Cancel removes an invitation, and cancelling or changing another board's is not found", async () => {
    await invite("maya.chen@example.test", "voter");
    const [sent] = await invites();
    const other = await seedBoard(db.client, ids);

    expect((await api.delete(`/api/boards/${other.board}/invites/${sent!.id}`, { as: other.ana })).status).toBe(404);
    expect((await api.put(`/api/boards/${other.board}/invites/${sent!.id}`, { as: other.ana, body: { role: "editor" } })).status).toBe(404);
    expect(await invites()).toHaveLength(1);

    expect((await api.delete(`/api/boards/${b.board}/invites/${sent!.id}`, { as: b.ana })).body).toMatchObject({ status: "done" });
    expect(await invites()).toEqual([]);
    expect((await api.delete(`/api/boards/${b.board}/invites/${sent!.id}`, { as: b.ana })).status).toBe(404);
  });
});

describe("who may invite by email, change an invitation, and cancel it", () => {
  let person: Record<Persona, string | null>;
  let sent: string;
  beforeEach(async () => {
    person = { owner: b.ana, contributor: b.ben, "signed out": null } as Record<Persona, string | null>;
    for (const [persona, name] of [["editor", "eve"], ["voter", "vic"], ["viewer", "val"]] as const) {
      person[persona] = await addAccount(db.client, ids, name, { confirmed: true });
      await addMember(db.client, b.board, person[persona]!, persona);
    }
    person["non-member"] = await addAccount(db.client, ids, "sam", { confirmed: true });
    await invite("pending@example.test", "voter");
    sent = (await invites())[0]!.id;
  });

  const expected = (persona: Persona) => ({
    status: persona === "signed out" ? 401 : 403,
    reason: persona === "signed out" ? "signed_out" : persona === "non-member" ? "no_access" : "not_allowed",
  });

  test("H-01, H-03: only the Owner may invite by email, and a refused invitation keeps nothing and uses no change number", async () => {
    for (const persona of PERSONAS) {
      if (persona === "owner") continue;
      const before = await seqOf(b.board);
      const answer = await invite(`${persona.replace(" ", "-")}@example.test`, "voter", person[persona]);
      expect({ status: answer.status, reason: answer.body.reason }, persona).toEqual(expected(persona));
      expect(await seqOf(b.board), persona).toBe(before);
    }
    expect((await pending(b.board)).map((row) => row.email)).toEqual(["pending@example.test"]);
    expect((await invite("owner@example.test", "voter")).body).toMatchObject({ status: "done" });
  });

  test("H-01, H-03: only the Owner may change a pending invitation's role", async () => {
    for (const persona of PERSONAS) {
      if (persona === "owner") continue;
      const answer = await api.put(`/api/boards/${b.board}/invites/${sent}`, { ...(person[persona] ? { as: person[persona]! } : {}), body: { role: "editor" } });
      expect({ status: answer.status, reason: answer.body.reason }, persona).toEqual(expected(persona));
    }
    expect((await invites())[0]!.role).toBe("voter");
    expect((await api.put(`/api/boards/${b.board}/invites/${sent}`, { as: b.ana, body: { role: "editor" } })).body).toMatchObject({ status: "done" });
  });

  test("H-01, H-03: only the Owner may cancel a pending invitation", async () => {
    for (const persona of PERSONAS) {
      if (persona === "owner") continue;
      const answer = await api.delete(`/api/boards/${b.board}/invites/${sent}`, person[persona] ? { as: person[persona]! } : {});
      expect({ status: answer.status, reason: answer.body.reason }, persona).toEqual(expected(persona));
    }
    expect(await invites()).toHaveLength(1);
    expect((await api.delete(`/api/boards/${b.board}/invites/${sent}`, { as: b.ana })).body).toMatchObject({ status: "done" });
  });

  test("H-01, I-05: on a closed board the Owner can't invite by email, change an invitation, or cancel one", async () => {
    expect((await api.put(`/api/boards/${b.board}/closed`, { as: b.ana })).status).toBe(200);

    const tried = [
      await invite("late@example.test", "voter"),
      await api.put(`/api/boards/${b.board}/invites/${sent}`, { as: b.ana, body: { role: "editor" } }),
      await api.delete(`/api/boards/${b.board}/invites/${sent}`, { as: b.ana }),
    ];
    for (const answer of tried) expect({ status: answer.status, reason: answer.body.reason }).toEqual({ status: 409, reason: "board_closed" });
    expect(await pending(b.board)).toEqual([{ email: "pending@example.test", role: "voter", invited_by: b.ana }]);
  });
});

describe("what is kept, and where the address never goes", () => {
  test("M-07: the change log records an invitation with its role and no address", async () => {
    await invite("maya.chen@example.test", "contributor");

    const { rows } = await db.client.query("select kind, before::text, after::text from change where board_id = $1 and kind = 'invite_sent'", [b.board]);
    expect(rows).toEqual([{ kind: "invite_sent", before: "{}", after: '{"role": "contributor"}' }]);
    const all = await db.client.query("select before::text || after::text as held from change where board_id = $1", [b.board]);
    for (const row of all.rows) expect(row.held).not.toContain("maya");
  });

  test("M-07: History says that the Owner invited someone by email, at the role, without the address", async () => {
    await invite("maya.chen@example.test", "voter");

    const history = await api.get(`/api/boards/${b.board}/history`, { as: b.ben });
    const entry = (history.body.entries as { kind: string; detail: Record<string, unknown> }[]).find((each) => each.kind === "invite_sent");
    expect(entry?.detail).toEqual({ role: "voter" });
    expect(JSON.stringify(history.body)).not.toContain("maya");
  });

  describe("the request log", () => {
    const logs = new PassThrough();
    const lines: string[] = [];
    logs.on("data", (chunk: Buffer) => lines.push(...chunk.toString("utf8").split("\n").filter(Boolean)));
    let app: FastifyInstance;
    beforeAll(async () => {
      app = buildApp({ clock: createFakeClock(new Date(NOON)), ids: createSeededIds(3902), database: createDatabase(db.url), mode: "test", logs });
      await app.ready();
    });
    afterAll(async () => {
      await app.close();
    });

    test("M-07: no request log line holds the invited address, whether it is invited, changed, or cancelled", async () => {
      const as = { "x-steelman-test-user": b.ana, "content-type": "application/json" };
      await app.inject({ method: "POST", url: `/api/boards/${b.board}/invites`, headers: as, payload: JSON.stringify({ email: "maya.chen@example.test", role: "voter" }) });
      await app.inject({ method: "POST", url: `/api/boards/${b.board}/invites`, headers: as, payload: JSON.stringify({ email: "not an address", role: "voter" }) });
      const list = await app.inject({ method: "GET", url: `/api/boards/${b.board}/people`, headers: { "x-steelman-test-user": b.ana } });
      const id = (list.json().invites as { id: string }[])[0]!.id;
      await app.inject({ method: "PUT", url: `/api/boards/${b.board}/invites/${id}`, headers: as, payload: JSON.stringify({ role: "editor" }) });
      await app.inject({ method: "DELETE", url: `/api/boards/${b.board}/invites/${id}`, headers: { "x-steelman-test-user": b.ana } });

      expect(lines.length).toBeGreaterThanOrEqual(5);
      for (const line of lines) {
        expect(line).not.toContain("maya");
        expect(line).not.toContain("not an address");
        expect(line).not.toContain(id);
      }
    });
  });
});

describe("Download your data and deletion", () => {
  test("M-07: Download your data lists the invitations you sent under invitations, and nobody else's", async () => {
    await invite("maya.chen@example.test", "voter");
    const other = await seedBoard(db.client, ids);
    await invite("lin.zhao@example.test", "editor", other.ana, other.board);

    const data = (await api.get("/api/account/data", { as: b.ana })).body;
    expect(data.invitations).toEqual([{ board: b.board, email: "maya.chen@example.test", role: "voter", invitedAt: new Date(NOON).toISOString() }]);
    expect((await api.get("/api/account/data", { as: b.ben })).body.invitations).toEqual([]);
  });

  test("M-07: deleting your account deletes the invitations you sent and those to your address, and leaves others'", async () => {
    const lin = await addAccount(db.client, ids, "lin", { confirmed: true });
    await addMember(db.client, b.board, lin, "editor");
    await invite("maya.chen@example.test", "voter");
    const other = await seedBoard(db.client, ids);
    await invite(await emailOf(b.ben), "viewer", other.ana, other.board);
    await invite("kept@example.test", "viewer", other.ana, other.board);

    const ana = (await db.client.query("select username from account where id = $1", [b.ana])).rows[0].username;
    expect((await api.post("/api/account/delete", { as: b.ana, body: { username: ana } })).status).toBe(200);
    expect(await pending(b.board)).toEqual([]);

    const ben = (await db.client.query("select username from account where id = $1", [b.ben])).rows[0].username;
    expect((await api.post("/api/account/delete", { as: b.ben, body: { username: ben } })).status).toBe(200);
    expect((await pending(other.board)).map((row) => row.email)).toEqual(["kept@example.test"]);
  });

  test("M-07: a board deleted with its Owner's account takes its invitations with it", async () => {
    // Ben is the board's only other member, and a contributor takes a board, so he is made a voter: nobody can take it.
    await db.client.query("update board_member set role = 'voter' where board_id = $1 and account_id = $2", [b.board, b.ben]);
    await invite("maya.chen@example.test", "voter");
    const lin = await addAccount(db.client, ids, "lin", { confirmed: true });
    // One sent by someone else, as an earlier Owner's would be, so it's the board's deletion that takes it.
    await db.client.query("insert into invite (id, board_id, email, role, invited_by, invited_at) values ($1, $2, 'other@example.test', 'viewer', $3, $4)", [ids.itemId(), b.board, lin, NOON]);
    const kept = await seedBoard(db.client, ids);
    await invite("maya.chen@example.test", "voter", kept.ana, kept.board);
    await addMember(db.client, kept.board, lin, "editor");

    const ana = (await db.client.query("select username from account where id = $1", [b.ana])).rows[0].username;
    expect((await api.post("/api/account/delete", { as: b.ana, body: { username: ana } })).status).toBe(200);

    expect((await db.client.query("select deleted_at from board where id = $1", [b.board])).rows[0].deleted_at).not.toBeNull();
    expect(await db.client.query("select 1 from invite where board_id = $1", [b.board]).then((r) => r.rowCount)).toBe(0);
    expect(await pending(kept.board)).toHaveLength(1);
  });
});
