import { beforeEach, describe, expect, test } from "vitest";
import { createSeededIds } from "@steelman/shared/testing";
import { NOON, addAccount, addMember, seedBoard } from "../support/board.ts";
import type { MemberRole, SeededBoard } from "../support/board.ts";
import { useApi } from "../support/api.ts";
import { useTestDatabase } from "../support/database.ts";

// The two votes on a side's whole case through the API (B-10, M5-2):
// PUT …/options/:id/agreement ("I agree with this case", the thumbs-up, which
// is also declaring the side you support, B-08) and PUT …/options/:id/strongest
// ("Are the strongest arguments for the case represented here?", Yes or No, only on the
// side the reader agrees with). One row per person per steelman. They change no order and no
// score, and the change log gets nothing.

const db = useTestDatabase({ migrated: true });
const api = useApi(db);
const ids = createSeededIds(431);
let b: SeededBoard;
beforeEach(async () => {
  b = await seedBoard(db.client, ids);
});

const agree = (who: string | undefined, option: string, value = true, board = b.board) => api.put(`/api/boards/${board}/options/${option}/agreement`, { as: who, body: { agree: value } });
const answer = (who: string | undefined, option: string, strongest: boolean | null, board = b.board) =>
  api.put(`/api/boards/${board}/options/${option}/strongest`, { as: who, body: { strongest } });

const boardSeq = async () => Number((await db.client.query("select last_seq from board where id = $1", [b.board])).rows[0].last_seq);
const counts = async (option: string) =>
  (await db.client.query("select agree_voters as agree, strongest_yes as yes, strongest_no as no, changed_seq::int as seq from option where id = $1", [option])).rows[0];
const totals = async (option: string) =>
  (await db.client.query("select agree_voters as agree, strongest_yes as yes, strongest_no as no from option where id = $1", [option])).rows[0];
const row = async (who: string) => (await db.client.query("select option_id, strongest from case_vote where board_id = $1 and account_id = $2", [b.board, who])).rows[0];
const snapshot = async (who = b.ana) => (await api.get(`/api/boards/${b.board}`, { as: who })).body;
const optionIn = (read: { options: { id: string }[] }, id: string) => read.options.find((option) => option.id === id) as { caseVotes: unknown } | undefined;

async function voter(name: string, role: MemberRole = "voter"): Promise<string> {
  const id = await addAccount(db.client, ids, name, { confirmed: true });
  await addMember(db.client, b.board, id, role);
  return id;
}

