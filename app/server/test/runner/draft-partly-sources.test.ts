import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createFakeClock, createSeededIds } from "@steelman/shared/testing";
import { MAX_QUOTE_CHARS } from "../../src/ai/model.ts";
import { readCheckDetails } from "../../src/check-results.ts";
import { createDatabase } from "../../src/db/database.ts";
import type { Db } from "../../src/db/database.ts";
import { argumentDraftRunner } from "../../src/runner/argument-draft.ts";
import type { ArgumentDraftLine } from "../../src/runner/argument-draft.ts";
import type { RecordedAnswer } from "../../src/runner/fake-answers.ts";
import { CHECK_DOES_NOT_FIT, fakeGateway } from "../../src/runner/gateway.ts";
import type { Gateway } from "../../src/runner/gateway.ts";
import type { JobServices } from "../../src/runner/jobs.ts";
import type { Reader } from "../../src/runner/reader.ts";
import { runJob } from "../../src/runner/run.ts";
import { wordingDraftRunner } from "../../src/runner/wording-draft.ts";
import type { DraftLine } from "../../src/runner/wording-draft.ts";
import { NOON, write as writeBoard } from "../support/board.ts";
import { useApi } from "../support/api.ts";
import { useTestDatabase } from "../support/database.ts";
import { argumentBoard, argumentReaders, found, judged, queuedArgument, searchFound, wroteArgument } from "./argument-world.ts";
import { QUOTE, TEXT, counted, noSleep, notRead, readPage, savedPages } from "./check-world.ts";
import type { Cited } from "./check-world.ts";
import { draftBoard, draftReaders, link, queuedDraft } from "./draft-world.ts";

// The sources a draft with Search on attaches (K-03, K-02, K-04, C-01; the
// builder's words of December 17: "When AI searches sources, it should add
// the sources as evidence for the argument."). Both drafts attach every page
// they cite that the check says supports the wording, or partly supports it,
// with its quote on the page. A side's draft still needs one page that
// supports it whole, and a row's draft needs one source of any kind, new or
// carried over. Every page is saved and every answer is recorded.

const db = useTestDatabase({ migrated: true });
useApi(db, { seed: 7501 });
const ids = createSeededIds(7502);
const clock = createFakeClock(new Date(NOON));
let appDb: Db;
let services: JobServices;
const row = draftReaders(db);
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

const ROW_WORDING = "Sunday opening lets working parents bring their children to the library.";
const SIDE_WORDING = "Sunday opening lets every working parent bring their children to borrow books together.";
const NARROW = "Sunday opening can let some weekday workers borrow books alongside their children.";
const REFUSED: RecordedAnswer = { delayMs: 0, costUsd: 0.001, outcome: { kind: "refusal" } };
const FAILED: RecordedAnswer = { delayMs: 0, costUsd: 0.001, outcome: { kind: "failure", reason: "It broke." } };
const NOT_THERE = "These words are nowhere on the page at all, not even once.";

const pagesFound = (numbers: number[]) => Object.fromEntries(numbers.map((n) => [found(n), readPage(found(n))]));
/** The row's write: its sources come first, so a new page's number is after them. */
const wroteRow = (pages: number[]): RecordedAnswer => ({ delayMs: 0, costUsd: 0.004, outcome: { kind: "answer", output: { wording: ROW_WORDING, citations: pages.map((page) => ({ page, title: `Page ${page} title` })) } } });
/** A check's answer with its own basis and limits. */
const checkSaid = (verdict: string, basis: string, limits: string, quote = QUOTE): RecordedAnswer => ({ delayMs: 0, costUsd: 0.001, outcome: { kind: "answer", output: { verdict, quote, basis, limits, answerCut: false } } });

interface Answers {
  search: RecordedAnswer;
  write?: RecordedAnswer;
  rewrite?: RecordedAnswer;
  check?: RecordedAnswer[];
}

