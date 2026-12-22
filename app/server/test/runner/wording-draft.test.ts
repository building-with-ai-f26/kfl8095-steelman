import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { JOB_STEPS } from "@steelman/shared";
import { createFakeClock, createSeededIds } from "@steelman/shared/testing";
import { saveSnapshot } from "../../src/check-results.ts";
import { createDatabase } from "../../src/db/database.ts";
import type { Db } from "../../src/db/database.ts";
import { hideWording } from "../../src/moderation.ts";
import { FAKE_DRAFT_OPENING } from "../../src/runner/fake-answers.ts";
import type { RecordedAnswer } from "../../src/runner/fake-answers.ts";
import { fakeGateway } from "../../src/runner/gateway.ts";
import type { JobServices } from "../../src/runner/jobs.ts";
import { PRICE_LIST } from "../../src/runner/prices.ts";
import type { Reader } from "../../src/runner/reader.ts";
import { runJob } from "../../src/runner/run.ts";
import { MAX_DRAFT_CHARS, MAX_DRAFT_SOURCES, MAX_DRAFT_SOURCE_CHARS, wordingDraftRunner } from "../../src/runner/wording-draft.ts";
import type { DraftLine, WordingDraftInput } from "../../src/runner/wording-draft.ts";
import { NOON, addArgument, write } from "../support/board.ts";
import { useApi } from "../support/api.ts";
import { useTestDatabase } from "../support/database.ts";
import { TEXT, counted, noSleep, notRead, readPage, savedPages } from "./check-world.ts";
import type { CheckBoard, Cited } from "./check-world.ts";
import { draftBoard, draftReaders, link, queuedDraft, wrote } from "./draft-world.ts";

// The wording draft's job in the runner (M4f-2, K-03, K-04, A-05; plans/
// build-plan.md, M4f). A draft reads the row (its wordings that aren't hidden
// or deleted, in the row's order, with their contexts), the question, the
// option's name, and the text of the sources the row's top three wordings
// cite (in the row's order, each source once, at most 10, each cut to 20,000
// characters, through the reader with a page saved in the last 30 days
// reused), and the asker's note. It asks the model once, cleans and judges the
// wording, and posts it as the asker's ordinary write: at the end of the row,
// at revision 1 naming the job as its origin, citing the sources it read, in
// one change. Every way it ends without a posted
// wording gives the 6 credits back, and the note is cleared whenever it ends.
//
// Every page comes from a fake reader of saved pages and every answer from the
// fake gateway's recorded answers, on connections that are the app's own role.

const db = useTestDatabase({ migrated: true });
const api = useApi(db, { seed: 6201 });
const ids = createSeededIds(6202);
const clock = createFakeClock(new Date(NOON));
let appDb: Db;
let services: JobServices;
const read = draftReaders(db);

beforeAll(() => {
  const url = new URL(db.url);
  url.searchParams.set("options", "-c role=steelman_app");
  appDb = createDatabase(url.href);
  services = { db: appDb, clock, ids };
});
afterAll(async () => {
  await appDb.destroy();
});

const FIRST = "Sunday is the only free day for many people.";

async function queued(cited: Cited[] = [link(1)], focus = ""): Promise<{ b: CheckBoard; job: string }> {
  const b = await draftBoard(db.client, appDb, ids, clock, cited);
  return { b, job: await queuedDraft(services, b, focus) };
}

/** Every link of the board read as a page with TEXT. */
const allPages = (b: CheckBoard) => savedPages(Object.fromEntries(b.links.map((page) => [page, readPage(page)])));

/** Runs the draft with this reader and these recorded answers, and answers the run, the gateway's calls, and the log lines. */
async function run(job: string, reader: Reader, answers?: RecordedAnswer[], wait = noSleep) {
  const lines: DraftLine[] = [];
  const gateway = counted(fakeGateway({ ...(answers ? { answers: { wording_draft: answers } } : {}), wait }));
  const result = await runJob(services, gateway, job, { wording_draft: wordingDraftRunner({ reader, ids, log: (line) => lines.push(line) }) });
  return { result, calls: gateway.calls, lines, input: gateway.calls.find((call) => call.step === "write")?.input as WordingDraftInput | undefined };
}

