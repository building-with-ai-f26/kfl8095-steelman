import { afterAll, beforeAll, beforeEach, describe, expect, test } from "vitest";
import { createSeededIds } from "@steelman/shared/testing";
import { createDatabase } from "../../src/db/database.ts";
import type { Db } from "../../src/db/database.ts";
import { giveStarterBoard } from "../../src/starter-board.ts";
import { addAccount, addMember, seedBoard } from "../support/board.ts";
import type { SeededBoard } from "../support/board.ts";
import { useApi } from "../support/api.ts";
import { useTestDatabase } from "../support/database.ts";

// A steelman's instructions (I-09, M7-2): an optional plain text under the question, such as the reading and the day's
// rules. Only the Owner writes them, through the write path, at most 500 characters, with line breaks kept. The change
// row says only that they changed (invariant 7). A reader's next changes answer carries them, a snapshot has them only
// when there are some, New steelman may start with them, Download your data gives them to the Owner who wrote them,
// and erasing a steelman empties them with its question.

const db = useTestDatabase({ migrated: true });
const api = useApi(db);
const ids = createSeededIds(3902);
let appDb: Db;
beforeAll(() => {
  // The app's own database role, as in a deployment.
  const url = new URL(db.url);
  url.searchParams.set("options", "-c role=steelman_app");
  appDb = createDatabase(url.href);
});
afterAll(() => appDb.destroy());

const TEXT = "Read chapters 3–4 of Urban Mobility before class.\nAdd at least one argument for each side and back it with a source.\nLink to the reading: https://example.edu/urbs210/reading-week-6";
const PERSONAS = ["owner", "editor", "contributor", "voter", "viewer", "signed out", "non-member"] as const;
type Persona = (typeof PERSONAS)[number];

let b: SeededBoard;
let person: Record<Persona, string | undefined>;
beforeEach(async () => {
  b = await seedBoard(db.client, ids);
  await db.client.query("update board set general_access = 'invited' where id = $1", [b.board]);
  person = { owner: b.ana, contributor: b.ben, "signed out": undefined } as Record<Persona, string | undefined>;
  for (const [persona, name] of [["editor", "eve"], ["voter", "vic"], ["viewer", "val"]] as const) {
    person[persona] = await addAccount(db.client, ids, name, { confirmed: true });
    await addMember(db.client, b.board, person[persona]!, persona);
  }
  person["non-member"] = await addAccount(db.client, ids, "sam", { confirmed: true });
});

/** Writes the instructions as the Owner, or as someone else; `null` calls signed out. */
const write = (instructions: unknown, as: string | null = b.ana, board = b.board) => api.put(`/api/boards/${board}/instructions`, { ...(as === null ? {} : { as }), body: { instructions } });
const snapshot = async (as = b.ana, board = b.board) => (await api.get(`/api/boards/${board}`, { as })).body;
const stored = async (board = b.board) => (await db.client.query("select instructions from board where id = $1", [board])).rows[0].instructions;
const seqOf = async () => Number((await db.client.query("select last_seq from board where id = $1", [b.board])).rows[0].last_seq);

describe("writing the instructions", () => {
  test("I-09: only the Owner may write the instructions; a refused write uses no change number", async () => {
    const expected: Record<Persona, { status: number; reason?: string }> = {
      owner: { status: 200 },
      editor: { status: 403, reason: "not_allowed" },
      contributor: { status: 403, reason: "not_allowed" },
      voter: { status: 403, reason: "not_allowed" },
      viewer: { status: 403, reason: "not_allowed" },
      "signed out": { status: 401, reason: "signed_out" },
      "non-member": { status: 403, reason: "no_access" },
    };
    for (const persona of PERSONAS) {
      if (persona === "owner") continue;
      const before = await seqOf();
      const answer = await write(`Written by the ${persona}.`, person[persona] ?? null);
      expect({ status: answer.status, reason: answer.body?.reason }, persona).toEqual(expected[persona]);
      expect(await seqOf(), persona).toBe(before);
    }
    expect(await stored()).toBeNull();
    expect((await write(TEXT)).body).toMatchObject({ status: "done" });
    expect(await stored()).toBe(TEXT);
  });

  test("I-09: line breaks are kept; spaces inside a line, spaces at a line's ends, and more than one empty line are tidied", async () => {
    expect((await write("  Read chapter 3.  \r\n\r\n\r\n\r\nBring   a source.\t\n  ")).body).toMatchObject({ status: "done" });

    expect(await stored()).toBe("Read chapter 3.\n\nBring a source.");
    expect((await snapshot(b.ben)).board.instructions).toBe("Read chapter 3.\n\nBring a source.");
  });

  test("I-09: 500 characters are taken and 501 are refused; text that isn't a string is refused", async () => {
    expect((await write("x".repeat(501))).status).toBe(400);
    expect((await write(42)).status).toBe(400);
    expect(await stored()).toBeNull();
    expect((await write("x".repeat(500))).body).toMatchObject({ status: "done" });
  });

  test("I-09: empty text removes them, and a steelman with none has no instructions key", async () => {
    expect((await snapshot()).board).not.toHaveProperty("instructions");
    await write(TEXT);
    expect((await write("  \n ")).body).toMatchObject({ status: "done" });

    expect(await stored()).toBeNull();
    expect((await snapshot()).board).not.toHaveProperty("instructions");
  });

  test("I-09: the same text sent again, or removing none, is already done and changes nothing", async () => {
    expect((await write("")).body).toEqual({ status: "already_done" });
    await write(TEXT);
    const before = await seqOf();

    expect((await write(`${TEXT}  `)).body).toEqual({ status: "already_done" });
    expect(await seqOf()).toBe(before);
  });

  test("I-09: a closed steelman refuses new instructions", async () => {
    await db.client.query("update board set closed_at = now() where id = $1", [b.board]);

    expect((await write(TEXT)).body).toEqual({ status: "refused", reason: "board_closed" });
    expect(await stored()).toBeNull();
  });

  test("I-09, J-03: the change row says the instructions changed, holds no text, and History says who changed them", async () => {
    await write(TEXT);
    await write("");

    const { rows } = await db.client.query("select kind, subject_kind, subject_id, before, after, reason from change where board_id = $1 and kind = 'instructions_changed'", [b.board]);
    const row = { kind: "instructions_changed", subject_kind: "board", subject_id: b.board, before: {}, after: {}, reason: null };
    expect(rows).toEqual([row, row]);
    const history = (await api.get(`/api/boards/${b.board}/history`, { as: b.ben })).body.entries as { kind: string; actorName: string }[];
    expect(history.filter((entry) => entry.kind === "instructions_changed").map((entry) => entry.actorName)).toEqual([expect.stringMatching(/^ana_/), expect.stringMatching(/^ana_/)]);
  });

  test("I-09: another reader's next changes answer carries the instructions, an empty string once removed, and no key when nothing changed", async () => {
    const seq = (await snapshot(b.ben)).board.seq;
    await write(TEXT);

    const changed = (await api.get(`/api/boards/${b.board}/changes?after=${seq}`, { as: b.ben })).body;
    expect(changed.instructions).toBe(TEXT);
    const quiet = (await api.get(`/api/boards/${b.board}/changes?after=${changed.seq}`, { as: b.ben })).body;
    expect(quiet).not.toHaveProperty("instructions");
    await write("");
    expect((await api.get(`/api/boards/${b.board}/changes?after=${changed.seq}`, { as: b.ben })).body.instructions).toBe("");
  });
});