describe("the totals after each press", () => {
  test("M5-2, B-10, B-08: agreeing counts the reader on that side and stamps it with the write's change number", async () => {
    const { status, body } = await agree(b.ben, b.yes);

    expect(status).toBe(200);
    expect(body).toEqual({ status: "done", seq: await boardSeq() });
    expect(await counts(b.yes)).toEqual({ agree: 1, yes: 0, no: 0, seq: body.seq });
    expect(await row(b.ben)).toEqual({ option_id: b.yes, strongest: null });
  });

  test("M5-2, B-10: Yes, then No, then taking the answer back", async () => {
    await agree(b.ben, b.yes);

    await answer(b.ben, b.yes, true);
    expect(await counts(b.yes)).toMatchObject({ agree: 1, yes: 1, no: 0 });
    await answer(b.ben, b.yes, false);
    expect(await counts(b.yes)).toMatchObject({ agree: 1, yes: 0, no: 1 });
    const { body } = await answer(b.ben, b.yes, null);
    expect(await counts(b.yes)).toEqual({ agree: 1, yes: 0, no: 0, seq: body.seq });
    expect(await row(b.ben)).toEqual({ option_id: b.yes, strongest: null });
  });

  test("M5-2, B-10, B-08: moving the thumbs-up takes back the answer on the side left and stamps both sides", async () => {
    const ana = b.ana;
    await agree(ana, b.yes);
    await agree(b.ben, b.yes);
    await answer(b.ben, b.yes, true);
    await answer(ana, b.yes, false);

    const { body } = await agree(b.ben, b.no);

    expect(await counts(b.yes)).toEqual({ agree: 1, yes: 0, no: 1, seq: body.seq });
    expect(await counts(b.no)).toEqual({ agree: 1, yes: 0, no: 0, seq: body.seq });
    expect(await row(b.ben)).toEqual({ option_id: b.no, strongest: null });
  });

  test("M5-2, B-10, B-08: taking the thumbs-up back deletes the row, and the answer with it", async () => {
    await agree(b.ben, b.yes);
    await answer(b.ben, b.yes, true);

    const { body } = await agree(b.ben, b.yes, false);

    expect(body.status).toBe("done");
    expect(await counts(b.yes)).toEqual({ agree: 0, yes: 0, no: 0, seq: body.seq });
    expect(await row(b.ben)).toBeUndefined();
  });

  test("M5-2, B-10: taking back a thumbs-up on a side the reader doesn't agree with leaves their agreement where it is", async () => {
    await agree(b.ben, b.yes);

    expect((await agree(b.ben, b.no, false)).body).toEqual({ status: "already_done" });
    expect(await row(b.ben)).toEqual({ option_id: b.yes, strongest: null });
  });

  test("M5-2, B-10: a Yes or a No from someone who doesn't agree with that side is refused", async () => {
    await agree(b.ben, b.no);

    for (const strongest of [true, false]) {
      const { status, body } = await answer(b.ben, b.yes, strongest);
      expect(status).toBe(409);
      expect(body).toEqual({ status: "refused", reason: "not_agreed" });
    }
    expect(await counts(b.yes)).toMatchObject({ agree: 0, yes: 0, no: 0 });
  });

  test("M5-2, B-10: taking back an answer on a side the reader doesn't agree with is already done, because no answer is there", async () => {
    await agree(b.ben, b.no);
    await answer(b.ben, b.no, true);
    const seq = await boardSeq();

    const { status, body } = await answer(b.ben, b.yes, null);

    expect(status).toBe(200);
    expect(body).toEqual({ status: "already_done" });
    expect(await boardSeq()).toBe(seq);
    expect(await row(b.ben)).toEqual({ option_id: b.no, strongest: true });
    // Someone with no row at all gets the same answer.
    expect((await answer(b.ana, b.yes, null)).body).toEqual({ status: "already_done" });
  });

  test("M5-2, B-10: each write sent twice is the same as once, and takes no second change number", async () => {
    await agree(b.ben, b.yes);
    let seq = await boardSeq();
    expect((await agree(b.ben, b.yes)).body).toEqual({ status: "already_done" });
    expect(await boardSeq()).toBe(seq);

    await answer(b.ben, b.yes, true);
    seq = await boardSeq();
    expect((await answer(b.ben, b.yes, true)).body).toEqual({ status: "already_done" });
    expect(await boardSeq()).toBe(seq);

    await agree(b.ben, b.yes, false);
    seq = await boardSeq();
    expect((await agree(b.ben, b.yes, false)).body).toEqual({ status: "already_done" });
    expect(await boardSeq()).toBe(seq);
    expect(await counts(b.yes)).toMatchObject({ agree: 0, yes: 0, no: 0 });
  });

  test("M5-2, B-10: the bodies are a true or false, and a true, false, or null", async () => {
    for (const body of [{ agree: null }, { agree: "yes" }, {}, { agree: true, extra: 1 }]) {
      expect((await api.put(`/api/boards/${b.board}/options/${b.yes}/agreement`, { as: b.ben, body })).status).toBe(400);
    }
    for (const body of [{ strongest: "yes" }, { strongest: 1 }, {}]) {
      expect((await api.put(`/api/boards/${b.board}/options/${b.yes}/strongest`, { as: b.ben, body })).status).toBe(400);
    }
  });

  test("M5-2, B-10: an option that isn't on this board is not found", async () => {
    const other = await seedBoard(db.client, ids);

    expect((await agree(b.ben, other.yes)).status).toBe(404);
    expect((await answer(b.ben, other.yes, true)).status).toBe(404);
  });

  test("M5-2, B-10: the change log gets no row, and History shows nothing", async () => {
    const before = (await db.client.query("select count(*)::int as n from change where board_id = $1", [b.board])).rows[0].n;
    await agree(b.ben, b.yes);
    await answer(b.ben, b.yes, true);
    await agree(b.ben, b.no);

    expect((await db.client.query("select count(*)::int as n from change where board_id = $1", [b.board])).rows[0].n).toBe(before);
    expect((await api.get(`/api/boards/${b.board}/changes?after=0`, { as: b.ana })).body.log).toEqual([]);
  });
});