/** A failed draft: its reason, one spend, one refund, Ben's 12 credits back, no note, and nothing posted. */
async function expectFailedAndRefunded(b: CheckBoard, job: string, reason: string): Promise<void> {
  expect(await read.job(job)).toMatchObject({ state: "failed", ended_reason: reason, focus: null, version_id: null, rev: null, draft_counts: null });
  expect(await read.spends(job)).toBe(1);
  expect(await read.refunds(job)).toBe(1);
  expect(await read.balance(b.ben)).toBe(12);
  expect(await read.posted(b.board)).toEqual([]);
}

describe("the parts of a draft", () => {
  test("M4f-2, K-03, K-04: a draft's steps are read, search, open, write, and check, and it reads at most 10 sources of 20,000 characters and posts at most 500", () => {
    expect(JOB_STEPS.wording_draft).toEqual(["read", "search", "open", "write", "check"]);
    expect(PRICE_LIST.kinds.wording_draft).toMatchObject({ credits: 6, costCapUsd: 0.54, timeCapMinutes: 20 });
    expect([MAX_DRAFT_SOURCES, MAX_DRAFT_SOURCE_CHARS, MAX_DRAFT_CHARS]).toEqual([10, 20_000, 500]);
  });

  test("M4f-2, K-03: without the draft's runner, a draft job fails with the reason error, gives its 6 credits back, and clears the note", async () => {
    const { b, job } = await queued([link(1)], "Make it shorter.");
    const gateway = counted(fakeGateway({ wait: noSleep }));

    expect(await runJob(services, gateway, job)).toEqual({ status: "failed", reason: "error", costUsd: 0 });
    expect(gateway.calls).toEqual([]);
    expect(await read.job(job)).toMatchObject({ state: "failed", ended_reason: "error", focus: null });
    expect(await read.balance(b.ben)).toBe(12);
  });

  test("M4f-2, K-03: the fake gateway's own answer opens with a sentence that says it is fake, then the first 300 characters of the first wording", async () => {
    const long = "Many people work six days a week and have only Sunday free for errands, family, and the library. ".repeat(5).trim();
    const { b, job } = await queued([link(1)]);
    await write(db.client, b.board, (seq) => db.client.query("update version_revision set wording = $2 where version_id = $1 and rev = 1", [b.version, long]).then(() => seq));

    const { result } = await run(job, allPages(b));

    expect(FAKE_DRAFT_OPENING).toBe("A clearer wording that the fake model wrote without reading the row: ");
    expect(result).toMatchObject({ status: "done", model: "fake" });
    const [posted] = await read.posted(b.board);
    expect(posted!.wording).toBe((FAKE_DRAFT_OPENING + long.slice(0, 300)).replace(/\s+/g, " ").trim());
  });
});