describe("where else the instructions go", () => {
  test("I-09, F-01: New steelman may start with instructions, tidied the same way, and without them has none", async () => {
    const made = await api.post("/api/boards", { as: b.ana, body: { question: "Should 7th Avenue get a protected bike lane?", options: ["Build it", "Paint it"], instructions: ` ${TEXT} ` } });
    expect(made.status, JSON.stringify(made.body)).toBe(200);
    expect(await stored(made.body.board)).toBe(TEXT);
    expect((await snapshot(b.ana, made.body.board)).board.instructions).toBe(TEXT);

    const plain = await api.post("/api/boards", { as: b.ana, body: { question: "Should our library open on Sundays?", options: ["Yes", "No"] } });
    expect(await stored(plain.body.board)).toBeNull();
    expect((await api.post("/api/boards", { as: b.ana, body: { question: "Too long?", options: ["Yes", "No"], instructions: "x".repeat(501) } })).status).toBe(400);
  });

  test("I-09, M-07: Download your data gives the instructions to the Owner who wrote them, and to nobody else", async () => {
    const exported = async (who: string) => (await api.get("/api/account/data", { as: who })).body.boards.find((board: { board: string }) => board.board === b.board);
    expect((await exported(b.ana)).asked).not.toHaveProperty("instructions");
    await write(TEXT);

    expect((await exported(b.ana)).asked).toEqual(expect.objectContaining({ question: expect.any(String), instructions: TEXT }));
    expect(JSON.stringify(await exported(b.ben))).not.toContain("Urban Mobility");
  });

  test("I-09, I-08, M-07: erasing a deleted steelman empties its instructions with its question", async () => {
    await db.client.query("update board set instructions = $2 where id = $1", [b.board, TEXT]);
    expect((await api.delete(`/api/boards/${b.board}`, { as: b.ana })).status).toBe(200);
    expect((await api.delete(`/api/boards/deleted/${b.board}`, { as: b.ana })).status).toBe(200);

    expect((await db.client.query("select question, instructions from board where id = $1", [b.board])).rows[0]).toEqual({ question: "", instructions: null });
  });

  test("I-09, M-07: deleting the Owner's account erases a steelman nobody takes, instructions and all", async () => {
    await db.client.query("update board set instructions = $2 where id = $1", [b.board, TEXT]);
    await db.client.query("delete from board_member where board_id = $1 and account_id <> $2", [b.board, b.ana]);
    const username = (await db.client.query("select username from account where id = $1", [b.ana])).rows[0].username;
    expect((await api.post("/api/account/delete", { as: b.ana, body: { username } })).status).toBe(200);

    expect((await db.client.query("select question, instructions from board where id = $1", [b.board])).rows[0]).toEqual({ question: "", instructions: null });
  });

  test("I-09, M-09: the starter steelman has no instructions", async () => {
    const jan = await addAccount(db.client, ids, "jan", { confirmed: true });
    await giveStarterBoard({ db: appDb, clock: api.clock, ids }, jan);

    const { rows } = await db.client.query("select b.instructions from board b join board_member m on m.board_id = b.id where m.account_id = $1 and m.role = 'owner'", [jan]);
    expect(rows).toEqual([{ instructions: null }]);
  });
});
