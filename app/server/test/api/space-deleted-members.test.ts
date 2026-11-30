import { describe, expect, test } from "vitest";
import { createSeededIds } from "@steelman/shared/testing";
import { addAccount } from "../support/board.ts";
import { useApi } from "../support/api.ts";
import { useTestDatabase } from "../support/database.ts";
import { addSpace, addSpaceMember, spaceChanges, spaceMembers } from "../support/space.ts";

// A space deleted with its Owner keeps no member rows (M-07, G-04, M3d-39;
// the builder's answer 5 of Nov 29; plans/architecture.md §2's deletion
// table). When an Owner deletes their account and their space has no Admin
// and no invited Member to take it, the space is deleted. The members left in
// it all joined by themselves, and their rows are deleted with it, as a
// removal or a leave deletes a row. The space's own row stays with its text
// erased, as a deleted board's does, and so do its change rows and its
// blocks. A space with an heir keeps every member row, as before, and so does
// every other space.

const db = useTestDatabase({ migrated: true });
const api = useApi(db, { seed: 3939 });
const ids = createSeededIds(3940);
const DONE = { status: "done" };
const NOT_FOUND = { status: 404, body: { reason: "not_found" } };

const usernameOf = async (account: string): Promise<string> => (await db.client.query("select username from account where id = $1", [account])).rows[0].username;
const deleteAccount = async (account: string) => api.post("/api/account/delete", { as: account, body: { username: await usernameOf(account) } });
const makePublic = (space: string, as: string) => api.put(`/api/spaces/${space}/visibility`, { as, body: { visibility: "public" } });
const join = (space: string, as: string) => api.post(`/api/spaces/${space}/join`, { as, body: {} });
const remove = (space: string, as: string, account: string) => api.delete(`/api/spaces/${space}/people/${account}`, { as });
const mySpaces = async (as: string) => ((await api.get("/api/spaces", { as })).body.spaces as { id: string }[]).map((s) => s.id);
const found = async (as: string) => ((await api.get("/api/spaces/public", { as })).body.spaces as { id: string }[]).map((s) => s.id);
const exported = async (as: string) => ((await api.get("/api/account/data", { as })).body.spaces as { space: string }[]).map((s) => s.space);
const memberRows = async (space: string) => (await db.client.query("select count(*)::int as n from space_member where space_id = $1", [space])).rows[0].n;
const blockRows = async (space: string) => (await db.client.query("select count(*)::int as n from space_block where space_id = $1", [space])).rows[0].n;
const at = (minute: number) => `2026-11-16T12:${String(minute).padStart(2, "0")}:00Z`;

/** Ana's public space, which jo and kim join through Join. Ana removes sam after he joins, so the space holds a block. */
async function anasPublicSpace() {
  const ana = await addAccount(db.client, ids, "ana", { confirmed: true });
  const space = await addSpace(db.client, ids, ana);
  // Made public while Ana is its only member, so the cap on public spaces counts it and no one else's board.
  expect((await makePublic(space, ana)).body).toEqual(DONE);
  const jo = await addAccount(db.client, ids, "jo", { confirmed: true });
  const kim = await addAccount(db.client, ids, "kim", { confirmed: true });
  const sam = await addAccount(db.client, ids, "sam", { confirmed: true });
  for (const account of [jo, kim, sam]) expect((await join(space, account)).body).toEqual(DONE);
  expect((await remove(space, ana, sam)).body).toEqual(DONE);
  return { ana, space, jo, kim, sam };
}

describe("when a space's Owner deletes their account", () => {
  test("M-07, G-04: a public space whose other members all joined by themselves is deleted with no member rows, leaves their lists, Find spaces, and Download your data, and leaves other spaces' rows alone", async () => {
    const { ana, space, jo, kim } = await anasPublicSpace();
    const lee = await addAccount(db.client, ids, "lee", { confirmed: true });
    expect(await mySpaces(jo)).toEqual([space]);
    expect(await exported(kim)).toEqual([space]);
    expect(await found(lee)).toContain(space);
    const changes = await spaceChanges(db.client, space);
    expect(await blockRows(space)).toBe(1);
    // jo's own space, with kim in it, which the deletion mustn't touch.
    const other = await addSpace(db.client, ids, jo, { name: "Jo's space" });
    await addSpaceMember(db.client, other, kim, "member", at(2));
    const otherMembers = await spaceMembers(db.client, other);
    expect(otherMembers).toHaveLength(2);

    expect((await deleteAccount(ana)).status).toBe(200);

    const row = (await db.client.query("select name, about, deleted_at from space where id = $1", [space])).rows[0];
    expect(row).toMatchObject({ name: "", about: "" });
    expect(row.deleted_at).not.toBeNull();
    expect(await spaceMembers(db.client, space)).toEqual([]);
    expect(await memberRows(space)).toBe(0);
    // Its change rows and its block stay, as a deleted board's rows do.
    expect(await spaceChanges(db.client, space)).toBe(changes);
    expect(await blockRows(space)).toBe(1);

    expect(await spaceMembers(db.client, other)).toEqual(otherMembers);
    for (const account of [jo, kim]) {
      expect(await mySpaces(account)).toEqual([other]);
      expect(await exported(account)).toEqual([other]);
      expect(await found(account)).not.toContain(space);
      expect(await api.get(`/api/spaces/${space}`, { as: account })).toEqual(NOT_FOUND);
    }
    expect(await found(lee)).not.toContain(space);
    expect(await join(space, lee)).toEqual(NOT_FOUND);
    expect(await join(space, jo)).toEqual(NOT_FOUND);
    expect(await memberRows(space)).toBe(0);
    expect(await spaceChanges(db.client, space)).toBe(changes);
  });

  test("M-07, G-04: a space with an invited heir keeps every member row, including those of the members who joined by themselves", async () => {
    const { ana, space, jo, kim } = await anasPublicSpace();
    const mel = await addAccount(db.client, ids, "mel", { confirmed: true });
    await addSpaceMember(db.client, space, mel, "member", at(1));

    expect((await deleteAccount(ana)).status).toBe(200);

    const members = new Map((await db.client.query("select account_id, role, joined_via from space_member where space_id = $1", [space])).rows.map((r) => [r.account_id, r]));
    expect(members.size).toBe(3);
    expect(members.get(mel)).toMatchObject({ role: "owner", joined_via: "invite" });
    expect(members.get(jo)).toMatchObject({ role: "member", joined_via: "join" });
    expect(members.get(kim)).toMatchObject({ role: "member", joined_via: "join" });
    const row = (await db.client.query("select name, deleted_at from space where id = $1", [space])).rows[0];
    expect(row).toMatchObject({ name: "Pod 6", deleted_at: null });
    expect(await mySpaces(jo)).toEqual([space]);
  });
});
