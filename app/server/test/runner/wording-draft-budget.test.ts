import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createFakeClock, createSeededIds } from "@steelman/shared/testing";
import { createDatabase } from "../../src/db/database.ts";
import type { Db } from "../../src/db/database.ts";
import { fakeGateway } from "../../src/runner/gateway.ts";
import type { JobServices } from "../../src/runner/jobs.ts";
import { runJob } from "../../src/runner/run.ts";
import { MAX_DRAFT_SOURCE_CHARS, wordingDraftRunner } from "../../src/runner/wording-draft.ts";
import type { WordingDraftInput } from "../../src/runner/wording-draft.ts";
import { NOON, write } from "../support/board.ts";
import { useApi } from "../support/api.ts";
import { useTestDatabase } from "../support/database.ts";
import { counted, noSleep, readPage, savedPages } from "./check-world.ts";
import type { CheckBoard } from "./check-world.ts";
import { draftBoard, draftReaders, link, queuedDraft, wrote } from "./draft-world.ts";

// A wording draft's write step reads at most about 120,000 characters of
// source text (K-03, K-04, M4f-7; plans/ai-buildout.md §13, answer 26). With
// saved pages and a recorded answer, a row whose top wordings cite 10 sources
// of 20,000 characters each sends the model 6 of them, the first wording's
// first, cites only those 6, and records the 4 it left out in draft_counts.

const db = useTestDatabase({ migrated: true });
useApi(db, { seed: 6701 });
const ids = createSeededIds(6702);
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

/** A page of exactly 20,000 characters that opens with its own marker. */
const page = (n: number): string => {
  const marker = `SOURCE-MARKER-${n} `;
  return marker + "Sunday hours matter to visitors. ".repeat(700).slice(0, MAX_DRAFT_SOURCE_CHARS - marker.length);
};

/** Adds a second wording to the row at revision 1, citing a new source for each link. */
async function addWording(b: CheckBoard, wording: string, links: string[]): Promise<{ id: string; sources: string[] }> {
  return write(db.client, b.board, async (seq) => {
    const id = ids.itemId();
    await db.client.query(
      "insert into version (id, board_id, argument_id, author_id, created_at, created_seq, current_rev, changed_seq) values ($1, $2, $3, $4, $5, $6, 1, $6)",
      [id, b.board, b.argument, b.ana, NOON, seq],
    );
    await db.client.query("insert into version_revision (version_id, board_id, rev, wording, context, why, created_by, created_at) values ($1, $2, 1, $3, '', 'created', $4, $5)", [id, b.board, wording, b.ana, NOON]);
    const sources: string[] = [];
    for (const locator of links) {
      const source = ids.itemId();
      await db.client.query(
        "insert into source (id, board_id, name, locator, finding, backs_up, limits, added_by, created_at, changed_seq) values ($1, $2, 'A source', $3, '', '', '', $4, $5, $6)",
        [source, b.board, locator, b.ana, NOON, seq],
      );
      await db.client.query("insert into revision_source (version_id, rev, source_id, board_id) values ($1, 1, $2, $3)", [id, source, b.board]);
      sources.push(source);
    }
    return { id, sources };
  });
}

/** Each source's link number, in the board's order of the sources' IDs. */
const inIdOrder = (sources: string[], numbers: number[]): { source: string; n: number }[] =>
  sources.map((source, index) => ({ source, n: numbers[index]! })).sort((x, y) => (x.source < y.source ? -1 : 1));

describe("the write step's limit on source text", () => {
  test("M4f-7, K-03, K-04: a row citing 10 sources of 20,000 characters sends the model 6, the first wording's first, and records 4 left out", async () => {
    const firstNumbers = [1, 2, 3, 4];
    const secondNumbers = [5, 6, 7, 8, 9, 10];
    const b = await draftBoard(db.client, appDb, ids, clock, firstNumbers.map(link));
    const second = await addWording(b, "Most people work on weekdays.", secondNumbers.map(link));
    await write(db.client, b.board, (seq) =>
      db.client.query("insert into published_order (board_id, computed_at, arguments, versions, changed_seq) values ($1, $2, '{}', $3, $4)", [
        b.board,
        NOON,
        JSON.stringify({ [b.argument]: [b.version, second.id] }),
        seq,
      ]),
    );
    const job = await queuedDraft(services, b);
    const reader = savedPages(Object.fromEntries([...firstNumbers, ...secondNumbers].map((n) => [link(n), readPage(link(n), page(n))])));
    const gateway = counted(fakeGateway({ answers: { wording_draft: [wrote("Many people can only visit on Sunday.")] }, wait: noSleep }));

    const result = await runJob(services, gateway, job, { wording_draft: wordingDraftRunner({ reader, ids, log: () => {} }) });

    expect(result).toMatchObject({ status: "done" });
    const input = gateway.calls.find((call) => call.step === "write")!.input as WordingDraftInput;
    // The board's sources and links come in the order of the sources' IDs already (check-world.ts).
    const first = b.sources.map((source, index) => ({ source, n: firstNumbers[firstNumbers.map(link).indexOf(b.links[index]!)]! }));
    const rest = inIdOrder(second.sources, secondNumbers);
    const kept = [...first, ...rest.slice(0, 2)];
    const leftOut = rest.slice(2);
    expect(input.sources).toHaveLength(6);
    expect(input.sources.map((one) => one.text.length)).toEqual([20_000, 20_000, 20_000, 20_000, 20_000, 20_000]);
    expect(input.sources.map((one) => one.text.slice(0, one.text.indexOf(" ")))).toEqual(kept.map(({ n }) => `SOURCE-MARKER-${n}`));
    const sent = JSON.stringify(input);
    for (const { n } of leftOut) expect(sent).not.toContain(`SOURCE-MARKER-${n} `);
    expect((await read.posted(b.board))[0]!.sources).toEqual(kept.map(({ source }) => source).sort());
    expect(await read.job(job)).toMatchObject({ state: "done", draft_counts: { wordings: 2, sources: 10, sourcesRead: 6, sourcesLeftOut: 4 } });
  });

  test("M4f-7, K-03: a draft whose sources fit records none left out", async () => {
    const b = await draftBoard(db.client, appDb, ids, clock, [link(1), link(2)]);
    const job = await queuedDraft(services, b);
    const reader = savedPages({ [link(1)]: readPage(link(1), page(1)), [link(2)]: readPage(link(2), page(2)) });
    const gateway = counted(fakeGateway({ answers: { wording_draft: [wrote("Many people can only visit on Sunday.")] }, wait: noSleep }));

    await runJob(services, gateway, job, { wording_draft: wordingDraftRunner({ reader, ids, log: () => {} }) });

    expect((gateway.calls.find((call) => call.step === "write")!.input as WordingDraftInput).sources).toHaveLength(2);
    expect(await read.job(job)).toMatchObject({ state: "done", draft_counts: { wordings: 1, sources: 2, sourcesRead: 2, sourcesLeftOut: 0 } });
  });
});