/** A row's draft on a wording that cites these sources. */
async function rowDraft(cited: Cited[], reader: Reader, { search, write, check }: Answers, wrap: (inner: Gateway) => Gateway = (inner) => inner) {
  // Ana's wording cites the first of them, or none when the list is empty.
  const b = await draftBoard(db.client, appDb, ids, clock, cited);
  if (cited.length === 0) await writeBoard(db.client, b.board, () => db.client.query("delete from revision_source where version_id = $1", [b.version]));
  const job = await queuedDraft(services, b);
  const lines: DraftLine[] = [];
  const inner = counted(fakeGateway({ answers: { "wording_draft:search": [search], wording_draft: write ? [write] : [], check: check ?? [] }, wait: noSleep }));
  const result = await runJob(services, wrap(inner), job, { wording_draft: wordingDraftRunner({ reader, ids, log: (line) => lines.push(line) }) });
  const [posted] = await row.posted(b.board);
  return { b, job, result, line: lines[0]!, steps: inner.calls.map((call) => call.step), kinds: inner.calls.map((call) => call.kind), version: posted?.id };
}
/** A side's draft. */
async function sideDraft(reader: Reader, { search, write, rewrite, check }: Answers) {
  const b = await argumentBoard(db.client, appDb, ids, clock);
  const job = await queuedArgument(services, b);
  const lines: ArgumentDraftLine[] = [];
  const inner = counted(fakeGateway({ answers: { argument_draft: [search, write!, ...(rewrite ? [rewrite] : [])], check: check ?? [] }, wait: noSleep }));
  const result = await runJob(services, inner, job, { argument_draft: argumentDraftRunner({ reader, ids, log: (line) => lines.push(line) }) });
  const [posted] = await read.posted(b.board);
  return { b, job, result, line: lines[0]!, steps: inner.calls.map((call) => call.step), version: posted?.version as string | undefined, wording: posted?.wording as string | undefined };
}
const linksOf = async (version: string) => (await read.sourcesOf(version)).map((one: { locator: string }) => one.locator).sort();
const detailsOf = (board: string, version: string) => readCheckDetails(appDb, board, version, false);

async function expectNotPosted(draft: { b: { board: string; ben: string }; job: string }, reason: string) {
  expect(await read.job(draft.job)).toMatchObject({ state: "failed", ended_reason: reason, version_id: null, draft_counts: null });
  expect(await read.refunds(draft.job)).toBe(1);
  expect(await row.posted(draft.b.board)).toEqual([]);
  expect(await read.resultOf(draft.job)).toBeUndefined();
}

/** No source backed it, so it was written without one, for 1 credit (the builder's decision of December 21). */
async function expectWithoutSources(draft: { b: { board: string; ben: string }; job: string; version: string | undefined }, why: string) {
  expect(await read.job(draft.job)).toMatchObject({ state: "done", ended_reason: why, version_id: draft.version, draft_counts: { withoutSources: 1 } });
  expect(await linksOf(draft.version!)).toEqual([]);
  expect((await row.posted(draft.b.board)).map((one) => one.wording)).not.toContain(ROW_WORDING);
  expect(await row.balance(draft.b.ben)).toBe(11);
  expect(await read.resultOf(draft.job)).toBeUndefined();
}