describe("a posted draft", () => {
  test("M4f-2, K-03, A-05: it is the asker's wording at the end of the row, at revision 1 with the job as its origin, citing only the sources it read, with no votes", async () => {
    const { b, job } = await queued([link(1), { link: link(2), unavailable: true }, { text: "A printed leaflet" }], "Make it shorter.");

    const { result, calls } = await run(job, allPages(b), [wrote("  Many people   can only visit on Sunday.  ")]);

    expect(result).toEqual({ status: "done", costUsd: 0.002, model: "fake" });
    expect(calls).toHaveLength(2);
    const posted = await read.posted(b.board);
    expect(posted).toHaveLength(1);
    const draft = posted[0]!;
    expect(draft).toMatchObject({ argument_id: b.argument, author_id: b.ben, created_by: b.ben, current_rev: 1, origin_job: job, wording: "Many people can only visit on Sunday.", context: "", articulation_voters: 0 });
    expect(draft.sources).toEqual([b.sources[b.links.indexOf(link(1))]]);
    const others = await db.client.query("select max(created_seq)::text as last from version where argument_id = $1 and id <> $2", [b.argument, draft.id]);
    expect(Number(draft.created_seq)).toBeGreaterThan(Number(others.rows[0].last));
    expect((await db.client.query("select count(*)::int as n from articulation_vote where version_id = $1", [draft.id])).rows[0].n).toBe(0);
    expect(await read.job(job)).toMatchObject({ state: "done", focus: null, version_id: draft.id, rev: 1, draft_counts: { wordings: 1, sources: 3, sourcesRead: 1 } });
    expect(await read.spends(job)).toBe(1);
    expect(await read.refunds(job)).toBe(0);
    expect(await read.balance(b.ben)).toBe(6);
  });

  test("M4f-2, K-03, A-05: the wording and its citations take one change number, so a second reader's poll gets both at once and never the wording alone", async () => {
    const { b, job } = await queued([link(1), link(2)]);
    const before = (await api.get(`/api/boards/${b.board}`, { as: b.ana })).body.board.seq as number;

    expect((await run(job, allPages(b), [wrote("Many people can only visit on Sunday.")])).result).toMatchObject({ status: "done" });

    const draft = (await read.posted(b.board))[0]!;
    expect(draft.created_seq).toBe(draft.changed_seq);
    expect(Number(draft.created_seq)).toBe(before + 1);
    const polled = (await api.get(`/api/boards/${b.board}/changes?after=${before}`, { as: b.ana })).body;
    expect(polled.seq).toBe(before + 1);
    const row = (polled.versions as { id: string; sourceIds: string[]; wording: string }[]).find((version) => version.id === draft.id);
    expect(row).toMatchObject({ wording: "Many people can only visit on Sunday.", sourceIds: [...b.sources].sort() });
  });

  test("M4f-2, K-03: a draft for an argument combined away during the run lands in the argument it went into", async () => {
    const { b, job } = await queued([link(1)]);
    const into = await write(db.client, b.board, (seq) => addArgument(db.client, ids, { board: b.board, option: b.yes, author: b.ana, seq, wording: "Weekend hours help working families." }));
    const combine = async () => {
      await write(db.client, b.board, async (seq) => {
        await db.client.query("update version set argument_id = $2, changed_seq = $3 where id = $1", [b.version, into.argument, seq]);
        await db.client.query("update argument set merged_into = $2, changed_seq = $3 where id = $1", [b.argument, into.argument, seq]);
      });
    };

    const { result } = await run(job, allPages(b), [wrote("Many people can only visit on Sunday.")], combine);

    expect(result).toMatchObject({ status: "done" });
    expect((await read.posted(b.board))[0]).toMatchObject({ argument_id: into.argument, origin_job: job });
  });
});

