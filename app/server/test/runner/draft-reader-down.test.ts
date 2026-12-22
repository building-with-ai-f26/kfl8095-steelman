import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createFakeClock, createSeededIds } from "@steelman/shared/testing";
import { createDatabase } from "../../src/db/database.ts";
import type { Db } from "../../src/db/database.ts";
import { argumentDraftRunner } from "../../src/runner/argument-draft.ts";
import type { RecordedAnswer } from "../../src/runner/fake-answers.ts";
import { fakeGateway } from "../../src/runner/gateway.ts";
import type { JobServices } from "../../src/runner/jobs.ts";
import { priceOf } from "../../src/runner/prices.ts";
import type { ReaderAnswer } from "../../src/runner/reader.ts";
import { runJob } from "../../src/runner/run.ts";
import { wordingDraftRunner } from "../../src/runner/wording-draft.ts";
import { NOON } from "../support/board.ts";
import { useApi } from "../support/api.ts";
import { useTestDatabase } from "../support/database.ts";
import { argumentBoard, argumentReaders, found, queuedArgument, searchFound } from "./argument-world.ts";
import { counted, noSleep, notRead, savedPages } from "./check-world.ts";
import type { Cited } from "./check-world.ts";
import { draftBoard, link, queuedDraft } from "./draft-world.ts";

// A draft with Search on while Steelman's own page reader is down (K-03, K-04;
// found by the second reader on December 21). That is our outage, and not a
// search that found nothing to read: the draft fails, every credit comes back,
// and the log warns. When the reader did answer for at least one page, the
// draft goes on without sources, as it does for pages that can't be read.

const db = useTestDatabase({ migrated: true });
useApi(db, { seed: 7901 });
const ids = createSeededIds(7902);
const clock = createFakeClock(new Date(NOON));
let appDb: Db;
let services: JobServices;
const read = argumentReaders(db);
beforeAll(() => {
  const url = new URL(db.url);
  url.searchParams.set("options", "-c role=steelman_app");
  appDb = createDatabase(url.href);
  services = { db: appDb, clock, ids };
});
afterAll(async () => {
  await appDb.destroy();
});

const PRICE = { side: () => priceOf("argument_draft").credits, row: () => priceOf("wording_draft").credits };
const plain: RecordedAnswer = { delayMs: 0, costUsd: 0.003, outcome: { kind: "answer", output: { option: "Yes", wording: "People who work on weekdays would finally get a day when they can borrow books in person.", context: "" } } };

/** Runs a draft whose search finds these pages. The reader answers for the pages in `pages`, and for no other. A row's wordings cite `cited`. */
async function draft(where: "side" | "row", finds: string[], pages: Record<string, ReaderAnswer>, cited: Cited[] = [{ link: link(1), unavailable: true }]) {
  const b = where === "side" ? await argumentBoard(db.client, appDb, ids, clock) : await draftBoard(db.client, appDb, ids, clock, cited);
  const job = where === "side" ? await queuedArgument(services, b) : await queuedDraft(services, b);
  const before = await read.balance(b.ben);
  const gateway = counted(fakeGateway({ answers: { argument_draft: [searchFound(finds)], "wording_draft:search": [searchFound(finds)], argument_sketch: [plain], wording_sketch: [plain] }, wait: noSleep }));
  const lines: object[] = [];
  const parts = { reader: savedPages(pages), ids, log: (line: object) => void lines.push(line) };
  const result = await runJob(services, gateway, job, { argument_draft: argumentDraftRunner(parts), wording_draft: wordingDraftRunner(parts) });
  return { where, b, job, result, line: lines[0], came: (await read.balance(b.ben)) - before, asked: gateway.calls.map((call) => call.kind), read: parts.reader.calls };
}
type Drafted = Awaited<ReturnType<typeof draft>>;

async function expectOutage({ where, b, job, result, line, came, asked }: Drafted) {
  expect(result).toMatchObject({ status: "failed", reason: "failed", costUsd: 0.01 });
  expect(asked).toHaveLength(1);
  expect(await read.job(job)).toMatchObject({ state: "failed", ended_reason: "failed", version_id: null });
  expect([await read.spends(job), await read.refunds(job), came]).toEqual([1, 1, PRICE[where]()]);
  expect(await read.posted(b.board)).toEqual([]);
  expect(line).toMatchObject({ severity: "WARNING", reason: "failed", ending: "failed" });
  expect(line).not.toHaveProperty("withoutSources");
}
async function expectWithoutSources({ where, b, job, result, line, came }: Drafted) {
  expect(result).toMatchObject({ status: "done" });
  expect(await read.job(job)).toMatchObject({ state: "done", ended_reason: "nothing_found" });
  expect(came).toBe(PRICE[where]() - 1);
  expect(await read.posted(b.board)).toHaveLength(1);
  expect(line).toMatchObject({ severity: "INFO", ending: "without_sources" });
}

for (const where of ["side", "row"] as const) {
  describe(`a ${where}'s draft`, () => {
    test("K-03, K-04: when the reader answered for none of the pages it tried, it fails as an outage does, with every credit back and a warning", async () => {
      const down = await draft(where, [found(1), found(2)], {});
      expect(down.read).toEqual([found(1), found(2)]);
      await expectOutage(down);
    });

    test("K-03, K-04: when the reader answered for one page and it couldn't be read, it goes on without sources for 1 credit", async () => {
      await expectWithoutSources(await draft(where, [found(1), found(2)], { [found(1)]: notRead(found(1), "dead_link") }));
    });

    test("K-03, K-04: when the search found no page, no read was tried, so it goes on without sources", async () => {
      const none = await draft(where, [], {});
      expect(none.read).toEqual([]);
      await expectWithoutSources(none);
    });
  });
}

describe("a row's own sources", () => {
  test("K-03, K-04: count too: with the reader down for them, and no page found or none answered for, it fails as an outage", async () => {
    for (const finds of [[], [found(1)]]) {
      const down = await draft("row", finds, {}, [link(1), link(2)]);
      expect(down.read).toHaveLength(2 + finds.length);
      await expectOutage(down);
    }
  });

  test("K-03, K-04: one that the reader answered for, or a found page that it did, makes it a mix, which goes on without sources", async () => {
    await expectWithoutSources(await draft("row", [found(1)], { [link(1)]: notRead(link(1), "preview") }, [link(1), link(2)]));
    await expectWithoutSources(await draft("row", [found(1)], { [found(1)]: notRead(found(1), "blocked") }, [link(1)]));
  });
});
