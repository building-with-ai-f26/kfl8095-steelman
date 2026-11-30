import { describe, expect, test } from "vitest";
import { createSeededIds } from "@steelman/shared/testing";
import { addAccount, addMember, seedBoard } from "../support/board.ts";
import { useApi } from "../support/api.ts";
import { useTestDatabase } from "../support/database.ts";
import { addSpace, addSpaceMember } from "../support/space.ts";

// Share tells the truth when a board's Owner isn't in its space (H-02, G-05,
// M3d-40; the builder's Nov 29 answers 6, 7, and 8). A board shared with
// everyone in its space opens through the space only while its Owner is in it
// (M3d-34). When the Owner is removed or leaves, or an account deletion hands
// the board to an Editor outside the space, the board's answers carry
// `spaceClosed: true` for its Owner alone, so Share can say that no one can
// open it through the space. An invite that brings the Owner back takes the
// field away, and nothing is written to the board either way.

const db = useTestDatabase({ migrated: true });
const api = useApi(db, { seed: 4040 });
const ids = createSeededIds(4041);

const usernameOf = async (account: string): Promise<string> => (await db.client.query("select username from account where id = $1", [account])).rows[0].username;
const boardRow = async (board: string) => (await db.client.query("select general_access, link_role, space_id, last_seq from board where id = $1", [board])).rows[0];

interface World {
  board: string;
  seq: number;
  space: string;
  /** The board's Owner, a Member of Pod 6. */
  joe: string;
  /** Pod 6's Owner and an Admin; neither is on the board. */
  olu: string;
  ada: string;
  /** The board's Contributor from seedBoard, in no space. */
  ben: string;
  /** A Member of Pod 6 whom joe also invited to the board by name, as Contributor. */
  ivy: string;
  /** Invited to the board by name, as Viewer, and in no space. */
  val: string;
}

/** Joe's board, put in Pod 6 by joe and shared with everyone in it as Contributor. */
async function world(): Promise<World> {
  const b = await seedBoard(db.client, ids);
  const joe = b.ana;
  const olu = await addAccount(db.client, ids, "olu", { confirmed: true });
  const space = await addSpace(db.client, ids, olu, { name: "POD 6", about: "Building with AI" });
  const ada = await addAccount(db.client, ids, "ada", { confirmed: true });
  const ivy = await addAccount(db.client, ids, "ivy", { confirmed: true });
  const val = await addAccount(db.client, ids, "val", { confirmed: true });
  await addSpaceMember(db.client, space, ada, "admin", "2026-11-16T12:01:00Z");
  await addSpaceMember(db.client, space, joe, "member", "2026-11-16T12:03:00Z");
  await addSpaceMember(db.client, space, ivy, "member", "2026-11-16T12:04:00Z");
  await addMember(db.client, b.board, ivy, "contributor");
  await addMember(db.client, b.board, val, "viewer");
  await db.client.query("update board set general_access = 'invited' where id = $1", [b.board]);
  expect((await api.put(`/api/boards/${b.board}/space`, { as: joe, body: { space } })).status).toBe(200);
  expect((await api.put(`/api/boards/${b.board}/access`, { as: joe, body: { general: "space", linkRole: "contributor" } })).status).toBe(200);
  const { body } = await api.get(`/api/boards/${b.board}`, { as: joe });
  return { board: b.board, seq: body.board.seq, space, joe, olu, ada, ben: b.ben, ivy, val };
}

/** The board's snapshot and its answer about changes, as `person` reads them. */
async function answers(w: World, person: string) {
  return [(await api.get(`/api/boards/${w.board}`, { as: person })).body, (await api.get(`/api/boards/${w.board}/changes?after=${w.seq}`, { as: person })).body];
}

const HOW = [
  ["Admin ada removes joe", (w: World) => api.delete(`/api/spaces/${w.space}/people/${w.joe}`, { as: w.ada })],
  ["joe leaves by himself", (w: World) => api.delete(`/api/spaces/${w.space}/people/${w.joe}`, { as: w.joe })],
] as const;