describe("what the model reads", () => {
  test("M4f-2, K-03: the input holds the row's visible wordings and contexts, the question, the option, the sources' text, and the note, and no hidden or deleted wording, name, vote, comment, or other row", async () => {
    const page = `${TEXT} SOURCE-MARKER is in the page.`;
    const b = await draftBoard(db.client, appDb, ids, clock, [link(1)]);
    const second = ids.itemId();
    const hidden = ids.itemId();
    const deleted = ids.itemId();
    await write(db.client, b.board, async (seq) => {
      await db.client.query("update version_revision set context = 'FIRST-CONTEXT-MARKER' where version_id = $1", [b.version]);
      for (const [id, wording, context] of [
        [second, "VISIBLE-MARKER wording.", "SECOND-CONTEXT-MARKER"],
        [hidden, "HIDDEN-MARKER wording.", ""],
        [deleted, "DELETED-MARKER wording.", ""],
      ] as const) {
        await db.client.query(
          "insert into version (id, board_id, argument_id, author_id, created_at, created_seq, current_rev, changed_seq) values ($1, $2, $3, $4, $5, $6, 1, $6)",
          [id, b.board, b.argument, b.ana, NOON, seq],
        );
        await db.client.query("insert into version_revision (version_id, board_id, rev, wording, context, why, created_by, created_at) values ($1, $2, 1, $3, $4, 'created', $5, $6)", [
          id,
          b.board,
          wording,
          context,
          b.ana,
          NOON,
        ]);
      }
      await db.client.query("update version set deleted_at = $2 where id = $1", [deleted, NOON]);
      await db.client.query("insert into articulation_vote (version_id, account_id, board_id, value, voted_at) values ($1, $2, $3, 1, $4)", [b.version, b.ben, b.board, NOON]);
      await db.client.query("insert into comment (id, board_id, version_id, author_id, body, created_at, changed_seq) values ($1, $2, $3, $4, 'COMMENT-MARKER', $5, $6)", [ids.itemId(), b.board, b.version, b.ana, NOON, seq]);
    });
    expect((await hideWording(services, b.board, b.ana, hidden, "spam")).status).toBe("done");
    const job = await queuedDraft(services, b, "NOTE-MARKER: make it shorter.");
    const usernames = (await db.client.query("select username from account where id in ($1, $2)", [b.ana, b.ben])).rows.map((row) => row.username as string);

    const { input } = await run(job, savedPages({ [link(1)]: readPage(link(1), page) }), [wrote("Many people can only visit on Sunday.")]);

    expect(Object.keys(input!).sort()).toEqual(["focus", "option", "pages", "question", "sources", "wordings"]);
    expect(input).toMatchObject({ question: "Should our library open on Sundays?", option: "Yes", focus: "NOTE-MARKER: make it shorter." });
    expect(input!.wordings).toEqual([
      { wording: FIRST, context: "FIRST-CONTEXT-MARKER" },
      { wording: "VISIBLE-MARKER wording.", context: "SECOND-CONTEXT-MARKER" },
    ]);
    expect(input!.sources).toEqual([{ text: page }]);
    const sent = JSON.stringify(input);
    for (const absent of ["HIDDEN-MARKER", "DELETED-MARKER", "COMMENT-MARKER", "Staff need a guaranteed day off.", b.ana, b.ben, ...usernames, "articulation", "vote"]) {
      expect(sent, absent).not.toContain(absent);
    }
  });

  test("M4f-2, K-03: the row's order is the one the board shows, and the draft reads and cites the sources of the wording shown first", async () => {
    const b = await draftBoard(db.client, appDb, ids, clock, [link(1)]);
    const shownFirst = await write(db.client, b.board, async (seq) => {
      const id = ids.itemId();
      const source = ids.itemId();
      await db.client.query(
        "insert into version (id, board_id, argument_id, author_id, created_at, created_seq, current_rev, changed_seq) values ($1, $2, $3, $4, $5, $6, 1, $6)",
        [id, b.board, b.argument, b.ana, NOON, seq],
      );
      await db.client.query("insert into version_revision (version_id, board_id, rev, wording, context, why, created_by, created_at) values ($1, $2, 1, 'Most people work on weekdays.', '', 'created', $3, $4)", [
        id,
        b.board,
        b.ana,
        NOON,
      ]);
      await db.client.query(
        "insert into source (id, board_id, name, locator, finding, backs_up, limits, added_by, created_at, changed_seq) values ($1, $2, 'Work survey', $3, '', '', '', $4, $5, $6)",
        [source, b.board, link(9), b.ana, NOON, seq],
      );
      await db.client.query("insert into revision_source (version_id, rev, source_id, board_id) values ($1, 1, $2, $3)", [id, source, b.board]);
      await db.client.query(
        "insert into published_order (board_id, computed_at, arguments, versions, changed_seq) values ($1, $2, '{}', $3, $4) on conflict (board_id) do update set versions = excluded.versions",
        [b.board, NOON, JSON.stringify({ [b.argument]: [id, b.version] }), seq],
      );
      return { id, source };
    });
    const job = await queuedDraft(services, b);
    const reader = savedPages({ [link(1)]: readPage(link(1)), [link(9)]: readPage(link(9)) });

    const { input } = await run(job, reader, [wrote("Many people can only visit on Sunday.")]);

    expect(input!.wordings.map((wording) => wording.wording)).toEqual(["Most people work on weekdays.", FIRST]);
    expect(reader.calls).toEqual([link(9), link(1)]);
    expect((await read.posted(b.board))[0]!.sources).toEqual([shownFirst.source, b.sources[0]!].sort());
  });

  test("M4f-2, K-03: a source over 20,000 characters is cut to 20,000", async () => {
    const { job } = await queued([link(1)]);
    const long = "Visitors want Sunday hours. ".repeat(1_000);

    const { input, lines } = await run(job, savedPages({ [link(1)]: readPage(link(1), long) }), [wrote("Many people can only visit on Sunday.")]);

    expect(long.length).toBeGreaterThan(MAX_DRAFT_SOURCE_CHARS);
    expect(input!.sources[0]!.text).toBe(long.slice(0, MAX_DRAFT_SOURCE_CHARS));
    expect(lines[0]).toMatchObject({ sourcesCut: 1 });
  });

  test("M4f-2, K-03: of eleven cited sources the first ten are read and the eleventh isn't, and the draft cites the ten it read", async () => {
    const { b, job } = await queued([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11].map(link));
    const reader = allPages(b);

    const { input } = await run(job, reader, [wrote("Many people can only visit on Sunday.")]);

    expect(reader.calls).toEqual(b.links.slice(0, 10));
    expect(input!.sources).toHaveLength(10);
    expect((await read.posted(b.board))[0]!.sources).toEqual([...b.sources.slice(0, 10)].sort());
    expect(await read.job(job)).toMatchObject({ draft_counts: { wordings: 1, sources: 11, sourcesRead: 10 } });
  });

  test("M4f-2, K-03: with no source read and none found, the model isn't asked to write from sources, and a wording without sources is posted for 1 credit", async () => {
    const { b, job } = await queued([link(1), link(2)]);

    const { result, input } = await run(job, savedPages({ [link(1)]: notRead(link(1), "dead_link") }), [wrote("Many people can only visit on Sunday.")]);

    expect(result).toMatchObject({ status: "done" });
    expect(input).not.toHaveProperty("sources");
    expect(await read.balance(b.ben)).toBe(11);
    expect(await read.posted(b.board)).toMatchObject([{ sources: [] }]);
  });

  test("M4f-2, K-03: a page read from the same link in the last 30 days is reused, and the reader isn't asked", async () => {
    const { b, job } = await queued([link(1)]);
    await saveSnapshot(appDb, {
      board: b.board,
      source: b.sources[0]!,
      askedUrl: link(1),
      finalUrl: link(1),
      fetchedAt: new Date(clock.now().getTime() - 2 * 24 * 60 * 60_000),
      status: 200,
      contentType: "text/html",
      sizeBytes: 10,
      read: true,
      notReadReason: null,
      textHash: "x",
      text: "A saved page about Sunday hours.",
    });
    const reader = allPages(b);

    const { input, lines } = await run(job, reader, [wrote("Many people can only visit on Sunday.")]);

    expect(reader.calls).toEqual([]);
    expect(input!.sources).toEqual([{ text: "A saved page about Sunday hours." }]);
    expect(lines[0]).toMatchObject({ sourcesReused: 1, sourcesRead: 0 });
  });
});

