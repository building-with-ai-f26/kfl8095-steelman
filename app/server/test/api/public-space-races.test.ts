import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createSeededIds } from "@steelman/shared/testing";
import { createDatabase } from "../../src/db/database.ts";
import type { Db } from "../../src/db/database.ts";
import { addAccount, addMember } from "../support/board.ts";
import { useApi } from "../support/api.ts";
import { useTestDatabase } from "../support/database.ts";
import { addSpace, addSpaceMember } from "../support/space.ts";

// Races with Make public (G-07, G-05, M3d-43; plans/architecture.md §4 and
// §7, point 4; the builder's answer 20 of Nov 29). Making a space public
// holds the space and then every board already in it, and stops sharing the
// boards that someone other than the space's Owner owns. A board write that
// reads a space's visibility takes that space only FOR SHARE, and only a
// space the board isn't in yet. These tests hold rows with the test's own
// connection, so each request waits at a known point, and count the waiting
// requests from a second connection, as public-spaces.test.ts does. They
// check that a Member's move into the space is refused once it is public, that
// a board moving from one space to another while both go public answers no
// 500 and ends as its own rules say, and that a share and a new board that
// start before Make public takes the space are reset by it. This file is its
// own because public-spaces.test.ts is protected (AGENTS.md rule 9).

const db = useTestDatabase({ migrated: true });
const api = useApi(db, { seed: 4300 });
const ids = createSeededIds(4301);

// A second connection, to count the requests waiting on a lock: the test's own client is inside a transaction then,
// and would read the same count each time.
let service: Db;
beforeAll(() => {
  service = createDatabase(db.url);
});
afterAll(async () => {
  await service.destroy();
});
const waiting = async () =>
  Number((await sql<{ n: string }>`select count(*) as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`.execute(service)).rows[0]!.n);
const until = async (n: number) => {
  for (let tries = 0; (await waiting()) < n; tries++) {
    if (tries > 500) throw new Error(`${n} requests never waited on a lock`);
    await new Promise((resolve) => setImmediate(resolve));
  }
};

const QUESTION = { question: "Should Pod 6 meet on Fridays?", options: ["Fridays", "Mondays"] };
const visibility = (space: string, as: string, to: string) => api.put(`/api/spaces/${space}/visibility`, { as, body: { visibility: to } });
const move = (board: string, as: string, space: string | null) => api.put(`/api/boards/${board}/space`, { as, body: { space } });
const share = (board: string, as: string, general: string, linkRole = "voter") => api.put(`/api/boards/${board}/access`, { as, body: { general, linkRole } });
const spaceLog = async (space: string) => (await db.client.query("select actor_id, kind, before, after from space_change where space_id = $1 order by id", [space])).rows;
const boardRow = async (board: string) => (await db.client.query("select space_id, general_access, link_role from board where id = $1", [board])).rows[0];
const boardKinds = async (board: string) => (await db.client.query("select kind from change where board_id = $1 order by seq", [board])).rows.map((row) => row.kind as string);
const hold = async (query: string, values: unknown[]) => {
  await db.client.query("begin");
  await db.client.query(query, values);
};

/** A board made by `as`, in `space` when one is given, with the access given. */
async function boardBy(as: string, space: string | null, general: "space" | "link" | "invited", linkRole = "voter"): Promise<string> {
  const made = await api.post("/api/boards", { as, body: { ...QUESTION, ...(space ? { space } : {}), access: { general, linkRole } } });
  expect(made.status).toBe(200);
  return made.body.board as string;
}

/** Pod 6, private, owned by olu, with ada as an Admin and mel and ana as Members. */
async function cast() {
  const olu = await addAccount(db.client, ids, "olu", { confirmed: true });
  const space = await addSpace(db.client, ids, olu, { name: "POD 6" });
  const ada = await addAccount(db.client, ids, "ada", { confirmed: true });
  const mel = await addAccount(db.client, ids, "mel", { confirmed: true });
  const ana = await addAccount(db.client, ids, "ana", { confirmed: true });
  await addSpaceMember(db.client, space, ada, "admin");
  await addSpaceMember(db.client, space, mel, "member");
  await addSpaceMember(db.client, space, ana, "member");
  return { space, olu, ada, mel, ana };
}

