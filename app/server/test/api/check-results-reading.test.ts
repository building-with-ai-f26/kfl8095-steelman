import { afterAll, beforeAll, describe, expect, test } from "vitest";
import type { CheckVerdict } from "@steelman/shared";
import { createSeededIds } from "@steelman/shared/testing";
import { saveCheckResult } from "../../src/check-results.ts";
import type { NewCheckSource } from "../../src/check-results.ts";
import { createDatabase } from "../../src/db/database.ts";
import type { Db } from "../../src/db/database.ts";
import { NOON, addAccount, addMember, seedBoard, write } from "../support/board.ts";
import type { SeededBoard } from "../support/board.ts";
import { useApi } from "../support/api.ts";
import { useTestDatabase } from "../support/database.ts";
import { addSpace } from "../support/space.ts";

// A check's result in the board's answers and in its panel's route (K-02,
// K-04, M-07, M4e-7; plans/ai-buildout.md §4, "How AI output joins the
// board"). A result is saved under the board's change number and stamps its
// wording again, so every reader's next poll carries it. A wording's row
// carries its newest check as `check`: the verdict, the time, how many sources
// it was given and couldn't read, and whether it is out of date. The key is
// left out when there's no check, when AI or the space's checks are off for
// the reader, and when the wording's text is hidden from them.
// GET /api/boards/:board/versions/:version/check answers the newest check's
// details to anyone who may read the wording's text.
//
// No job writes results yet (M4e-5), so these tests save them with the write
// helper the job will use, as the app's own database role.

const db = useTestDatabase({ migrated: true });
const api = useApi(db, { seed: 2571 });
const ids = createSeededIds(2572);
let appDb: Db;

beforeAll(() => {
  const url = new URL(db.url);
  url.searchParams.set("options", "-c role=steelman_app");
  appDb = createDatabase(url.href);
});
afterAll(async () => {
  await appDb.destroy();
});

const LINK = "https://example.test/survey";
const SUPPORTS: NewCheckSource = { source: "", snapshot: null, outcome: "supports", quote: "Most weekday visitors work.", basis: "The survey says so.", limits: "It covers one city." };

interface Board extends SeededBoard {
  viewer: string;
  editor: string;
  /** A second source, with a link that is dead, cited by the same wording. */
  deadSource: string;
}

/** A board with AI on, a Viewer and an Editor, and the wording citing two sources with links. */
async function board(): Promise<Board> {
  const b = await seedBoard(db.client, ids);
  const viewer = await addAccount(db.client, ids, "vic", { confirmed: true });
  const editor = await addAccount(db.client, ids, "eda", { confirmed: true });
  await addMember(db.client, b.board, viewer, "viewer");
  await addMember(db.client, b.board, editor, "editor");
  const deadSource = ids.itemId();
  await write(db.client, b.board, async (seq) => {
    await db.client.query("update source set locator = $2, changed_seq = $3 where id = $1", [b.source, LINK, seq]);
    await db.client.query(
      `insert into source (id, board_id, name, locator, finding, backs_up, limits, added_by, created_at, changed_seq)
       values ($1, $2, 'An old page', 'https://example.test/gone', '', '', '', $3, $4, $5)`,
      [deadSource, b.board, b.ana, NOON, seq],
    );
    await db.client.query("insert into revision_source (version_id, rev, source_id, board_id) values ($1, 1, $2, $3)", [b.version, deadSource, b.board]);
  });
  expect((await api.put(`/api/boards/${b.board}/ai`, { as: b.ana, body: { on: true } })).status).toBe(200);
  return { ...b, viewer, editor, deadSource };
}

/** A finished check of the wording's current revision asked for by Ben, saved as the job will save it. */
async function check(b: Board, sources?: NewCheckSource[], { verdict = "supports", version = b.version }: { verdict?: CheckVerdict; version?: string } = {}): Promise<string> {
  const job = ids.itemId();
  const rev = (await db.client.query("select current_rev from version where id = $1", [version])).rows[0].current_rev as number;
  await db.client.query(
    `insert into ai_job (id, kind, board_id, version_id, rev, asked_by, price, price_version, cost_cap_usd, state, created_at)
     values ($1, 'check', $2, $3, $4, $5, 1, 'v1', 0.05, 'done', $6)`,
    [job, b.board, version, rev, b.ben, NOON],
  );
  const given = sources ?? [
    { ...SUPPORTS, source: b.source },
    { source: b.deadSource, snapshot: null, outcome: "dead_link", notReadReason: "status_404" },
  ];
  const saved = await appDb.transaction().execute((trx) =>
    saveCheckResult(trx, { job, board: b.board, version, rev, verdict, model: "fake", promptFingerprint: "f1", at: new Date(NOON), sources: given }),
  );
  expect(saved.saved).toBe(true);
  return job;
}

