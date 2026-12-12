import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createSeededIds } from "@steelman/shared/testing";
import { MODELS } from "../../src/ai/model.ts";
import { modelName } from "../../src/ai-mark.ts";
import { createDatabase } from "../../src/db/database.ts";
import type { Db } from "../../src/db/database.ts";
import { NOON, addAccount, addMember, seedBoard } from "../support/board.ts";
import type { SeededBoard } from "../support/board.ts";
import { addAiDraft } from "../support/ai-draft.ts";
import { useApi } from "../support/api.ts";
import { useTestDatabase } from "../support/database.ts";

// The AI mark (K-01, K-03, J-02, M-07, M4f-5; the M4f backlog's choices). A
// wording whose first revision came from an AI job carries `ai` on its row:
// the kind of draft, the model's display name, when it was asked for, and
// what the job read. The key is left out for a wording with no origin and for
// one its author has edited, so every other row keeps its shape, and it is
// sent to everyone, whatever their own AI switch. History marks the draft's
// addition and the edit that made it the person's own. A moderator may hide a
// marked wording as "AI draft", and only a marked one. The export's entry for
// a draft job says what it was for and what it posted.
//
// No runner posts a draft yet (M4f-2), so each test seeds one as the runner
// will leave it (support/ai-draft.ts).

const db = useTestDatabase({ migrated: true });
const api = useApi(db, { seed: 5501 });
const ids = createSeededIds(5502);
let direct: Db;

beforeAll(() => {
  direct = createDatabase(db.url);
});
afterAll(async () => {
  await direct.destroy();
});

const DRAFTED = "Many people who work on weekdays are free only on Sunday.";
const COUNTS = { wordings: 1, sources: 1, sourcesRead: 1 };
const MARK = { kind: "wording_draft", model: "Claude Haiku 5.5", at: new Date(NOON).toISOString(), counts: COUNTS };

interface Board extends SeededBoard {
  viewer: string;
  editor: string;
  draft: string;
  job: string;
}

/** The seeded board, with a Viewer, an Editor, and Ben's AI draft of the first row, which cites the row's source. */
async function board(): Promise<Board> {
  const b = await seedBoard(db.client, ids);
  const viewer = await addAccount(db.client, ids, "vic", { confirmed: true });
  const editor = await addAccount(db.client, ids, "eda", { confirmed: true });
  await addMember(db.client, b.board, viewer, "viewer");
  await addMember(db.client, b.board, editor, "editor");
  const { version, job } = await addAiDraft(direct, ids, { board: b.board, argument: b.argument, asker: b.ben, wording: DRAFTED, sources: [b.source], counts: COUNTS, at: new Date(NOON) });
  return { ...b, viewer, editor, draft: version, job };
}

type Row = { id: string; ai?: unknown; authorName: string; hiddenReason: string | null; hidden: boolean };
const opened = async (b: Board, as: string, version = b.draft): Promise<Row> =>
  ((await api.get(`/api/boards/${b.board}`, { as })).body.versions as Row[]).find((row) => row.id === version)!;
const polled = async (b: Board, as: string, after: number, version = b.draft): Promise<Row | undefined> =>
  ((await api.get(`/api/boards/${b.board}/changes?after=${after}`, { as })).body.versions as Row[]).find((row) => row.id === version);
const history = async (b: Board, as = b.ana) => (await api.get(`/api/boards/${b.board}/history`, { as })).body.entries as { kind: string; subjectId: string; reason: string | null; detail: Record<string, unknown> }[];
const edit = (b: Board, wording = "Sunday is the one free day for many weekday workers.") =>
  api.put(`/api/boards/${b.board}/versions/${b.draft}`, { as: b.ben, body: { baseRev: 1, wording, context: "" } });
const hide = (b: Board, version: string, reason: string, as = b.editor) => api.put(`/api/boards/${b.board}/versions/${version}/hidden`, { as, body: { reason } });