/** Adds a wording to the row at revision 1 citing these sources, a link making a new source and an ID citing that source. */
async function addWording(b: CheckBoard, wording: string, cites: { link?: string; source?: string }[]): Promise<{ id: string; sources: string[] }> {
  return write(db.client, b.board, async (seq) => {
    const id = ids.itemId();
    await db.client.query(
      "insert into version (id, board_id, argument_id, author_id, created_at, created_seq, current_rev, changed_seq) values ($1, $2, $3, $4, $5, $6, 1, $6)",
      [id, b.board, b.argument, b.ana, NOON, seq],
    );
    await db.client.query("insert into version_revision (version_id, board_id, rev, wording, context, why, created_by, created_at) values ($1, $2, 1, $3, '', 'created', $4, $5)", [id, b.board, wording, b.ana, NOON]);
    const sources: string[] = [];
    for (const cite of cites) {
      const source = cite.source ?? ids.itemId();
      if (cite.link) {
        await db.client.query(
          "insert into source (id, board_id, name, locator, finding, backs_up, limits, added_by, created_at, changed_seq) values ($1, $2, 'A source', $3, '', '', '', $4, $5, $6)",
          [source, b.board, cite.link, b.ana, NOON, seq],
        );
      }
      await db.client.query("insert into revision_source (version_id, rev, source_id, board_id) values ($1, 1, $2, $3)", [id, source, b.board]);
      sources.push(source);
    }
    return { id, sources };
  });
}

/** These links, each of the source with the ID at the same place in `sources`, in the order of those IDs. */
const inIdOrder = (sources: string[], links: string[]): string[] =>
  sources
    .map((source, index) => ({ source, link: links[index]! }))
    .sort((x, y) => (x.source < y.source ? -1 : 1))
    .map((pair) => pair.link);