const seqOf = async (b: Board): Promise<number> => (await api.get(`/api/boards/${b.board}`, { as: b.ana })).body.board.seq;
/** The wording's row in the reader's next poll after `after`, or undefined when the poll doesn't carry it. */
const polled = async (b: Board, as: string, after: number, version = b.version) =>
  ((await api.get(`/api/boards/${b.board}/changes?after=${after}`, { as })).body.versions as { id: string; check?: unknown }[]).find((row) => row.id === version);
/** The wording's row in the reader's snapshot. */
const opened = async (b: Board, as: string, version = b.version) =>
  ((await api.get(`/api/boards/${b.board}`, { as })).body.versions as { id: string; check?: unknown }[]).find((row) => row.id === version)!;
const details = (b: Board, as?: string, version = b.version) => api.get(`/api/boards/${b.board}/versions/${version}/check`, as ? { as } : {});
const usernameOf = async (account: string): Promise<string> => (await db.client.query("select username from account where id = $1", [account])).rows[0].username;

const CURRENT = { verdict: "supports", at: new Date(NOON).toISOString(), sourcesGiven: 2, sourcesUnread: 1, outOfDate: false };

describe("a check in the board's answers", () => {
  test("M4e-7, K-02: after a check's save, a Viewer's next poll and the asker's both carry it, and so does a new snapshot", async () => {
    const b = await board();
    expect("check" in (await opened(b, b.viewer))).toBe(false);
    const before = await seqOf(b);

    await check(b);

    expect((await polled(b, b.viewer, before))?.check).toEqual(CURRENT);
    expect((await polled(b, b.ben, before))?.check).toEqual(CURRENT);
    expect((await opened(b, b.viewer)).check).toEqual(CURRENT);
    // The other wording has no check, and its row keeps its shape.
    expect("check" in (await opened(b, b.viewer, b.otherVersion))).toBe(false);
  });

  test("M4e-7, K-02: the newest check of a wording is the one shown", async () => {
    const b = await board();
    await check(b, undefined, { verdict: "supports" });
    await check(b, [{ ...SUPPORTS, source: b.source, outcome: "partly" }], { verdict: "partly" });

    expect((await opened(b, b.viewer)).check).toEqual({ ...CURRENT, verdict: "partly", sourcesGiven: 1, sourcesUnread: 0 });
  });

  test("M4e-7, K-02: an edit of the wording makes its check out of date on the next poll", async () => {
    const b = await board();
    await check(b);
    const before = await seqOf(b);

    const edited = await api.put(`/api/boards/${b.board}/versions/${b.version}`, { as: b.ana, body: { baseRev: 1, wording: "Sunday is the only day off for most people.", context: "" } });
    expect(edited.body).toMatchObject({ status: "done" });

    expect((await polled(b, b.viewer, before))?.check).toEqual({ ...CURRENT, outOfDate: true });
  });

  test("M4e-7, K-02: a change of a cited source's link makes the check out of date on the next poll", async () => {
    const b = await board();
    await check(b);
    const before = await seqOf(b);

    const changed = await api.put(`/api/boards/${b.board}/sources/${b.source}`, {
      as: b.ana,
      body: { name: "City library survey, 2025", locator: "https://example.test/survey-2026", finding: "Most weekday visitors can't come on weekdays.", backsUp: "", limits: "" },
    });
    expect(changed.body).toMatchObject({ status: "done" });

    expect((await polled(b, b.viewer, before))?.check).toEqual({ ...CURRENT, outOfDate: true });
  });

  test("M4e-7, K-02, C-02: a source the check read, marked unavailable, makes it out of date, and clearing the mark makes it current again", async () => {
    const b = await board();
    await check(b);
    const before = await seqOf(b);

    expect((await api.put(`/api/boards/${b.board}/sources/${b.source}/unavailable`, { as: b.ben })).body).toMatchObject({ status: "done" });
    expect((await polled(b, b.viewer, before))?.check).toEqual({ ...CURRENT, outOfDate: true });
    const marked = await seqOf(b);

    expect((await api.delete(`/api/boards/${b.board}/sources/${b.source}/unavailable`, { as: b.ben })).body).toMatchObject({ status: "done" });
    expect((await polled(b, b.viewer, marked))?.check).toEqual(CURRENT);
    expect((await opened(b, b.ben)).check).toEqual(CURRENT);
  });

  test("M4e-7, K-02, C-02: a dead link marked unavailable after the check leaves it current", async () => {
    const b = await board();
    await check(b);

    expect((await api.put(`/api/boards/${b.board}/sources/${b.deadSource}/unavailable`, { as: b.ben })).body).toMatchObject({ status: "done" });

    expect((await opened(b, b.viewer)).check).toEqual(CURRENT);
    expect((await details(b, b.viewer)).body.outOfDate).toBe(false);
  });

  test("M4e-7, K-02, K-04: the check is absent for a reader whose own AI is off, and returns when they turn it on", async () => {
    const b = await board();
    await check(b);

    expect((await api.put("/api/account/ai", { as: b.viewer, body: { on: false } })).status).toBe(200);
    expect("check" in (await opened(b, b.viewer))).toBe(false);
    expect((await details(b, b.viewer)).status).toBe(404);
    // Only their own AI is off: everyone else still sees it.
    expect((await opened(b, b.ben)).check).toEqual(CURRENT);

    expect((await api.put("/api/account/ai", { as: b.viewer, body: { on: true } })).status).toBe(200);
    expect((await opened(b, b.viewer)).check).toEqual(CURRENT);
    expect((await details(b, b.viewer)).status).toBe(200);
  });

  test("M4e-7, K-02, K-04: the check is absent on a steelman with AI off, and returns when the Owner turns it on", async () => {
    const b = await board();
    await check(b);

    expect((await api.put(`/api/boards/${b.board}/ai`, { as: b.ana, body: { on: false } })).status).toBe(200);
    expect("check" in (await opened(b, b.viewer))).toBe(false);
    expect((await details(b, b.ben)).status).toBe(404);

    expect((await api.put(`/api/boards/${b.board}/ai`, { as: b.ana, body: { on: true } })).status).toBe(200);
    expect((await opened(b, b.viewer)).check).toEqual(CURRENT);
  });

  test("M4e-7, K-02, K-04: the check is absent in a space with AI off or with its checks off, and returns when they're on", async () => {
    const b = await board();
    const space = await addSpace(db.client, ids, b.ana);
    expect((await api.put(`/api/boards/${b.board}/space`, { as: b.ana, body: { space } })).status).toBe(200);
    await check(b);

    // A new space's AI is off.
    expect("check" in (await opened(b, b.viewer))).toBe(false);
    expect((await api.put(`/api/spaces/${space}/ai`, { as: b.ana, body: { on: true, checks: false } })).status).toBe(200);
    expect("check" in (await opened(b, b.viewer))).toBe(false);
    expect((await details(b, b.viewer)).status).toBe(404);

    expect((await api.put(`/api/spaces/${space}/ai`, { as: b.ana, body: { on: true, checks: true } })).status).toBe(200);
    expect((await opened(b, b.viewer)).check).toEqual(CURRENT);
    expect((await details(b, b.viewer)).status).toBe(200);
  });

  test("M4e-7, K-02, M-07: a hidden wording's check reaches only an Editor and the Owner, through both routes", async () => {
    const b = await board();
    await check(b);
    expect((await api.put(`/api/boards/${b.board}/versions/${b.version}/hidden`, { as: b.ana, body: { reason: "spam" } })).body).toMatchObject({ status: "done" });

    for (const reader of [b.ana, b.editor]) {
      expect((await opened(b, reader)).check, reader).toEqual(CURRENT);
      expect((await details(b, reader)).status, reader).toBe(200);
    }
    for (const reader of [b.ben, b.viewer]) {
      expect("check" in (await opened(b, reader)), reader).toBe(false);
      expect((await details(b, reader)).status, reader).toBe(404);
    }
  });
});

