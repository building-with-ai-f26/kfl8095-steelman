import { beforeEach, describe, expect, test } from "vitest";
import { createSeededIds } from "@steelman/shared/testing";
import { addAccount, addMember, seedBoard } from "../support/board.ts";
import type { SeededBoard } from "../support/board.ts";
import { useApi } from "../support/api.ts";
import { useTestDatabase } from "../support/database.ts";

// A reported comment that its author deletes, or that goes with its author's
// account (J-01, D-01; the second reader of the class simulation's fixes,
// December 17). Its open reports stayed open forever: Hide answers
// comment_deleted and Resolve thread_deleted, so no one could clear them, and
// the flag showed beside "This comment was deleted." Deleting the comment, or
// erasing it with the account, now resolves its open reports, as hiding
// does, and a deleted comment never carries a tally, so rows already left
// open can't show.

const db = useTestDatabase({ migrated: true });
const api = useApi(db);
const ids = createSeededIds(3977);

let b: SeededBoard;
let val: string;
let eve: string;
let rude: string;
beforeEach(async () => {
  b = await seedBoard(db.client, ids);
  val = await addAccount(db.client, ids, "val", { confirmed: true });
  eve = await addAccount(db.client, ids, "eve", { confirmed: true });
  await addMember(db.client, b.board, val, "viewer");
  await addMember(db.client, b.board, eve, "editor");
  rude = ids.itemId();
  expect((await api.post(`/api/boards/${b.board}/comments`, { as: b.ben, body: { id: rude, versionId: b.version, body: "This is such a try-hard argument." } })).status).toBe(200);
  expect((await api.put(`/api/boards/${b.board}/comments/${rude}/report`, { as: val, body: { reason: "abuse" } })).status).toBe(200);
});

const rowOf = async (as: string) => ((await api.get(`/api/boards/${b.board}`, { as })).body.comments ?? []).find((row: { id: string }) => row.id === rude);
const reportRow = async () => (await db.client.query("select resolved_at is not null as resolved, resolved_how from comment_report where comment_id = $1", [rude])).rows[0];

describe("a reported comment that is deleted", () => {
  test("J-01, D-01: its author deletes it, its open report is resolved as deleted, and an Editor sees no flag on it", async () => {
    expect((await rowOf(eve)).reports).toEqual({ count: 1, reasons: { abuse: 1 } });

    expect((await api.delete(`/api/boards/${b.board}/comments/${rude}`, { as: b.ben })).status).toBe(200);

    const row = await rowOf(eve);
    expect(row.deleted).toBe(true);
    expect(row).not.toHaveProperty("reports");
    expect(await reportRow()).toEqual({ resolved: true, resolved_how: "deleted" });
    expect(await rowOf(val)).not.toHaveProperty("myReport");
  });

  test("J-01, D-01, M-07: its author's account is deleted, and its open report is resolved as deleted with it", async () => {
    const username = (await db.client.query("select username from account where id = $1", [b.ben])).rows[0].username;
    expect((await api.post("/api/account/delete", { as: b.ben, body: { username } })).status).toBe(200);

    const row = await rowOf(eve);
    expect(row.deleted).toBe(true);
    expect(row).not.toHaveProperty("reports");
    expect(await reportRow()).toEqual({ resolved: true, resolved_how: "deleted" });
  });

  test("J-01, D-01: a deleted comment whose report was left open before this fix shows no flag", async () => {
    // Deleted, then its report put back open, as deleting left it before.
    expect((await api.delete(`/api/boards/${b.board}/comments/${rude}`, { as: b.ben })).status).toBe(200);
    await db.client.query("update comment_report set resolved_at = null, resolved_by = null, resolved_how = null where comment_id = $1", [rude]);

    expect(await rowOf(eve)).not.toHaveProperty("reports");
    expect(await rowOf(val)).not.toHaveProperty("myReport");
  });
});