describe("who may cast the two votes", () => {
  const PERSONAS = ["owner", "editor", "contributor", "voter", "viewer", "signed out", "non-member"] as const;
  const EXPECTED: Record<(typeof PERSONAS)[number], number> = { owner: 200, editor: 200, contributor: 200, voter: 200, viewer: 403, "signed out": 401, "non-member": 403 };

  test("M5-2, B-10: a Voter and every role above may cast both votes; a Viewer, someone signed out, and a non-member may not", async () => {
    await db.client.query("update board set general_access = 'invited' where id = $1", [b.board]);
    const person: Record<string, string | undefined> = { owner: b.ana, contributor: b.ben, "signed out": undefined };
    person.editor = await voter("eve", "editor");
    person.voter = await voter("vic", "voter");
    person.viewer = await voter("val", "viewer");
    person["non-member"] = await addAccount(db.client, ids, "sam", { confirmed: true });

    for (const persona of PERSONAS) {
      const agreed = await agree(person[persona], b.yes);
      expect(agreed.status, `${persona} agrees`).toBe(EXPECTED[persona]);
      // Someone who may not agree is refused the answer for their role before anything about agreeing.
      const answered = await answer(person[persona], b.yes, true);
      expect(answered.status, `${persona} answers`).toBe(EXPECTED[persona]);
    }
    expect(await counts(b.yes)).toMatchObject({ agree: 4, yes: 4, no: 0 });
  });

  test("M5-2, B-10: nobody may cast either vote on a closed steelman", async () => {
    await agree(b.ben, b.yes);
    await db.client.query("update board set closed_at = $2 where id = $1", [b.board, NOON]);

    for (const sent of [await agree(b.ana, b.yes), await agree(b.ben, b.no), await agree(b.ben, b.yes, false), await answer(b.ben, b.yes, true)]) {
      expect(sent.status).toBe(409);
      expect(sent.body).toEqual({ status: "refused", reason: "board_closed" });
    }
    expect(await counts(b.yes)).toMatchObject({ agree: 1, yes: 0, no: 0 });
  });
});

describe("a deleted side", () => {
  /** A third side, Maybe, which may be deleted, since a steelman keeps at least two. */
  async function maybe(): Promise<string> {
    const id = ids.itemId();
    expect((await api.post(`/api/boards/${b.board}/options`, { as: b.ana, body: { id, name: "Maybe" } })).status).toBe(200);
    return id;
  }

  test("M5-2, B-10: either vote on a deleted side is refused, and it keeps its rows and counts until it is restored", async () => {
    const side = await maybe();
    await agree(b.ben, side);
    await answer(b.ben, side, true);
    expect((await api.delete(`/api/boards/${b.board}/options/${side}`, { as: b.ana })).status).toBe(200);

    for (const sent of [await agree(b.ana, side), await answer(b.ben, side, false), await agree(b.ben, side, false)]) {
      expect(sent.status).toBe(409);
      expect(sent.body).toEqual({ status: "refused", reason: "option_deleted" });
    }
    expect(await counts(side)).toMatchObject({ agree: 1, yes: 1, no: 0 });

    expect((await api.put(`/api/boards/${b.board}/options/${side}/restore`, { as: b.ana })).status).toBe(200);
    expect(await counts(side)).toMatchObject({ agree: 1, yes: 1, no: 0 });
    expect(optionIn(await snapshot(b.ben), side)!.caseVotes).toEqual({ agree: 1, yes: 1, no: 0, myAgree: true, myStrongest: true });
  });

  test("M5-2, B-10, B-08: a reader whose side was deleted can agree with another side, which replaces their row", async () => {
    const side = await maybe();
    await agree(b.ben, side);
    await answer(b.ben, side, false);
    await api.delete(`/api/boards/${b.board}/options/${side}`, { as: b.ana });

    const { body } = await agree(b.ben, b.no);

    expect(body.status).toBe("done");
    expect(await row(b.ben)).toEqual({ option_id: b.no, strongest: null });
    expect(await counts(side)).toEqual({ agree: 0, yes: 0, no: 0, seq: body.seq });
    expect(await counts(b.no)).toEqual({ agree: 1, yes: 0, no: 0, seq: body.seq });
  });
});