describe("a board shared with a space its Owner isn't in", () => {
  test("H-02, G-05: a board whose Owner is in its space carries no spaceClosed field, for anyone", async () => {
    const w = await world();
    for (const person of [w.joe, w.ivy, w.val, w.ben]) {
      for (const body of await answers(w, person)) {
        expect(body.access).toEqual({ general: "space", linkRole: "contributor" });
        expect(body).not.toHaveProperty("spaceClosed");
      }
    }
  });

  for (const [how, call] of HOW) {
    test(`H-02, G-05: after ${how}, joe's board carries spaceClosed: true for joe alone, and nothing is written to it`, async () => {
      const w = await world();
      const row = await boardRow(w.board);

      expect((await call(w)).status).toBe(200);

      for (const body of await answers(w, w.joe)) {
        expect(body.role).toBe("owner");
        expect(body.spaceClosed).toBe(true);
      }
      // No one but the Owner is sent it, even someone in the space.
      for (const person of [w.ivy, w.val, w.ben]) {
        for (const body of await answers(w, person)) expect(body).not.toHaveProperty("spaceClosed");
      }
      expect(await boardRow(w.board)).toEqual(row);
    });

    test(`H-02, G-05: after ${how}, an invite that brings joe back takes spaceClosed away`, async () => {
      const w = await world();
      expect((await call(w)).status).toBe(200);
      expect((await api.get(`/api/boards/${w.board}`, { as: w.joe })).body.spaceClosed).toBe(true);

      const invited = await api.post(`/api/spaces/${w.space}/invites`, { as: w.ada, body: { username: await usernameOf(w.joe), role: "member" } });
      expect(invited.body).toMatchObject({ status: "done" });

      for (const body of await answers(w, w.joe)) {
        expect(body.access).toEqual({ general: "space", linkRole: "contributor" });
        expect(body).not.toHaveProperty("spaceClosed");
      }
    });
  }

  test("H-02, G-05: after joe leaves, choosing Invited only writes and takes spaceClosed away", async () => {
    const w = await world();
    expect((await api.delete(`/api/spaces/${w.space}/people/${w.joe}`, { as: w.joe })).status).toBe(200);

    expect((await api.put(`/api/boards/${w.board}/access`, { as: w.joe, body: { general: "invited", linkRole: "contributor" } })).body).toMatchObject({ status: "done" });

    expect((await boardRow(w.board)).general_access).toBe("invited");
    for (const body of await answers(w, w.joe)) expect(body).not.toHaveProperty("spaceClosed");
  });

  test("H-02, G-05: a board in a deleted space carries no spaceClosed field for its Owner", async () => {
    const w = await world();
    expect((await api.delete(`/api/spaces/${w.space}/people/${w.joe}`, { as: w.joe })).status).toBe(200);
    await db.client.query("update space set deleted_at = now() where id = $1", [w.space]);

    for (const body of await answers(w, w.joe)) expect(body).not.toHaveProperty("spaceClosed");
  });
});

describe("after an account deletion hands a space board to an Editor outside the space", () => {
  test("H-02, G-05: the board carries spaceClosed: true for the Editor who now owns it, and the space's new Owner is refused it", async () => {
    // Ana owns the space and the board, eve is the board's Editor and not in the space, and sam is an invited Member,
    // so sam takes the space and eve takes the board (M3d-33).
    const b = await seedBoard(db.client, ids);
    const space = await addSpace(db.client, ids, b.ana);
    const eve = await addAccount(db.client, ids, "eve", { confirmed: true });
    const sam = await addAccount(db.client, ids, "sam", { confirmed: true });
    await addMember(db.client, b.board, eve, "editor");
    await addSpaceMember(db.client, space, sam, "member", "2026-11-16T12:01:00Z");
    await db.client.query("update board set general_access = 'invited' where id = $1", [b.board]);
    expect((await api.put(`/api/boards/${b.board}/space`, { as: b.ana, body: { space } })).status).toBe(200);
    expect((await api.put(`/api/boards/${b.board}/access`, { as: b.ana, body: { general: "space", linkRole: "voter" } })).status).toBe(200);
    const { body: before } = await api.get(`/api/boards/${b.board}`, { as: eve });
    expect(before.role).toBe("editor");
    expect(before).not.toHaveProperty("spaceClosed");

    expect((await api.post("/api/account/delete", { as: b.ana, body: { username: await usernameOf(b.ana) } })).status).toBe(200);

    const snapshot = (await api.get(`/api/boards/${b.board}`, { as: eve })).body;
    const changes = (await api.get(`/api/boards/${b.board}/changes?after=${before.board.seq}`, { as: eve })).body;
    for (const body of [snapshot, changes]) {
      expect(body.role).toBe("owner");
      expect(body.spaceClosed).toBe(true);
    }
    expect((await api.get(`/api/boards/${b.board}`, { as: b.ben })).body).not.toHaveProperty("spaceClosed");
    expect(await api.get(`/api/boards/${b.board}`, { as: sam })).toEqual({ status: 403, body: { status: "refused", reason: "no_access" } });
  });
});
