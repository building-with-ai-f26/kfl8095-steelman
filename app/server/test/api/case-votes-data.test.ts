import { beforeEach, describe, expect, test } from "vitest";
import { createSeededIds } from "@steelman/shared/testing";
import { addAccount, addMember, seedBoard } from "../support/board.ts";
import type { SeededBoard } from "../support/board.ts";
import { useApi } from "../support/api.ts";
import { useTestDatabase } from "../support/database.ts";

// The two votes on a side's whole case in a person's data (B-10, M-07, M5-4):
// Download your data holds the side they agree with on each steelman and their
// answer, by ID, and nothing about anyone else's. Deleting an account deletes
// its rows and recounts the sides it was counted on (as the deletion role:
// deleteAccount sets it), and a steelman deleted with the account loses every
// row. The votes don't move a steelman's last-activity time in the list,
// because they do nothing other than display (the builder, Dec 12).

const db = useTestDatabase({ migrated: true });
const api = useApi(db);
const ids = createSeededIds(4541);
let b: SeededBoard;
beforeEach(async () => {
  b = await seedBoard(db.client, ids);
});

const MINUTE = 60_000;
const agree = (who: string, option: string, value = true) => api.put(`/api/boards/${b.board}/options/${option}/agreement`, { as: who, body: { agree: value } });
const answer = (who: string, option: string, strongest: boolean | null) => api.put(`/api/boards/${b.board}/options/${option}/strongest`, { as: who, body: { strongest } });
const totals = async (option: string) => (await db.client.query("select agree_voters as agree, strongest_yes as yes, strongest_no as no from option where id = $1", [option])).rows[0];
const rowsOf = async (account: string) => (await db.client.query("select count(*)::int as n from case_vote where account_id = $1", [account])).rows[0].n;
const usernameOf = async (account: string): Promise<string> => (await db.client.query("select username from account where id = $1", [account])).rows[0].username;
const deleteAccount = async (account: string) => api.post("/api/account/delete", { as: account, body: { username: await usernameOf(account) } });

async function voter(name: string): Promise<string> {
  const id = await addAccount(db.client, ids, name, { confirmed: true });
  await addMember(db.client, b.board, id, "voter");
  return id;
}

describe("Download your data", () => {
  test("M5-4, B-10, M-07: the export holds the side the person agrees with and their answer, by ID, beside their other votes", async () => {
    expect((await agree(b.ben, b.yes)).body.status).toBe("done");
    api.clock.advance(MINUTE);
    expect((await answer(b.ben, b.yes, false)).body.status).toBe("done");

    const { body } = await api.get("/api/account/data", { as: b.ben });

    expect(body.votes.case).toEqual([{ board: b.board, option: b.yes, strongest: false, agreed: expect.any(String), answered: expect.any(String) }]);
    expect(new Date(body.votes.case[0].answered).getTime() - new Date(body.votes.case[0].agreed).getTime()).toBe(MINUTE);
  });

  test("M5-4, B-10, M-07: an agreement without an answer exports its answer and answer time as null, and someone who never voted exports none", async () => {
    await agree(b.ben, b.no);

    expect((await api.get("/api/account/data", { as: b.ben })).body.votes.case).toEqual([{ board: b.board, option: b.no, strongest: null, agreed: expect.any(String), answered: null }]);
    expect((await api.get("/api/account/data", { as: b.ana })).body.votes.case).toEqual([]);
  });

  test("M5-4, B-10, M-07: the export holds nothing about other people's case votes", async () => {
    const cara = await voter("cara");
    await agree(cara, b.no);
    await answer(cara, b.no, true);
    await agree(b.ben, b.yes);

    const { body } = await api.get("/api/account/data", { as: b.ben });

    expect(body.votes.case).toEqual([{ board: b.board, option: b.yes, strongest: null, agreed: expect.any(String), answered: null }]);
    const text = JSON.stringify(body);
    expect(text).not.toContain(cara);
    expect(text).not.toContain(b.no);
  });
});

describe("Delete account", () => {
  test("M5-4, B-10, M-07: deleting an account deletes its case votes and the totals on its steelmen drop", async () => {
    const cara = await voter("cara");
    await agree(cara, b.yes);
    await answer(cara, b.yes, true);
    await agree(b.ben, b.yes);
    await answer(b.ben, b.yes, false);
    expect(await totals(b.yes)).toEqual({ agree: 2, yes: 1, no: 1 });
    const before = Number((await db.client.query("select last_seq from board where id = $1", [b.board])).rows[0].last_seq);

    expect((await deleteAccount(cara)).body).toEqual({ status: "done" });

    expect(await rowsOf(cara)).toBe(0);
    expect(await totals(b.yes)).toEqual({ agree: 1, yes: 0, no: 1 });
    // Open steelmen learn of the new totals from the stamped option.
    const changes = await api.get(`/api/boards/${b.board}/changes?after=${before}`, { as: b.ana });
    expect(changes.status).toBe(200);
    expect(changes.body.options.map((option: { id: string }) => option.id)).toContain(b.yes);
  });

  test("M5-4, B-10, M-07: someone whose only mark on a steelman is a case vote still has it deleted and counted out", async () => {
    // Ben agrees, then is removed: his vote stays, as other votes do, and so does his place in the totals.
    await agree(b.ben, b.no);
    await answer(b.ben, b.no, true);
    await db.client.query("delete from board_member where board_id = $1 and account_id = $2", [b.board, b.ben]);
    expect(await totals(b.no)).toEqual({ agree: 1, yes: 1, no: 0 });

    await deleteAccount(b.ben);

    expect(await rowsOf(b.ben)).toBe(0);
    expect(await totals(b.no)).toEqual({ agree: 0, yes: 0, no: 0 });
  });

  test("M5-4, B-10, M-07: a steelman deleted with its owner's account keeps no case vote rows and no totals", async () => {
    await db.client.query("update board_member set role = 'voter' where board_id = $1 and account_id = $2", [b.board, b.ben]);
    await agree(b.ben, b.yes);
    await answer(b.ben, b.yes, true);
    await agree(b.ana, b.no);

    await deleteAccount(b.ana);

    expect((await db.client.query("select deleted_at is not null as deleted from board where id = $1", [b.board])).rows[0].deleted).toBe(true);
    expect((await db.client.query("select count(*)::int as n from case_vote where board_id = $1", [b.board])).rows[0].n).toBe(0);
    expect(await totals(b.yes)).toEqual({ agree: 0, yes: 0, no: 0 });
    expect(await totals(b.no)).toEqual({ agree: 0, yes: 0, no: 0 });
  });
});

describe("Your steelmen", () => {
  test("M5-4, B-10: a case vote doesn't move a steelman's last-activity time in the list", async () => {
    const changedAt = async () => (await api.get("/api/boards", { as: b.ana })).body.boards.find((board: { id: string }) => board.id === b.board).changedAt;
    const before = await changedAt();

    api.clock.advance(5 * MINUTE);
    expect((await agree(b.ben, b.yes)).body.status).toBe("done");
    api.clock.advance(5 * MINUTE);
    expect((await answer(b.ben, b.yes, true)).body.status).toBe("done");
    api.clock.advance(5 * MINUTE);
    expect((await agree(b.ben, b.no)).body.status).toBe("done");

    expect(await changedAt()).toBe(before);
  });
});
