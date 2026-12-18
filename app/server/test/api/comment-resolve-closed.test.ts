import { beforeEach, expect, test } from "vitest";
import { createSeededIds } from "@steelman/shared/testing";
import { addAccount, addMember, seedBoard } from "../support/board.ts";
import type { SeededBoard } from "../support/board.ts";
import { useApi } from "../support/api.ts";
import { useTestDatabase } from "../support/database.ts";

// A Viewer resolves their own thread on a closed board (D-01, I-05, J-02;
// the second reader of the class simulation's fixes, December 17): the
// `resolve` rule works on a closed board, as resolving did before, and still
// refuses someone who isn't the thread's author there.

const db = useTestDatabase({ migrated: true });
const api = useApi(db);
const ids = createSeededIds(3983);

let b: SeededBoard;
let val: string;
let vic: string;
beforeEach(async () => {
  b = await seedBoard(db.client, ids);
  val = await addAccount(db.client, ids, "val", { confirmed: true });
  vic = await addAccount(db.client, ids, "vic", { confirmed: true });
  await addMember(db.client, b.board, val, "viewer");
  await addMember(db.client, b.board, vic, "contributor");
});

test("D-01, I-05, J-02: on a closed board a Viewer resolves and reopens their own thread, and a Contributor who didn't start it is refused", async () => {
  const id = ids.itemId();
  expect((await api.post(`/api/boards/${b.board}/comments`, { as: val, body: { id, body: "Is the reading chapter 3 or 4?" } })).status).toBe(200);
  expect((await api.put(`/api/boards/${b.board}/closed`, { as: b.ana })).status).toBe(200);

  expect((await api.put(`/api/boards/${b.board}/comments/${id}/resolved`, { as: vic })).body).toEqual({ status: "refused", reason: "not_author" });
  expect((await api.put(`/api/boards/${b.board}/comments/${id}/resolved`, { as: val })).body).toMatchObject({ status: "done" });
  expect((await api.delete(`/api/boards/${b.board}/comments/${id}/resolved`, { as: vic })).body).toEqual({ status: "refused", reason: "not_author" });
  expect((await api.delete(`/api/boards/${b.board}/comments/${id}/resolved`, { as: val })).body).toMatchObject({ status: "done" });
});