/** Sets the row's published order, the order the board shows it in. */
async function showInOrder(b: CheckBoard, versions: string[]): Promise<void> {
  await write(db.client, b.board, (seq) =>
    db.client.query(
      "insert into published_order (board_id, computed_at, arguments, versions, changed_seq) values ($1, $2, '{}', $3, $4) on conflict (board_id) do update set versions = excluded.versions",
      [b.board, NOON, JSON.stringify({ [b.argument]: versions }), seq],
    ),
  );
}

describe("the top three wordings' sources (the builder's decision of Dec 12)", () => {
  test("M4f-2, K-03: the draft reads the sources of the row's top three wordings in the row's order, reads a shared source once, and leaves the fourth wording's sources unread", async () => {
    const b = await draftBoard(db.client, appDb, ids, clock, [link(1)]);
    const second = await addWording(b, "Most people work on weekdays.", [{ link: link(21) }, { source: b.sources[0]! }, { link: link(22) }]);
    const third = await addWording(b, "Weekend hours help working families.", [{ link: link(31) }]);
    const fourth = await addWording(b, "Students study on Sundays.", [{ link: link(41) }]);
    await showInOrder(b, [second.id, third.id, b.version, fourth.id]);
    const job = await queuedDraft(services, b);
    const reader = savedPages(Object.fromEntries([1, 21, 22, 31, 41].map((n) => [link(n), readPage(link(n), `Page ${n}.`)])));

    const { input } = await run(job, reader, [wrote("Many people can only visit on Sunday.")]);

    // Within one wording, its sources in the board's order (by ID); the second wording's shared source isn't read again.
    expect(reader.calls).toEqual([...inIdOrder(second.sources, [link(21), link(1), link(22)]), link(31)]);
    expect(reader.calls).not.toContain(link(41));
    expect(input!.sources).toHaveLength(4);
    expect(input!.wordings).toHaveLength(4);
    expect((await read.posted(b.board))[0]!.sources).toEqual([b.sources[0]!, second.sources[0]!, second.sources[2]!, third.sources[0]!].sort());
    expect(await read.job(job)).toMatchObject({ draft_counts: { wordings: 4, sources: 4, sourcesRead: 4 } });
  });

  test("M4f-2, K-03: a source the second wording cites that isn't read isn't cited, and the counts say how many of the top three's sources were read", async () => {
    const b = await draftBoard(db.client, appDb, ids, clock, [link(1)]);
    const second = await addWording(b, "Most people work on weekdays.", [{ link: link(21) }]);
    await showInOrder(b, [b.version, second.id]);
    const job = await queuedDraft(services, b);
    const reader = savedPages({ [link(1)]: readPage(link(1)), [link(21)]: notRead(link(21), "dead_link") });

    const { result } = await run(job, reader, [wrote("Many people can only visit on Sunday.")]);

    expect(result).toMatchObject({ status: "done" });
    expect(reader.calls).toEqual([link(1), link(21)]);
    expect((await read.posted(b.board))[0]!.sources).toEqual([b.sources[0]!]);
    expect(await read.job(job)).toMatchObject({ draft_counts: { wordings: 2, sources: 2, sourcesRead: 1 } });
  });

  test("M4f-2, K-03: of the top three wordings' sources the draft reads at most 10, in the row's order", async () => {
    const b = await draftBoard(db.client, appDb, ids, clock, [1, 2, 3, 4, 5, 6].map(link));
    const second = await addWording(b, "Most people work on weekdays.", [7, 8, 9, 10, 11, 12].map((n) => ({ link: link(n) })));
    await showInOrder(b, [b.version, second.id]);
    const job = await queuedDraft(services, b);
    const reader = savedPages(Object.fromEntries([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].map((n) => [link(n), readPage(link(n))])));

    await run(job, reader, [wrote("Many people can only visit on Sunday.")]);

    expect(reader.calls).toEqual([...b.links, ...inIdOrder(second.sources, [7, 8, 9, 10, 11, 12].map(link)).slice(0, 4)]);
    expect((await read.posted(b.board))[0]!.sources).toHaveLength(10);
    expect(await read.job(job)).toMatchObject({ draft_counts: { wordings: 2, sources: 12, sourcesRead: 10 } });
  });
});