describe("the check's details", () => {
  test("M4e-7, K-02: anyone who may read the wording gets each source's outcome, quote, basis, and limits, the asker, the model, and the date", async () => {
    const b = await board();
    await check(b);

    const answer = await details(b, b.viewer);

    expect(answer.status).toBe(200);
    expect(answer.body).toEqual({
      version: b.version,
      rev: 1,
      verdict: "supports",
      at: new Date(NOON).toISOString(),
      sourcesGiven: 2,
      sourcesUnread: 1,
      outOfDate: false,
      askedByName: await usernameOf(b.ben),
      model: "fake",
      sources: [
        { source: b.source, name: "City library survey, 2025", outcome: "supports", reason: null, quote: "Most weekday visitors work.", basis: "The survey says so.", limits: "It covers one city." },
        { source: b.deadSource, name: "An old page", outcome: "dead_link", reason: "status_404", quote: null, basis: null, limits: null },
      ],
    });
  });

  test("M4e-7, K-02: the route answers 404 to a non-member and for a wording with no check", async () => {
    const b = await board();
    await check(b);
    expect((await api.put(`/api/boards/${b.board}/access`, { as: b.ana, body: { general: "invited", linkRole: "contributor" } })).status).toBe(200);
    const stranger = await addAccount(db.client, ids, "sam", { confirmed: true });

    expect((await details(b, stranger)).status).toBe(404);
    expect((await details(b, b.viewer, b.otherVersion)).status).toBe(404);
    expect((await details(b, b.viewer, "not-an-id")).status).toBe(404);
    expect((await details(b, b.viewer, ids.itemId())).status).toBe(404);
  });

  test("M4e-7, K-02, M-07: deleting the asker's account keeps the check and names deleted_account", async () => {
    const b = await board();
    await check(b);

    expect((await api.post("/api/account/delete", { as: b.ben, body: { username: await usernameOf(b.ben) } })).body).toEqual({ status: "done" });

    expect((await opened(b, b.viewer)).check).toEqual(CURRENT);
    expect((await details(b, b.viewer)).body.askedByName).toBe("deleted_account");
  });

  test("M4e-7, K-02: a check whose wording was deleted meanwhile isn't saved", async () => {
    const b = await board();
    const job = ids.itemId();
    await db.client.query(
      `insert into ai_job (id, kind, board_id, version_id, rev, asked_by, price, price_version, cost_cap_usd, state, created_at)
       values ($1, 'check', $2, $3, 1, $4, 1, 'v1', 0.05, 'queued', $5)`,
      [job, b.board, b.version, b.ben, NOON],
    );
    expect((await api.delete(`/api/boards/${b.board}/versions/${b.version}`, { as: b.ana })).body).toMatchObject({ status: "done" });

    const saved = await appDb.transaction().execute((trx) =>
      saveCheckResult(trx, { job, board: b.board, version: b.version, rev: 1, verdict: "supports", model: "fake", promptFingerprint: "f1", at: new Date(NOON), sources: [{ ...SUPPORTS, source: b.source }] }),
    );

    expect(saved).toEqual({ saved: false });
    expect((await db.client.query("select count(*)::int as n from ai_result where job_id = $1", [job])).rows[0].n).toBe(0);
  });
});

