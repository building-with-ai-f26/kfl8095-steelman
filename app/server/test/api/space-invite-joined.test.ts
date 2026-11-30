import { describe, expect, test } from "vitest";
import { createSeededIds } from "@steelman/shared/testing";
import { addAccount } from "../support/board.ts";
import { useApi } from "../support/api.ts";
import { useTestDatabase } from "../support/database.ts";
import { addSpace, addSpaceMember, spaceChanges } from "../support/space.ts";

// An invite makes someone who joined a space by themselves an heir (G-04,
// M-07, M3d-38; the builder's answer 4 of Nov 29). When an Admin or the Owner
// invites someone who came in by Join, the invite records them as invited, at
// whichever role it names, even the role they already have. Its change row is
// a role_changed row whose joinedVia goes from "join" to "invite", with no
// text. Their joined_at stays, so they keep their place among the heirs; from
// then on they can inherit the space when its Owner deletes their account,
// and Download your data no longer says they joined by themselves. An invite
// to someone already invited at that role is still already done.

const db = useTestDatabase({ migrated: true });
const api = useApi(db, { seed: 3838 });
const ids = createSeededIds(3839);
const DONE = { status: "done" };
const ALREADY_DONE = { status: "already_done" };

const usernameOf = async (account: string): Promise<string> => (await db.client.query("select username from account where id = $1", [account])).rows[0].username;
const invite = async (space: string, as: string, account: string, role = "member") => api.post(`/api/spaces/${space}/invites`, { as, body: { username: await usernameOf(account), role } });
const join = (space: string, as: string) => api.post(`/api/spaces/${space}/join`, { as, body: {} });
const membership = async (space: string, account: string) =>
  (await db.client.query("select role, joined_via, joined_at from space_member where space_id = $1 and account_id = $2", [space, account])).rows[0] ?? null;
const spaceLog = async (space: string) => (await db.client.query("select actor_id, kind, before, after from space_change where space_id = $1 order by id", [space])).rows;
const mySpaces = async (as: string) => (await api.get("/api/account/data", { as })).body.spaces;
const deleteAccount = async (account: string) => api.post("/api/account/delete", { as: account, body: { username: await usernameOf(account) } });
const at = (minute: number) => `2026-11-16T12:${String(minute).padStart(2, "0")}:00Z`;

/** Someone who joined a space by themselves (M3d-20's Join), at `joinedAt`, as a Member unless a test says otherwise. */
async function addJoiner(space: string, account: string, joinedAt: string, role = "member"): Promise<void> {
  await db.client.query("insert into space_member (space_id, account_id, role, joined_via, joined_at) values ($1, $2, $3, 'join', $4)", [space, account, role, joinedAt]);
}

/** Olu's public space, which jo joins through Join. */
async function joinedPublicSpace() {
  const olu = await addAccount(db.client, ids, "olu", { confirmed: true });
  const space = await addSpace(db.client, ids, olu);
  await db.client.query("update space set visibility = 'public' where id = $1", [space]);
  const jo = await addAccount(db.client, ids, "jo", { confirmed: true });
  expect((await join(space, jo)).body).toEqual(DONE);
  expect(await membership(space, jo)).toMatchObject({ role: "member", joined_via: "join" });
  return { olu, space, jo };
}

