import { beforeEach, expect, test } from "vitest";
import { createSeededIds } from "@steelman/shared/testing";
import { addAccount, addArgument, addMember, seedBoard, write } from "../support/board.ts";
import type { SeededBoard } from "../support/board.ts";
import { useApi } from "../support/api.ts";
import { useTestDatabase } from "../support/database.ts";

// Who may resolve and reopen a thread on the service (D-01, J-02; the class
// simulation of December 17): the person who started it, the author of the
// wording it's on, and an Editor or the Owner. Anyone else who can read is
// refused as not its author, and the refusal uses no change number.

const db = useTestDatabase({ migrated: true });
const api = useApi(db);
const ids = createSeededIds(3911);

let b: SeededBoard;
let val: string;
let vic: string;
let eve: string;
let wording: string;
beforeEach(async () => {
  b = await seedBoard(db.client, ids);
  val = await addAccount(db.client, ids, "val", { confirmed: true });
  vic = await addAccount(db.client, ids, "vic", { confirmed: true });
  eve = await addAccount(db.client, ids, "eve", { confirmed: true });
  await addMember(db.client, b.board, val, "viewer");
  await addMember(db.client, b.board, vic, "contributor");
  await addMember(db.client, b.board, eve, "editor");
  // A wording Ben wrote.
  wording = (await write(db.client, b.board, (seq) => addArgument(db.client, ids, { board: b.board, option: b.yes, author: b.ben, seq: String(seq), wording: "Sunday hours help students." }))).version;
});

const as = (who: string) => ({ as: who });
const resolve = (who: string, comment: string) => api.put(`/api/boards/${b.board}/comments/${comment}/resolved`, as(who));
const reopen = (who: string, comment: string) => api.delete(`/api/boards/${b.board}/comments/${comment}/resolved`, as(who));
const resolvedAt = async (id: string) => (await db.client.query("select resolved_at from comment where id = $1", [id])).rows[0].resolved_at;
const seqOf = async () => Number((await db.client.query("select last_seq from board where id = $1", [b.board])).rows[0].last_seq);

/** A thread Val starts, on Ben's wording unless another target is named. */
async function thread(target: { versionId?: string; optionId?: string } = { versionId: wording }): Promise<string> {
  const id = ids.itemId();
  expect((await api.post(`/api/boards/${b.board}/comments`, { as: val, body: { id, body: "This is a cheap shot.", ...target } })).status).toBe(200);
  return id;
}

test("D-01, J-02: the thread's author, the wording's author, an Editor, and the Owner may resolve and reopen it", async () => {
  for (const who of [() => val, () => b.ben, () => eve, () => b.ana]) {
    const first = await thread();
    expect((await resolve(who(), first)).body).toMatchObject({ status: "done" });
    expect(await resolvedAt(first)).toBeInstanceOf(Date);
    expect((await reopen(who(), first)).body).toMatchObject({ status: "done" });
    expect(await resolvedAt(first)).toBeNull();
  }
});

test("D-01, J-02: someone else who can comment can't resolve or reopen it, and the refusal uses no change number", async () => {
  const first = await thread();
  const before = await seqOf();
  const answer = await resolve(vic, first);
  expect(answer.status).toBe(403);
  expect(answer.body).toEqual({ status: "refused", reason: "not_author" });
  expect(await resolvedAt(first)).toBeNull();
  expect(await seqOf()).toBe(before);

  expect((await resolve(b.ana, first)).status).toBe(200);
  const reopened = await reopen(vic, first);
  expect(reopened.body).toEqual({ status: "refused", reason: "not_author" });
  expect(await resolvedAt(first)).toBeInstanceOf(Date);
});

test("D-01, J-02: on the question or an option, only the thread's author and a moderator may resolve it", async () => {
  for (const target of [{}, { optionId: b.yes }]) {
    const first = await thread(target);
    expect((await resolve(b.ben, first)).body, JSON.stringify(target)).toEqual({ status: "refused", reason: "not_author" });
    expect((await resolve(val, first)).body).toMatchObject({ status: "done" });
    expect((await reopen(eve, first)).body).toMatchObject({ status: "done" });
  }
});

test("D-01, J-02: a reply's author isn't the thread's author, so a reply doesn't let them resolve it", async () => {
  const first = await thread();
  const reply = ids.itemId();
  expect((await api.post(`/api/boards/${b.board}/comments`, { as: vic, body: { id: reply, body: "I agree.", parentId: first, versionId: wording } })).status).toBe(200);
  expect((await resolve(vic, first)).body).toEqual({ status: "refused", reason: "not_author" });
});