describe("the votes in the board's read", () => {
  test("M5-2, B-10: every reader who can open the steelman gets each side's three totals, and their own row", async () => {
    const vic = await voter("vic");
    const val = await voter("val", "viewer");
    await agree(b.ben, b.yes);
    await answer(b.ben, b.yes, true);
    await agree(vic, b.yes);
    await answer(vic, b.yes, false);
    await agree(b.ana, b.no);

    const ben = await snapshot(b.ben);
    expect(optionIn(ben, b.yes)!.caseVotes).toEqual({ agree: 2, yes: 1, no: 1, myAgree: true, myStrongest: true });
    expect(optionIn(ben, b.no)!.caseVotes).toEqual({ agree: 1, yes: 0, no: 0, myAgree: false, myStrongest: null });
    // A Viewer sees the totals and has no row of their own.
    const viewer = await snapshot(val);
    expect(optionIn(viewer, b.yes)!.caseVotes).toEqual({ agree: 2, yes: 1, no: 1, myAgree: false, myStrongest: null });
  });

  test("M5-2, B-10, B-08: a second reader's sync receives both sides' new totals after a move", async () => {
    await agree(b.ben, b.yes);
    await answer(b.ben, b.yes, true);
    const { seq } = (await snapshot(b.ana)).board;

    await agree(b.ben, b.no);

    const { body: changes } = await api.get(`/api/boards/${b.board}/changes?after=${seq}`, { as: b.ana });
    expect(changes.options.map((option: { id: string }) => option.id).sort()).toEqual([b.yes, b.no].sort());
    expect(optionIn(changes, b.yes)!.caseVotes).toEqual({ agree: 0, yes: 0, no: 0, myAgree: false, myStrongest: null });
    expect(optionIn(changes, b.no)!.caseVotes).toEqual({ agree: 1, yes: 0, no: 0, myAgree: false, myStrongest: null });
    // Nothing else was touched.
    expect(changes.arguments).toEqual([]);
    expect(changes.versions).toEqual([]);
  });
});

describe("the votes do nothing other than display", () => {
  test("M5-2, B-10: an argument added, edited, combined, and deleted leaves every answer and total as it was", async () => {
    const vic = await voter("vic");
    await agree(b.ben, b.yes);
    await answer(b.ben, b.yes, true);
    await agree(vic, b.yes);
    await answer(vic, b.yes, false);
    await agree(b.ana, b.no);
    const now = async () => ({ yes: await totals(b.yes), no: await totals(b.no), ben: await row(b.ben), vic: await row(vic), ana: await row(b.ana) });
    const before = await now();

    // Added.
    const added = { id: ids.itemId(), versionId: ids.itemId() };
    expect((await api.post(`/api/boards/${b.board}/arguments`, { as: b.ana, body: { ...added, optionId: b.yes, wording: "Weekend hours help students.", context: "" } })).status).toBe(200);
    // Edited.
    expect((await api.put(`/api/boards/${b.board}/versions/${added.versionId}`, { as: b.ana, body: { baseRev: 1, wording: "Weekend hours help students study.", context: "" } })).status).toBe(200);
    // Combined into the first argument for Yes.
    expect((await api.post(`/api/boards/${b.board}/versions/${added.versionId}/combine`, { as: b.ana, body: { into: b.argument } })).status).toBe(200);
    // Deleted.
    expect((await api.delete(`/api/boards/${b.board}/versions/${b.otherVersion}`, { as: b.ana })).status).toBe(200);

    expect(await now()).toEqual(before);
    expect(before.yes).toEqual({ agree: 2, yes: 1, no: 1 });
  });

  test("M5-2, B-10: the published order is the same before and after 20 case votes", async () => {
    // A second argument for Yes, so there is an order within the side to keep.
    const second = { id: ids.itemId(), versionId: ids.itemId() };
    await api.post(`/api/boards/${b.board}/arguments`, { as: b.ana, body: { ...second, optionId: b.yes, wording: "Weekend hours help students.", context: "" } });
    await api.put(`/api/boards/${b.board}/arguments/${second.id}/importance`, { as: b.ben, body: { value: 1 } });
    api.clock.advance(60_000 * 10);
    const published = (await snapshot()).order;
    const saved = async () => (await db.client.query("select arguments, versions, changed_seq::int as seq from published_order where board_id = $1", [b.board])).rows[0];
    const savedBefore = await saved();

    const people = [b.ana, b.ben, ...(await Promise.all(["vic", "val", "wes"].map((name) => voter(name))))];
    let cast = 0;
    for (let round = 0; cast < 20; round++) {
      for (const person of people) {
        if (cast >= 20) break;
        const side = (Math.floor(round / 2) + people.indexOf(person)) % 2 === 0 ? b.yes : b.no;
        const sent = round % 2 === 0 ? await agree(person, side) : await answer(person, (await row(person)).option_id, round % 4 === 1);
        expect(sent.body.status).toBe("done");
        cast++;
      }
    }
    api.clock.advance(60_000 * 10);

    expect((await snapshot()).order).toEqual(published);
    expect(await saved()).toEqual(savedBefore);
  });
});