describe("an invite to someone who joined by themselves", () => {
  test("G-04, M-07: someone who came in by Join and is then invited as a Member reads invite, its change row says so with no text, and Download your data no longer says they joined", async () => {
    const { olu, space, jo } = await joinedPublicSpace();
    const before = await membership(space, jo);
    const [entry] = await mySpaces(jo);
    expect(entry).toEqual({ space, role: "member", joined: expect.any(String), joinedVia: "join" });
    const rows = (await spaceLog(space)).length;

    expect((await invite(space, olu, jo)).body).toEqual(DONE);

    expect(await membership(space, jo)).toEqual({ role: "member", joined_via: "invite", joined_at: before.joined_at });
    const log = await spaceLog(space);
    expect(log).toHaveLength(rows + 1);
    expect(log.at(-1)).toEqual({
      actor_id: olu,
      kind: "role_changed",
      before: { account: jo, role: "member", joinedVia: "join" },
      after: { account: jo, role: "member", joinedVia: "invite" },
    });
    expect(await mySpaces(jo)).toEqual([{ space, role: "member", joined: entry.joined }]);
  });

  test("G-04, M-07: someone who came in by Join and is then invited as an Admin reads invite and the new role", async () => {
    const { olu, space, jo } = await joinedPublicSpace();
    const before = await membership(space, jo);

    expect((await invite(space, olu, jo, "admin")).body).toEqual(DONE);

    expect(await membership(space, jo)).toEqual({ role: "admin", joined_via: "invite", joined_at: before.joined_at });
    expect((await spaceLog(space)).at(-1)).toEqual({
      actor_id: olu,
      kind: "role_changed",
      before: { account: jo, role: "member", joinedVia: "join" },
      after: { account: jo, role: "admin", joinedVia: "invite" },
    });
  });

  test("G-04, M-07: an Admin who joined by themselves and is invited as an Admin reads invite", async () => {
    const olu = await addAccount(db.client, ids, "olu", { confirmed: true });
    const space = await addSpace(db.client, ids, olu);
    const ada = await addAccount(db.client, ids, "ada", { confirmed: true });
    await addJoiner(space, ada, at(1), "admin");

    expect((await invite(space, olu, ada, "admin")).body).toEqual(DONE);

    expect(await membership(space, ada)).toMatchObject({ role: "admin", joined_via: "invite" });
    expect((await spaceLog(space)).at(-1)).toMatchObject({ kind: "role_changed", before: { account: ada, role: "admin", joinedVia: "join" }, after: { account: ada, role: "admin", joinedVia: "invite" } });
  });

  test("G-04, M-07: the same invite sent twice changes nothing the second time", async () => {
    const { olu, space, jo } = await joinedPublicSpace();
    expect((await invite(space, olu, jo)).body).toEqual(DONE);
    const after = await membership(space, jo);
    const rows = await spaceChanges(db.client, space);

    expect((await invite(space, olu, jo)).body).toEqual(ALREADY_DONE);

    expect(await membership(space, jo)).toEqual(after);
    expect(await spaceChanges(db.client, space)).toBe(rows);
  });

  test("G-04, M-07: an invite to someone already invited at that role is still already done", async () => {
    const olu = await addAccount(db.client, ids, "olu", { confirmed: true });
    const space = await addSpace(db.client, ids, olu);
    const mel = await addAccount(db.client, ids, "mel", { confirmed: true });
    await addSpaceMember(db.client, space, mel, "member", at(1));
    const rows = await spaceChanges(db.client, space);

    expect((await invite(space, olu, mel)).body).toEqual(ALREADY_DONE);

    expect(await membership(space, mel)).toMatchObject({ role: "member", joined_via: "invite" });
    expect(await spaceChanges(db.client, space)).toBe(rows);
  });
});

describe("when the space's Owner deletes their account after the invite", () => {
  test("G-04, M-07: the joiner who was invited inherits the space ahead of a later invited Member, and a Member who joined and was never invited still doesn't", async () => {
    const olu = await addAccount(db.client, ids, "olu", { confirmed: true });
    const space = await addSpace(db.client, ids, olu);
    const kim = await addAccount(db.client, ids, "kim", { confirmed: true });
    const jo = await addAccount(db.client, ids, "jo", { confirmed: true });
    const mel = await addAccount(db.client, ids, "mel", { confirmed: true });
    // Kim joined first and is never invited; jo joined next and is invited later; mel was invited after jo joined.
    await addJoiner(space, kim, at(1));
    await addJoiner(space, jo, at(2));
    await addSpaceMember(db.client, space, mel, "member", at(3));
    expect((await invite(space, olu, jo)).body).toEqual(DONE);

    expect((await deleteAccount(olu)).status).toBe(200);

    expect(await membership(space, jo)).toMatchObject({ role: "owner", joined_at: new Date(at(2)) });
    expect(await membership(space, kim)).toMatchObject({ role: "member", joined_via: "join" });
    expect(await membership(space, mel)).toMatchObject({ role: "member" });
  });

  test("G-04, M-07: with only joiners left and one of them invited, the invited one inherits the space instead of it being deleted", async () => {
    const olu = await addAccount(db.client, ids, "olu", { confirmed: true });
    const space = await addSpace(db.client, ids, olu);
    const kim = await addAccount(db.client, ids, "kim", { confirmed: true });
    const jo = await addAccount(db.client, ids, "jo", { confirmed: true });
    await addJoiner(space, kim, at(1));
    await addJoiner(space, jo, at(2));
    expect((await invite(space, olu, jo)).body).toEqual(DONE);

    expect((await deleteAccount(olu)).status).toBe(200);

    expect((await db.client.query("select deleted_at from space where id = $1", [space])).rows[0].deleted_at).toBeNull();
    expect(await membership(space, jo)).toMatchObject({ role: "owner" });
    expect(await membership(space, kim)).toMatchObject({ role: "member", joined_via: "join" });
  });
});