/**
 * Two private spaces with different Owners: Pod 6 (olu's) and Pod 7 (kit's). With one Owner, the second Make public
 * would wait on that Owner's account row before it took its space, and the two would never run at once. Ana is a
 * Member of Pod 6 and an Admin of Pod 7, so she may move a board into Pod 7 once it is public. Her board starts in
 * Pod 6, shared with everyone in it.
 */
async function twoSpaces() {
  const olu = await addAccount(db.client, ids, "olu", { confirmed: true });
  const kit = await addAccount(db.client, ids, "kit", { confirmed: true });
  const ana = await addAccount(db.client, ids, "ana", { confirmed: true });
  const from = await addSpace(db.client, ids, olu, { name: "POD 6" });
  const to = await addSpace(db.client, ids, kit, { name: "POD 7" });
  await addSpaceMember(db.client, from, ana, "member");
  await addSpaceMember(db.client, to, ana, "admin");
  const board = await boardBy(ana, from, "space");
  return { olu, kit, ana, from, to, board };
}

describe("a move while Make public runs", () => {
  test("G-07, G-05: a Member's move into the space while Make public waits is refused with space_admins_post, and the board stays where it was", async () => {
    const c = await cast();
    const mels = await boardBy(c.mel, null, "link");
    const before = await boardKinds(mels);
    // The space is held, so Make public queues for it first, then Mel's move, which holds her board and must then read
    // the visibility Make public leaves rather than the one before it.
    await hold("select id from space where id = $1 for update", [c.space]);
    const made = visibility(c.space, c.olu, "public");
    await until(1);
    const moved = move(mels, c.mel, c.space);
    await until(2);
    await db.client.query("rollback");

    const [publish, answer] = await Promise.all([made, moved]);
    expect(publish).toEqual({ status: 200, body: { status: "done" } });
    expect(answer).toEqual({ status: 403, body: { status: "refused", reason: "space_admins_post" } });
    expect(await boardRow(mels)).toEqual({ space_id: null, general_access: "link", link_role: "voter" });
    expect(await boardKinds(mels)).toEqual(before);
  });

  test("G-07, G-05: a board that moves to another space before the first goes public isn't listed there, and arrives in the second not shared, with no 500", async () => {
    const c = await twoSpaces();
    // Both spaces are held. Make public on Pod 6 queues for it, then Make public on Pod 7, then Ana's move into Pod 7,
    // which holds her board and queues for Pod 7 FOR SHARE behind kit's Make public. Olu's Make public then waits on
    // her board, which leaves Pod 6 before he can list it.
    await hold("select id from space where id = any($1) order by id for update", [[c.from, c.to]]);
    const first = visibility(c.from, c.olu, "public");
    await until(1);
    const second = visibility(c.to, c.kit, "public");
    await until(2);
    const moved = move(c.board, c.ana, c.to);
    await until(3);
    await db.client.query("rollback");

    const [publishFrom, publishTo, answer] = await Promise.all([first, second, moved]);
    expect(publishFrom).toEqual({ status: 200, body: { status: "done" } });
    expect(publishTo).toEqual({ status: 200, body: { status: "done" } });
    expect(answer.status).toBe(200);
    expect(answer.body).toMatchObject({ status: "done" });
    // It arrives in Pod 7 open only to invited people, as every move of a shared board leaves it.
    expect(await boardRow(c.board)).toEqual({ space_id: c.to, general_access: "invited", link_role: "voter" });
    expect((await boardKinds(c.board)).at(-1)).toBe("space_changed");
    // Neither Make public lists it: it had left Pod 6 when olu's was let through, and wasn't in Pod 7 when kit's listed.
    expect((await spaceLog(c.from)).at(-1)?.after).toEqual({ visibility: "public", unshared: [] });
    expect((await spaceLog(c.to)).at(-1)?.after).toEqual({ visibility: "public", unshared: [] });
  });

  test("G-07, G-05: a board that the first space lists as it goes public stops being shared there, then moves to the second, which goes public at the same time, with no 500", async () => {
    const c = await twoSpaces();
    // Ana's board and Pod 7 are held. Olu's Make public holds Pod 6 and queues for her board first, then her move
    // queues for it, then kit's Make public queues for Pod 7. Olu's lists her board while it is still in Pod 6.
    await hold("select id from board where id = $1 for update", [c.board]);
    await db.client.query("select id from space where id = $1 for update", [c.to]);
    const first = visibility(c.from, c.olu, "public");
    await until(1);
    const moved = move(c.board, c.ana, c.to);
    await until(2);
    const second = visibility(c.to, c.kit, "public");
    await until(3);
    await db.client.query("rollback");

    const [publishFrom, answer, publishTo] = await Promise.all([first, moved, second]);
    expect(publishFrom).toEqual({ status: 200, body: { status: "done" } });
    expect(publishTo).toEqual({ status: 200, body: { status: "done" } });
    expect(answer.status).toBe(200);
    expect(answer.body).toMatchObject({ status: "done" });
    expect(await boardRow(c.board)).toEqual({ space_id: c.to, general_access: "invited", link_role: "voter" });
    // Olu's Make public stopped sharing it, credited to him, before Ana's move took it to Pod 7.
    expect((await boardKinds(c.board)).slice(-2)).toEqual(["access_changed", "space_changed"]);
    const unshared = await db.client.query("select actor_id from change where board_id = $1 and kind = 'access_changed' order by seq desc limit 1", [c.board]);
    expect(unshared.rows[0]?.actor_id).toBe(c.olu);
    expect((await spaceLog(c.from)).at(-1)?.after).toEqual({ visibility: "public", unshared: [c.board] });
    expect((await spaceLog(c.to)).at(-1)?.after).toEqual({ visibility: "public", unshared: [] });
  });
});