describe("the AI mark on a wording's row", () => {
  test("M4f-5, K-01, K-03: a posted draft's row carries `ai` with its counts, in the snapshot and the next poll", async () => {
    const b = await board();
    expect((await opened(b, b.viewer)).ai).toEqual(MARK);
    expect((await polled(b, b.viewer, 1))?.ai).toEqual(MARK);
    // The author is the asker: the wording is theirs.
    expect((await opened(b, b.viewer)).authorName).toBe((await db.client.query("select username from account where id = $1", [b.ben])).rows[0].username);
  });

  test("M4f-5, K-01: an ordinary wording's row has no `ai` key", async () => {
    const b = await board();
    expect("ai" in (await opened(b, b.viewer, b.version))).toBe(false);
    expect("ai" in (await opened(b, b.viewer, b.otherVersion))).toBe(false);
  });

  test("M4f-5, K-01, K-03: after its author edits it the key is gone, and History says it started from an AI draft", async () => {
    const b = await board();
    expect((await edit(b)).body).toMatchObject({ status: "done" });
    expect("ai" in (await opened(b, b.viewer))).toBe(false);
    const entries = await history(b);
    expect(entries.find((entry) => entry.kind === "version_edited" && entry.subjectId === b.draft)?.detail).toEqual({ aiDraft: true });
    // The addition keeps its mark: the first revision is still AI's.
    expect(entries.find((entry) => entry.kind === "wording_added" && entry.subjectId === b.draft)?.detail).toEqual({ aiDraft: true });
    // Only the first edit is the one it started from.
    expect((await api.put(`/api/boards/${b.board}/versions/${b.draft}`, { as: b.ben, body: { baseRev: 2, wording: "Sunday is the only free day for many weekday workers.", context: "" } })).body).toMatchObject({ status: "done" });
    const edits = (await history(b)).filter((entry) => entry.kind === "version_edited" && entry.subjectId === b.draft);
    expect(edits.map((entry) => entry.detail)).toEqual([{}, { aiDraft: true }]);
  });

  test("M4f-5, K-01: History marks a draft's addition and leaves an ordinary wording's and its edit as they were", async () => {
    const b = await board();
    await api.put(`/api/boards/${b.board}/versions/${b.version}`, { as: b.ana, body: { baseRev: 1, wording: "Sunday is the only free day for many.", context: "" } });
    const entries = await history(b);
    expect(entries.find((entry) => entry.kind === "wording_added" && entry.subjectId === b.draft)?.detail).toEqual({ aiDraft: true });
    expect(entries.find((entry) => entry.subjectId === b.version && entry.kind === "argument_added")?.detail).toEqual({});
    expect(entries.find((entry) => entry.subjectId === b.version && entry.kind === "version_edited")?.detail).toEqual({});
  });

  test("M4f-5, K-01, C-01: a change of its sources keeps the mark", async () => {
    const b = await board();
    expect((await api.delete(`/api/boards/${b.board}/versions/${b.draft}/sources/${b.source}`, { as: b.ben })).body).toMatchObject({ status: "done" });
    expect((await opened(b, b.viewer)).ai).toEqual(MARK);
    expect((await api.put(`/api/boards/${b.board}/versions/${b.draft}/sources/${b.source}`, { as: b.ben })).body).toMatchObject({ status: "done" });
    expect((await opened(b, b.viewer)).ai).toEqual(MARK);
  });

  test("M4f-5, K-01, K-04: a reader whose own AI is off still gets the mark, since it says who wrote what", async () => {
    const b = await board();
    expect((await api.put("/api/account/ai", { as: b.viewer, body: { on: false } })).status).toBe(200);
    expect((await opened(b, b.viewer)).ai).toEqual(MARK);
  });

  test("M4f-5, K-01: the model's display name comes from the job's model, and the fake model says it is Steelman's test model", async () => {
    const b = await board();
    const fake = await addAiDraft(direct, ids, { board: b.board, argument: b.otherArgument, asker: b.ben, wording: "Staff need a day off they can count on.", model: "fake", at: new Date(NOON) });
    expect((await opened(b, b.viewer, fake.version)).ai).toMatchObject({ model: "Steelman’s test model", counts: { wordings: 2, sources: 1, sourcesRead: 1 } });
    for (const model of MODELS) expect(modelName(model.id)).toBe(model.name);
    expect(modelName("someone/new-model")).toBe("AI");
  });

  test("M4f-5, K-01, M-07: deleting the asker's account keeps the mark and names deleted_account", async () => {
    const b = await board();
    const username = (await db.client.query("select username from account where id = $1", [b.ben])).rows[0].username as string;
    expect((await api.post("/api/account/delete", { as: b.ben, body: { username } })).body).toEqual({ status: "done" });
    const row = await opened(b, b.viewer);
    expect(row.ai).toEqual(MARK);
    expect(row.authorName).toBe("deleted_account");
  });
});