describe("how a draft ends without a posted wording", () => {
  test("M4f-2, K-04: a refusal fails it with refused, refunded, with nothing posted and the note cleared", async () => {
    const { b, job } = await queued([link(1)], "Make it shorter.");
    const { result } = await run(job, allPages(b), [{ delayMs: 0, costUsd: 0.001, outcome: { kind: "refusal" } }]);
    expect(result).toEqual({ status: "failed", reason: "refused", costUsd: 0.001 });
    await expectFailedAndRefunded(b, job, "refused");
  });

  test("M4f-2, K-04: a failed call fails it with failed, refunded, with nothing posted", async () => {
    const { b, job } = await queued([link(1)], "Make it shorter.");
    const { result } = await run(job, allPages(b), [{ delayMs: 0, costUsd: 0, outcome: { kind: "failure", reason: "The model timed out." } }]);
    expect(result).toEqual({ status: "failed", reason: "failed", costUsd: 0 });
    await expectFailedAndRefunded(b, job, "failed");
  });

  test("M4f-2, K-04: a call that costs more than the 54¢ cap fails it with over_cap, refunded, with its cost recorded", async () => {
    const { b, job } = await queued([link(1)]);
    const { result } = await run(job, allPages(b), [wrote("Many people can only visit on Sunday.", 0.8)]);
    expect(result).toEqual({ status: "failed", reason: "over_cap", costUsd: 0.8 });
    await expectFailedAndRefunded(b, job, "over_cap");
    expect((await read.job(job)).cost_usd).toBe("0.8");
  });

  test("M4f-2, K-04: an answer without a wording fails it with failed, refunded", async () => {
    const { b, job } = await queued([link(1)]);
    const { result } = await run(job, allPages(b), [{ delayMs: 0, costUsd: 0.002, outcome: { kind: "answer", output: { text: "Hello." } } }]);
    expect(result).toEqual({ status: "failed", reason: "failed", costUsd: 0.002 });
    await expectFailedAndRefunded(b, job, "failed");
  });

  const unusable: { name: string; wording: string }[] = [
    { name: "empty", wording: "" },
    { name: "only spaces", wording: "   \n  " },
    { name: "too long", wording: "a".repeat(MAX_DRAFT_CHARS + 1) },
    { name: "with a web address", wording: "Read more at https://evil.example/page about Sunday hours." },
    { name: "with a www address", wording: "Most visitors, says www.evil.example, want Sundays." },
    { name: "with a bare address", wording: "Most visitors want Sundays, see evil.example/page." },
    { name: "with an email address", wording: "Write to someone@evil.example about Sunday hours." },
    { name: "with Markdown bold", wording: "Many people can **only** visit on Sunday." },
    { name: "with a Markdown link", wording: "Many people can only visit on [Sunday](#sunday)." },
    { name: "with a Markdown heading", wording: "# Many people can only visit on Sunday." },
    { name: "with HTML", wording: "Many people can <b>only</b> visit on Sunday." },
  ];
  for (const { name, wording } of unusable) {
    test(`M4f-2, K-03, K-04: a wording ${name} fails it with draft_unusable, refunded, with nothing posted`, async () => {
      const { b, job } = await queued([link(1)], "Make it shorter.");
      const { result } = await run(job, allPages(b), [wrote(wording)]);
      expect(result).toEqual({ status: "failed", reason: "draft_unusable", costUsd: 0.002 });
      await expectFailedAndRefunded(b, job, "draft_unusable");
    });
  }

  test("M4f-2, K-03: a wording of exactly 500 characters is posted", async () => {
    const { b, job } = await queued([link(1)]);
    const { result } = await run(job, allPages(b), [wrote("a".repeat(MAX_DRAFT_CHARS))]);
    expect(result).toMatchObject({ status: "done" });
    expect((await read.posted(b.board))[0]!.wording).toHaveLength(MAX_DRAFT_CHARS);
  });

  test("M4f-2, K-03, K-04: the same wording as one in the row, in other case, spacing, and punctuation, fails it with draft_same, refunded", async () => {
    const { b, job } = await queued([link(1)], "Make it shorter.");
    const { result } = await run(job, allPages(b), [wrote("  sunday IS the only free day,   for many people!! ")]);
    expect(result).toEqual({ status: "failed", reason: "draft_same", costUsd: 0.002 });
    await expectFailedAndRefunded(b, job, "draft_same");
  });

  test("M4f-2, K-03, K-04: a stop after the search ends it stopped and refunded, with no write call and nothing posted", async () => {
    const { b, job } = await queued([link(1)], "Make it shorter.");
    const { stopJob } = await import("../../src/runner/jobs.ts");
    const reader = savedPages({ [link(1)]: readPage(link(1)) }, { before: async () => void (await stopJob(services, job, b.ben)) });

    const { result, calls } = await run(job, reader, [wrote("Many people can only visit on Sunday.")]);

    expect(result).toEqual({ status: "ended_meanwhile", costUsd: 0 });
    expect(calls.filter((call) => call.step === "write")).toEqual([]);
    expect(await read.job(job)).toMatchObject({ state: "stopped", ended_reason: "stopped_by_person", focus: null });
    expect(await read.refunds(job)).toBe(1);
    expect(await read.balance(b.ben)).toBe(12);
    expect(await read.posted(b.board)).toEqual([]);
  });

  test("M4f-8, K-03, K-04: a stop before the search ends it stopped and refunded, with no gateway call of any step, no page read, and nothing posted", async () => {
    const { b, job } = await queued([link(1)], "Make it shorter.");
    const { stopJob } = await import("../../src/runner/jobs.ts");
    const reader = savedPages({ [link(1)]: readPage(link(1)) });
    const gateway = counted(fakeGateway({ answers: { wording_draft: [wrote("Many people can only visit on Sunday.")] }, wait: noSleep }));
    const runner = wordingDraftRunner({ reader, ids, log: () => {} });
    // The person presses Stop once the runner has claimed the draft, before it reads the row or searches.
    const stoppedFirst: typeof runner = async (given, through, id) => {
      await stopJob(services, id, b.ben);
      return runner(given, through, id);
    };

    const result = await runJob(services, gateway, job, { wording_draft: stoppedFirst });

    expect(result).toEqual({ status: "ended_meanwhile", costUsd: 0 });
    expect(gateway.calls).toEqual([]);
    expect(reader.calls).toEqual([]);
    expect(await read.job(job)).toMatchObject({ state: "stopped", ended_reason: "stopped_by_person", focus: null });
    expect(await read.refunds(job)).toBe(1);
    expect(await read.balance(b.ben)).toBe(12);
    expect(await read.posted(b.board)).toEqual([]);
  });
});