describe("a write that starts before Make public takes the space", () => {
  test("G-07, G-05: a Member's new board, shared with the space, that read the space while it was private is reset by Make public", async () => {
    const c = await cast();
    // Mel's account row is held, so her new board takes the space FOR SHARE, reads it private, and then waits to insert
    // the board, whose maker's key is her account. Make public then queues for the space behind her.
    await hold("select id from account where id = $1 for update", [c.mel]);
    const board = api.post("/api/boards", { as: c.mel, body: { ...QUESTION, space: c.space, access: { general: "space", linkRole: "voter" } } });
    await until(1);
    const made = visibility(c.space, c.olu, "public");
    await until(2);
    await db.client.query("rollback");

    const [started, publish] = await Promise.all([board, made]);
    expect(started.status).toBe(200);
    expect(publish).toEqual({ status: 200, body: { status: "done" } });
    const mels = started.body.board as string;
    expect(await boardRow(mels)).toEqual({ space_id: c.space, general_access: "invited", link_role: "voter" });
    expect(await boardKinds(mels)).toEqual(["board_created", "access_changed"]);
    expect((await spaceLog(c.space)).at(-1)?.after).toEqual({ visibility: "public", unshared: [mels] });
  });

  test("G-07, G-05: a share with the space that holds its board before Make public takes the space is reset by Make public", async () => {
    const c = await cast();
    const anas = await boardBy(c.ana, c.space, "link");
    const sam = await addAccount(db.client, ids, "sam", { confirmed: true });
    await addMember(db.client, anas, sam, "voter", "link");
    // Sam's place on the board, which he has by the link, is held. Ana's share takes her board's change number and
    // then waits to remove him, as sharing with the space removes everyone who came by the link. Make public then
    // holds the space and queues for her board.
    await hold("select account_id from board_member where board_id = $1 and account_id = $2 for update", [anas, sam]);
    const shared = share(anas, c.ana, "space");
    await until(1);
    const made = visibility(c.space, c.olu, "public");
    await until(2);
    await db.client.query("rollback");

    const [answer, publish] = await Promise.all([shared, made]);
    expect(answer.body).toMatchObject({ status: "done" });
    expect(publish).toEqual({ status: 200, body: { status: "done" } });
    expect(await boardRow(anas)).toEqual({ space_id: c.space, general_access: "invited", link_role: "voter" });
    expect((await boardKinds(anas)).slice(-2)).toEqual(["access_changed", "access_changed"]);
    expect((await spaceLog(c.space)).at(-1)?.after).toEqual({ visibility: "public", unshared: [anas] });
  });
});
