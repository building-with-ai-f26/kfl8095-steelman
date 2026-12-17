import { describe, expect, test } from "vitest";
import { createSeededIds } from "@steelman/shared/testing";
import { addArgument, write } from "../support/board.ts";
import type { SeededBoard } from "../support/board.ts";
import { draftBoard, useDraftApi } from "../support/draft-start.ts";
import { useTestDatabase } from "../support/database.ts";

// A running draft follows its row through a combination (M4f-1, K-03, K-04;
// the second reader's fixes). A start resolves its argument to the one it
// was combined into, so already_drafting does the same with the person's
// running drafts: a draft of argument A, once A is combined into B, is a
// draft of B's row, and a second draft of B is refused.

const db = useTestDatabase({ migrated: true });
const api = useDraftApi(db, 7411);
const ids = createSeededIds(7413);

const jobCount = async (person: string): Promise<number> => (await db.client.query("select count(*)::int as n from ai_job where asked_by = $1", [person])).rows[0].n;
const balance = async (person: string): Promise<number> => (await db.client.query("select balance from credit_account where account_id = $1", [person])).rows[0]?.balance ?? 0;

/** A second argument on the seeded board's Yes side, with one wording. */
const secondArgument = (b: SeededBoard): Promise<string> =>
  write(db.client, b.board, async (seq) => (await addArgument(db.client, ids, { board: b.board, option: b.yes, author: b.ana, seq, wording: "Sunday suits families." })).argument);

/** Combines `from` into `into`, as a combine leaves the argument it emptied. */
const combine = (b: SeededBoard, from: string, into: string) =>
  write(db.client, b.board, (seq) => db.client.query("update argument set merged_into = $2, changed_seq = $3 where id = $1", [from, into, seq]));

describe("already_drafting after a combination", () => {
  test("M4f-1, K-03, K-04: a running draft of argument A, after A is combined into B, refuses a new draft of B with already_drafting and spends nothing", async () => {
    const b = await draftBoard(db.client, api, ids, 17);
    const a = await secondArgument(b);
    const first = await api.draft(b.board, a, { focus: "" }, b.ben);
    expect(first.status).toBe(200);
    await combine(b, a, b.argument);

    expect(await api.draft(b.board, b.argument, { focus: "" }, b.ben)).toEqual({ status: 409, body: { status: "refused", reason: "already_drafting" } });
    expect(await jobCount(b.ben)).toBe(1);
    expect(await balance(b.ben)).toBe(11);
  });

  test("M4f-1, K-03, K-04: the same holds through a chain of combinations, A into C and C into B", async () => {
    const b = await draftBoard(db.client, api, ids, 10);
    const a = await secondArgument(b);
    const c = await secondArgument(b);
    expect((await api.draft(b.board, a, { focus: "" }, b.ben)).status).toBe(200);
    await combine(b, a, c);
    await combine(b, c, b.argument);

    expect(await api.draft(b.board, b.argument, { focus: "" }, b.ben)).toEqual({ status: 409, body: { status: "refused", reason: "already_drafting" } });
    expect(await jobCount(b.ben)).toBe(1);
  });

  test("M4f-1, K-03: a running draft of another row that was never combined doesn't refuse a draft of B", async () => {
    const b = await draftBoard(db.client, api, ids, 20);
    const a = await secondArgument(b);
    expect((await api.draft(b.board, a, { focus: "" }, b.ben)).status).toBe(200);

    expect((await api.draft(b.board, b.argument, { focus: "" }, b.ben)).status).toBe(200);
    expect(await jobCount(b.ben)).toBe(2);
  });
});