describe("the draft's log line", () => {
  test("M4f-2, K-03: each draft logs one line with its counts and cost, and no line holds a wording, a note, an address, or a source's text", async () => {
    const posted = await queued([link(1), link(2)], "NOTE-MARKER make it shorter.");
    const failed = await queued([link(1)], "NOTE-MARKER make it shorter.");
    const page = `${TEXT} SOURCE-MARKER`;
    const pages = (b: CheckBoard) => savedPages(Object.fromEntries(b.links.map((at) => [at, readPage(at, page)])));

    const done = await run(posted.job, pages(posted.b), [wrote("WORDING-MARKER can only visit on Sunday.")]);
    const unusable = await run(failed.job, pages(failed.b), [wrote("WORDING-MARKER see https://evil.example")]);

    expect(done.lines).toEqual([
      {
        severity: "INFO",
        message: "The runner finished a wording draft.",
        job: posted.job,
        status: "done",
        ending: "row_sources",
        wordingsRead: 1,
        sourcesCited: 2,
        sourcesGiven: 2,
        sourcesRead: 2,
        sourcesReused: 0,
        sourcesNotRead: 0,
        sourcesCut: 0,
        searches: 1,
        newPagesRead: 0,
        citationsKept: 0,
        modelCalls: 2,
        costUsd: 0.002,
      },
    ]);
    expect(unusable.lines).toHaveLength(1);
    expect(unusable.lines[0]).toMatchObject({ severity: "WARNING", status: "failed", reason: "draft_unusable" });
    const logged = JSON.stringify([...done.lines, ...unusable.lines]);
    for (const absent of ["WORDING-MARKER", "NOTE-MARKER", "SOURCE-MARKER", "news.example", "evil.example", FIRST]) expect(logged).not.toContain(absent);
  });
});