describe("a row's draft with Search on", () => {
  test("K-03, K-02, C-01: a page that partly supports the wording is attached with its own verdict, quote, basis, and limits, and the wording's verdict is partly", async () => {
    const { b, job, result, line, version } = await rowDraft([], savedPages(pagesFound([1])), {
      search: searchFound([found(1)]),
      write: wroteRow([1]),
      check: [checkSaid("partly", "It asks residents about weekends.", "It covers one city.")],
    });
    expect(result).toMatchObject({ status: "done" });
    expect(await linksOf(version!)).toEqual([found(1)]);
    expect(await detailsOf(b.board, version!)).toMatchObject({
      verdict: "partly",
      sourcesGiven: 1,
      sourcesUnread: 0,
      sources: [{ name: "Page 1 title", outcome: "partly", quote: QUOTE, basis: "It asks residents about weekends.", limits: "It covers one city." }],
    });
    expect((await read.job(job)).draft_counts).toMatchObject({ newPagesRead: 1, citations: 1, citationsKept: 1, citationsPartly: 1 });
    expect(line).toMatchObject({ severity: "INFO", citationsKept: 1, citationsPartly: 1 });
    expect((await read.snapshotsOn(b.board)).filter((one: { asked_url: string }) => one.asked_url === found(1))).toHaveLength(1);
  });

  test("K-03, K-02: pages that support and partly support it are attached in the order cited, one that doesn't support it isn't, and the verdict is the evidence check's own for mixed sources", async () => {
    const { b, job, version } = await rowDraft([], savedPages(pagesFound([1, 2, 3])), {
      search: searchFound([found(1), found(2), found(3)]),
      write: wroteRow([1, 2, 3]),
      check: [judged("partly"), judged("doesn't support"), judged("supports")],
    });
    expect(await linksOf(version!)).toEqual([found(1), found(3)]);
    const details = await detailsOf(b.board, version!);
    expect(details).toMatchObject({ verdict: "partly", sourcesGiven: 2 });
    expect(details!.sources.map((one) => [one.name, one.outcome])).toEqual([["Page 1 title", "partly"], ["Page 3 title", "supports"]]);
    expect((await read.job(job)).draft_counts).toMatchObject({ citations: 3, citationsKept: 2, citationsPartly: 1 });
  });

  test("K-03: when every attached page supports it, the verdict is supports, and nothing is counted as partly", async () => {
    const { b, job, version } = await rowDraft([], savedPages(pagesFound([1, 2])), { search: searchFound([found(1), found(2)]), write: wroteRow([1, 2]), check: [judged("supports"), judged("supports")] });
    expect(await detailsOf(b.board, version!)).toMatchObject({ verdict: "supports", sourcesGiven: 2 });
    expect((await read.job(job)).draft_counts).not.toHaveProperty("citationsPartly");
  });

  test("K-03: a partly page is attached beside a source the row already had", async () => {
    const { b, version } = await rowDraft([link(1)], savedPages({ [link(1)]: readPage(link(1)), ...pagesFound([1]) }), { search: searchFound([found(1)]), write: wroteRow([2]), check: [judged("partly")] });
    expect(await linksOf(version!)).toEqual([found(1), link(1)].sort());
    expect(await detailsOf(b.board, version!)).toMatchObject({ verdict: "partly", sourcesGiven: 1 });
  });

  const NONE: [string, RecordedAnswer[], number[]][] = [
    ["doesn't support it", [judged("doesn't support")], [1]],
    ["can't be judged", [judged("not enough to judge")], [1]],
    ["partly supports it with a quote that isn't on the page", [judged("partly", { quote: NOT_THERE })], [1]],
    ["supports it with a quote that isn't on the page", [judged("supports", { quote: NOT_THERE })], [1]],
    ["isn't cited", [], []],
  ];
  for (const [name, check, cites] of NONE) {
    test(`K-03, K-04: when its only page ${name}, one is written without sources for 1 credit, and with a source carried over it still posts`, async () => {
      const bare = await rowDraft([], savedPages(pagesFound([1])), { search: searchFound([found(1)]), write: wroteRow(cites), check });
      expect(bare.result).toMatchObject({ status: "done" });
      expect(bare.line).toMatchObject({ severity: "INFO", ending: "without_sources" });
      await expectWithoutSources(bare, "no_citation");

      const carried = await rowDraft([link(1)], savedPages({ [link(1)]: readPage(link(1)), ...pagesFound([1]) }), { search: searchFound([found(1)]), write: wroteRow(cites.map((page) => page + 1)), check });
      expect(carried.result).toMatchObject({ status: "done" });
      expect(await linksOf(carried.version!)).toEqual([link(1)]);
    });
  }

  test("K-03, K-04: a check that isn't sent, because it doesn't fit, attaches nothing, so a row with no source gets a wording without sources", async () => {
    const draft = await rowDraft([], savedPages(pagesFound([1])), { search: searchFound([found(1)]), write: wroteRow([1]) }, (inner) => ({
      call: (request) => (request.kind === "check" ? Promise.resolve({ status: "failed", reason: CHECK_DOES_NOT_FIT, costUsd: 0 }) : inner.call(request)),
    }));
    expect(draft.result).toMatchObject({ status: "done" });
    await expectWithoutSources(draft, "no_citation");
  });

  test("K-03, K-04: with no source to carry over and no page it could read, the write with sources is never paid for", async () => {
    const reader = savedPages({ [found(1)]: notRead(found(1), "preview"), [link(1)]: notRead(link(1), "dead_link") });
    for (const [cited, citations] of [[[], []], [[], [found(1)]], [[link(1)], [found(1)]]] as const) {
      const draft = await rowDraft([...cited], reader, { search: searchFound([...citations]), write: wroteRow([]) });
      expect(draft.result).toMatchObject({ status: "done" });
      expect(draft.kinds).toEqual(["wording_draft", "wording_sketch"]);
      await expectWithoutSources(draft, "nothing_found");
    }
  });

  test("K-03, K-04: a search that was refused or failed, with nothing to carry over, ends as that fault and a warning, and not as a search that found nothing", async () => {
    for (const [search, reason] of [[REFUSED, "refused"], [FAILED, "failed"]] as const) {
      const draft = await rowDraft([], savedPages({}), { search, write: wroteRow([]) });
      expect(draft.result).toMatchObject({ status: "failed", reason });
      expect(draft.line).toMatchObject({ severity: "WARNING", reason });
      expect(draft.steps).toEqual(["search"]);
      await expectNotPosted(draft, reason);
    }
  });
});

