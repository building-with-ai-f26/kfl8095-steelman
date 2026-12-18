import { beforeEach, describe, expect, test } from "vitest";
import { createSeededIds } from "@steelman/shared/testing";
import { addAccount, addMember, seedBoard } from "../support/board.ts";
import type { SeededBoard } from "../support/board.ts";
import { useApi } from "../support/api.ts";
import { useTestDatabase } from "../support/database.ts";

// Reporting a comment (J-01, D-01; the class simulation of December 17), as
// a wording is reported: anyone who can read reports someone else's comment
// as spam, abusive, off-topic, or something else, and can withdraw it. An
// Editor or the Owner sees how many open reports a comment has and why, never
// who; the reporter sees their own. Hiding the comment resolves them. GitHub
// puts "Report content" in a comment's menu and sends it to the repository's
// maintainers (docs.github.com, read live Dec 17).

const db = useTestDatabase({ migrated: true });
const api = useApi(db);
const ids = createSeededIds(3921);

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
});

const report = (who: string, comment: string, reason: string) => api.put(`/api/boards/${b.board}/comments/${comment}/report`, { as: who, body: { reason } });
const withdraw = (who: string, comment: string) => api.delete(`/api/boards/${b.board}/comments/${comment}/report`, { as: who });
const rowOf = async (as: string, comment = rude) => ((await api.get(`/api/boards/${b.board}`, { as })).body.comments ?? []).find((row: { id: string }) => row.id === comment);
const seqOf = async () => Number((await db.client.query("select last_seq from board where id = $1", [b.board])).rows[0].last_seq);

describe("reporting a comment", () => {
  test("J-01, D-01: a Viewer reports someone else's comment; a moderator sees how many and why, the reporter sees their own, and the author sees nothing", async () => {
    expect((await report(val, rude, "abuse")).body).toMatchObject({ status: "done" });

    expect((await rowOf(eve)).reports).toEqual({ count: 1, reasons: { abuse: 1 } });
    expect((await rowOf(b.ana)).reports).toEqual({ count: 1, reasons: { abuse: 1 } });
    expect((await rowOf(val)).myReport).toBe("abuse");
    expect((await rowOf(val)).reports).toBeUndefined();
    const author = await rowOf(b.ben);
    expect(author).not.toHaveProperty("reports");
    expect(author).not.toHaveProperty("myReport");
  });

  test("J-01, D-01: a second report adds to the count, and reporting again changes the reason rather than counting twice", async () => {
    await report(val, rude, "abuse");
    await report(b.ana, rude, "spam");
    expect((await rowOf(eve)).reports).toEqual({ count: 2, reasons: { abuse: 1, spam: 1 } });

    expect((await report(val, rude, "offtopic")).body).toMatchObject({ status: "done" });
    expect((await rowOf(eve)).reports).toEqual({ count: 2, reasons: { offtopic: 1, spam: 1 } });
    expect((await report(val, rude, "offtopic")).body).toEqual({ status: "already_done" });
  });

  test("J-01, D-01: withdrawing takes the report back, and withdrawing again is already done", async () => {
    await report(val, rude, "abuse");
    expect((await withdraw(val, rude)).body).toMatchObject({ status: "done" });
    expect((await rowOf(eve))).not.toHaveProperty("reports");
    expect((await rowOf(val))).not.toHaveProperty("myReport");
    expect((await withdraw(val, rude)).body).toEqual({ status: "already_done" });
  });

  test("J-01, D-01: your own comment, a deleted one, and a hidden one can't be reported, and a refusal uses no change number", async () => {
    const before = await seqOf();
    const own = await report(b.ben, rude, "spam");
    expect(own.status).toBe(403);
    expect(own.body).toEqual({ status: "refused", reason: "own_comment" });
    expect(await seqOf()).toBe(before);

    expect((await api.put(`/api/boards/${b.board}/comments/${rude}/hidden`, { as: eve, body: { reason: "abuse" } })).status).toBe(200);
    expect((await report(val, rude, "spam")).body).toEqual({ status: "refused", reason: "comment_deleted" });

    const gone = ids.itemId();
    await api.post(`/api/boards/${b.board}/comments`, { as: b.ben, body: { id: gone, body: "Never mind." } });
    await api.delete(`/api/boards/${b.board}/comments/${gone}`, { as: b.ben });
    expect((await report(val, gone, "spam")).body).toEqual({ status: "refused", reason: "comment_deleted" });
  });

  test("J-01, D-01: a closed board takes no report, as a wording's report isn't taken; signed out and a non-member can't report", async () => {
    expect((await api.put(`/api/boards/${b.board}/closed`, { as: b.ana })).status).toBe(200);
    expect((await report(val, rude, "spam")).body).toEqual({ status: "refused", reason: "board_closed" });
    await db.client.query("update board set general_access = 'invited' where id = $1", [b.board]);
    expect((await api.put(`/api/boards/${b.board}/comments/${rude}/report`, { body: { reason: "spam" } })).status).toBe(401);
    const sam = await addAccount(db.client, ids, "sam", { confirmed: true });
    expect((await report(sam, rude, "spam")).status).toBe(403);
  });

  test("J-01: a reason the service doesn't know is refused", async () => {
    expect((await report(val, rude, "boring")).status).toBe(400);
    expect((await api.put(`/api/boards/${b.board}/comments/${rude}/report`, { as: val, body: { reason: "spam", note: "x" } })).status).toBe(400);
  });

  test("J-01, J-02: hiding the comment resolves its open reports, so the flag goes", async () => {
    await report(val, rude, "abuse");
    await api.put(`/api/boards/${b.board}/comments/${rude}/hidden`, { as: eve, body: { reason: "abuse" } });
    expect(await rowOf(eve)).not.toHaveProperty("reports");
    const row = (await db.client.query("select resolved_at, resolved_by, resolved_how from comment_report where comment_id = $1", [rude])).rows[0];
    expect(row).toMatchObject({ resolved_by: eve, resolved_how: "hidden" });
    expect(row.resolved_at).toBeInstanceOf(Date);
  });
});

describe("a report in the next answer", () => {
  test("J-01, M-02: a moderator's next changes answer carries the reported comment; the author's doesn't", async () => {
    const seq = await seqOf();
    await report(val, rude, "spam");
    const forEve = (await api.get(`/api/boards/${b.board}/changes?after=${seq}`, { as: eve })).body;
    expect(forEve.comments).toEqual([expect.objectContaining({ id: rude, reports: { count: 1, reasons: { spam: 1 } } })]);
    const forBen = (await api.get(`/api/boards/${b.board}/changes?after=${seq}`, { as: b.ben })).body;
    expect(forBen.comments).toBeUndefined();
    const forVal = (await api.get(`/api/boards/${b.board}/changes?after=${seq}`, { as: val })).body;
    expect(forVal.comments).toEqual([expect.objectContaining({ id: rude, myReport: "spam" })]);
  });
});

describe("the reporter's own data", () => {
  test("J-01, M-07: Download your data lists their comment reports, and deleting the account deletes them", async () => {
    await report(val, rude, "abuse");
    const data = (await api.get("/api/account/data", { as: val })).body;
    expect(data.commentReports).toEqual([{ board: b.board, comment: rude, reason: "abuse", at: api.clock.now().toISOString(), withdrawn: null }]);

    const username = (await db.client.query("select username from account where id = $1", [val])).rows[0].username;
    expect((await api.post("/api/account/delete", { as: val, body: { username } })).status).toBe(200);
    expect((await db.client.query("select count(*)::int as n from comment_report where reporter_id = $1", [val])).rows[0].n).toBe(0);
  });
});