describe("hiding as an AI draft", () => {
  test("M4f-5, J-02: an Editor hides a draft as `ai_draft`; everyone reads the reason, and History holds it", async () => {
    const b = await board();
    expect((await hide(b, b.draft, "ai_draft")).body).toEqual({ status: "done", seq: expect.any(Number) });
    const row = await opened(b, b.viewer);
    expect(row).toMatchObject({ hidden: true, hiddenReason: "ai_draft" });
    expect((await history(b)).find((entry) => entry.kind === "version_hidden" && entry.subjectId === b.draft)?.reason).toBe("ai_draft");
  });

  test("M4f-5, J-02: `ai_draft` is refused on an ordinary wording and on an edited draft, with its reason, and hides nothing", async () => {
    const b = await board();
    const refused = await hide(b, b.version, "ai_draft");
    expect(refused).toEqual({ status: 409, body: { status: "refused", reason: "not_ai_draft" } });
    expect((await opened(b, b.viewer, b.version)).hidden).toBe(false);

    await edit(b);
    expect((await hide(b, b.draft, "ai_draft")).body).toEqual({ status: "refused", reason: "not_ai_draft" });
    // The report reasons still hide either.
    expect((await hide(b, b.draft, "spam")).body).toMatchObject({ status: "done" });
  });

  test("M4f-5, J-02: only an Editor or the Owner may hide a draft, and a comment can't be hidden as an AI draft", async () => {
    const b = await board();
    expect((await hide(b, b.draft, "ai_draft", b.ben)).status).toBe(403);
    expect((await hide(b, b.draft, "ai_draft", b.ana)).body).toMatchObject({ status: "done" });
    expect((await api.put(`/api/boards/${b.board}/comments/${ids.itemId()}/hidden`, { as: b.ana, body: { reason: "ai_draft" } })).status).toBe(400);
  });
});

describe("the export", () => {
  test("M4f-5, M-07, K-03: the export holds `draft` for a draft job and leaves it out for a check", async () => {
    const b = await board();
    const check = ids.itemId();
    await db.client.query(
      `insert into ai_job (id, kind, board_id, version_id, rev, asked_by, price, price_version, cost_cap_usd, state, created_at)
       values ($1, 'check', $2, $3, 1, $4, 1, 'v1', 0.05, 'queued', $5)`,
      [check, b.board, b.version, b.ben, NOON],
    );
    const jobs = (await api.get("/api/account/data", { as: b.ben })).body.aiJobs as { job: string; draft?: unknown }[];
    expect(jobs.find((job) => job.job === b.job)?.draft).toEqual({ argument: b.argument, wording: DRAFTED });
    expect("draft" in jobs.find((job) => job.job === check)!).toBe(false);
  });
});

// The second reader's fixes (M4f-5; K-01, J-02).
describe("the second reader's fixes", () => {
  test("M4f-5, K-01: a dated or variant model ID gets its model's name, and an unknown one is called AI", () => {
    expect(modelName("anthropic/claude-haiku-5.5-20261101")).toBe("Claude Haiku 5.5");
    expect(modelName("anthropic/claude-sonnet-5.5:thinking")).toBe("Claude Sonnet 5.5");
    expect(modelName("openai/gpt-6.1-terra")).toBe("GPT-6.1 Terra");
    // Only a date or a variant after the name: a different model that starts the same way isn't taken for it.
    expect(modelName("anthropic/claude-haiku-5.55")).toBe("AI");
    expect(modelName("openai/gpt-6.1-terra-mini")).toBe("AI");
    expect(modelName("someone/new-model")).toBe("AI");
    expect(modelName("fake")).toBe("Steelman’s test model");
  });

  test("M4f-5, K-01: a deleted draft's row leaves `ai` out, for a moderator too", async () => {
    const b = await board();
    expect((await api.delete(`/api/boards/${b.board}/versions/${b.draft}`, { as: b.ben })).body).toMatchObject({ status: "done" });
    const row = await opened(b, b.viewer);
    expect(row).toMatchObject({ deleted: true });
    expect("ai" in row).toBe(false);
    expect("ai" in (await opened(b, b.ana))).toBe(false);
    expect("ai" in ((await polled(b, b.viewer, 1)) ?? {})).toBe(false);
  });

  test("M4f-5, K-01, J-02: a hidden draft leaves `ai` out for a reader who isn't a moderator, and keeps it for one", async () => {
    const b = await board();
    expect((await hide(b, b.draft, "ai_draft")).body).toMatchObject({ status: "done" });
    expect("ai" in (await opened(b, b.viewer))).toBe(false);
    expect("ai" in (await opened(b, b.ben))).toBe(false);
    expect((await opened(b, b.editor)).ai).toEqual(MARK);
  });

  test("M4f-5, K-01: someone who opens a link-shared steelman by its link sees the mark, and no one signed out reads the board", async () => {
    const b = await board();
    expect((await api.put(`/api/boards/${b.board}/access`, { as: b.ana, body: { general: "link", linkRole: "viewer" } })).status).toBe(200);
    const stranger = await addAccount(db.client, ids, "lou", { confirmed: true });
    expect((await opened(b, stranger)).ai).toEqual(MARK);
    // Steelman has no signed-out reading of a board (the policy's read refuses signed_out), so the mark can't reach one.
    expect((await api.get(`/api/boards/${b.board}`)).status).toBe(401);
  });
});