describe("the check in the export", () => {
  const LATER = "2026-11-16T12:01:00.000Z";

  test("M4e-7, K-02, M-07: the asker's export holds each job they asked for, with a check's verdicts", async () => {
    const b = await board();
    const job = await check(b);
    const queued = ids.itemId();
    await db.client.query(
      `insert into ai_job (id, kind, board_id, version_id, rev, asked_by, price, price_version, cost_cap_usd, state, created_at)
       values ($1, 'check', $2, $3, 1, $4, 1, 'v1', 0.05, 'queued', $5)`,
      [queued, b.board, b.otherVersion, b.ben, LATER],
    );

    const exported = (await api.get("/api/account/data", { as: b.ben })).body;

    expect(exported.aiJobs).toEqual([
      {
        job,
        kind: "check",
        board: b.board,
        version: b.version,
        rev: 1,
        state: "done",
        price: 1,
        started: new Date(NOON).toISOString(),
        claimed: null,
        ended: null,
        endedReason: null,
        check: {
          verdict: "supports",
          sources: [
            { source: b.source, outcome: "supports" },
            { source: b.deadSource, outcome: "dead_link" },
          ],
        },
      },
      { job: queued, kind: "check", board: b.board, version: b.otherVersion, rev: 1, state: "queued", price: 1, started: LATER, claimed: null, ended: null, endedReason: null },
    ]);
    // Someone who asked for nothing has an empty list, and the check isn't theirs.
    expect((await api.get("/api/account/data", { as: b.viewer })).body.aiJobs).toEqual([]);
  });
});