describe("a side's draft with Search on", () => {
  const search = searchFound([found(1), found(2), found(3)]);
  const write = wroteArgument(SIDE_WORDING, [1, 2, 3]);
  const rewrite: RecordedAnswer = { delayMs: 0, costUsd: 0.02, outcome: { kind: "answer", output: { givesUp: false, option: "Yes", wording: NARROW, context: "" } } };

  test("K-03, K-02, C-01: with one page that supports it, the pages that partly support it are attached beside it, with no rewrite", async () => {
    const { b, job, line, steps, version, wording } = await sideDraft(savedPages(pagesFound([1, 2, 3])), {
      search,
      write,
      rewrite,
      check: [checkSaid("partly", "It asks residents about weekends.", "It covers one city."), judged("doesn't support"), judged("supports")],
    });
    expect(steps).not.toContain("rewrite");
    expect(wording).toBe(SIDE_WORDING);
    expect(await linksOf(version!)).toEqual([found(1), found(3)]);
    const details = await detailsOf(b.board, version!);
    expect(details).toMatchObject({ verdict: "partly", sourcesGiven: 2 });
    expect(details!.sources.map(({ name, outcome, basis, limits }) => ({ name, outcome, basis, limits }))).toEqual([
      { name: "Page 1 title", outcome: "partly", basis: "It asks residents about weekends.", limits: "It covers one city." },
      { name: "Page 3 title", outcome: "supports", basis: "The page says so.", limits: "" },
    ]);
    expect((await read.job(job)).draft_counts).toMatchObject({ citations: 3, citationsKept: 2, citationsPartly: 1 });
    expect(line).toMatchObject({ citationsKept: 2, citationsPartly: 1 });
  });

  test("K-03, K-04: with pages that only partly support it, the rewrite is still tried first, and what posts cites the rewrite's own page alone", async () => {
    const { b, job, steps, version, wording } = await sideDraft(savedPages(pagesFound([1, 2, 3])), { search, write, rewrite, check: [judged("partly"), judged("partly"), judged("doesn't support"), judged("supports")] });
    expect(steps).toEqual(["search", "write", "judge", "judge", "judge", "rewrite", "judge"]);
    expect(wording).toBe(NARROW);
    expect(await linksOf(version!)).toEqual([found(1)]);
    expect(await detailsOf(b.board, version!)).toMatchObject({ verdict: "supports", sourcesGiven: 1 });
    expect((await read.job(job)).draft_counts).not.toHaveProperty("citationsPartly");
  });

  test("K-03, K-04: with a rewrite whose page only partly supports it, the draft posts with every page that partly supports it", async () => {
    const draft = await sideDraft(savedPages(pagesFound([1, 2, 3])), { search, write, rewrite, check: [judged("partly"), judged("partly"), judged("partly"), judged("partly")] });
    expect(draft.result).toMatchObject({ status: "done" });
    expect(draft.line).toMatchObject({ rewriteEnded: "not_kept", citationsKept: 3 });
    expect(draft.wording).toBe(SIDE_WORDING);
    expect(await linksOf(draft.version!)).toEqual([found(1), found(2), found(3)]);
    expect(await read.refunds(draft.job)).toBe(0);
  });

  test("K-04: a rewrite the model refuses is a warning, as a refused search or write is", async () => {
    const { line, result } = await sideDraft(savedPages(pagesFound([1, 2, 3])), { search, write, rewrite: REFUSED, check: [judged("partly"), judged("doesn't support"), judged("doesn't support")] });
    expect(result).toMatchObject({ status: "done" });
    expect(line).toMatchObject({ severity: "WARNING", rewriteEnded: "refused" });
  });
});

test("K-02: an attached page's quote is cut to the evidence check's length, as a person's own check cuts it", async () => {
  const long = `${"Familiesvisitthelibrary".repeat(3)} `.repeat(20).trim();
  const { b, version } = await rowDraft([], savedPages({ [found(1)]: readPage(found(1), `${TEXT}${long}`) }), { search: searchFound([found(1)]), write: wroteRow([1]), check: [judged("partly", { quote: long })] });
  expect((await detailsOf(b.board, version!))!.sources[0]!.quote).toHaveLength(MAX_QUOTE_CHARS);
});
