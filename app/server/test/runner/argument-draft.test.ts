import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createFakeClock, createSeededIds } from "@steelman/shared/testing";
import { createDatabase } from "../../src/db/database.ts";
import type { Db } from "../../src/db/database.ts";
import { MAX_LIMITS_CHARS } from "../../src/ai/model.ts";
import { ADDRESS_REMOVED } from "../../src/runner/check.ts";
import { argumentDraftRunner, checkCitations, notNew, openCandidates } from "../../src/runner/argument-draft.ts";
import type { ArgumentDraftLine } from "../../src/runner/argument-draft.ts";
import type { RecordedAnswer } from "../../src/runner/fake-answers.ts";
import { CHECK_DOES_NOT_FIT, fakeGateway } from "../../src/runner/gateway.ts";
import type { Gateway } from "../../src/runner/gateway.ts";
import { stopJob } from "../../src/runner/jobs.ts";
import type { JobServices } from "../../src/runner/jobs.ts";
import { priceOf } from "../../src/runner/prices.ts";
import type { Reader } from "../../src/runner/reader.ts";
import { runJob } from "../../src/runner/run.ts";
import { NOON, write } from "../support/board.ts";
import { useApi } from "../support/api.ts";
import { useTestDatabase } from "../support/database.ts";
import { QUOTE, TEXT, counted, noSleep, notRead, readPage, savedPages } from "./check-world.ts";
import type { CheckBoard } from "./check-world.ts";
import { START_CREDITS, argumentBoard, argumentReaders, found, judged, queuedArgument, searchFound, wroteArgument } from "./argument-world.ts";

// The side's argument draft in the runner (M4g-3, K-03, K-02, K-04, A-03,
// C-01; plans/ai-buildout.md §4 and the M4g backlog). It searches, opens the
// pages the search cited through the reader 3 at a time, writes, checks that
// the argument is new to the side, checks each citation with the evidence
// check's request, and saves the argument, its sources, their snapshots, and
// the check's result in one change. Every way it ends without an argument
// gives the credits back. Every page comes from a fake reader of saved pages
// and every answer from the fake gateway's recorded answers.

const db = useTestDatabase({ migrated: true });
useApi(db, { seed: 6801 });
const ids = createSeededIds(6802);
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

const NEW = "Sunday opening lets working parents bring their children to borrow books together.";

/** Every page the search may find, read as a page with TEXT, which holds QUOTE. */
const pagesFound = (numbers: number[], text = TEXT) => savedPages(Object.fromEntries(numbers.map((n) => [found(n), readPage(found(n), text)])));

async function queued(focus = "") {
  const b = await argumentBoard(db.client, appDb, ids, clock);
  return { b, job: await queuedArgument(services, b, focus) };
}

/** Runs the draft with this reader and these recorded answers, and answers the run, the gateway's calls, and the log lines. */
async function run(job: string, reader: Reader, answers: { draft: RecordedAnswer[]; check?: RecordedAnswer[] }, gatewayFor?: (inner: Gateway) => Gateway) {
  const lines: ArgumentDraftLine[] = [];
  const inner = counted(fakeGateway({ answers: { argument_draft: answers.draft, check: answers.check ?? [] }, wait: noSleep }));
  const gateway = gatewayFor ? gatewayFor(inner) : inner;
  const result = await runJob(services, gateway, job, { argument_draft: argumentDraftRunner({ reader, ids, log: (line) => lines.push(line) }) });
  return { result, calls: inner.calls, lines };
}

/** A failed draft: its reason, one spend, one refund, Ben's credits back, no note, and nothing posted. */
async function expectRefunded(b: CheckBoard, job: string, reason: string) {
  expect(await read.job(job)).toMatchObject({ state: "failed", ended_reason: reason, focus: null, version_id: null, draft_counts: null });
  expect(await read.spends(job)).toBe(1);
  expect(await read.refunds(job)).toBe(1);
  expect(await read.balance(b.ben)).toBe(START_CREDITS());
  expect(await read.posted(b.board)).toEqual([]);
  expect(await read.resultOf(job)).toBeUndefined();
}

/** No source backed it, so it was written without one, for 1 credit (the builder's decision of December 21). */
async function expectWithoutSources(b: CheckBoard, job: string, why: string) {
  expect(await read.job(job)).toMatchObject({ state: "done", ended_reason: why, focus: null, draft_counts: { withoutSources: 1, citationsKept: 0 } });
  expect(await read.balance(b.ben)).toBe(START_CREDITS() - 1);
  const [posted, ...more] = await read.posted(b.board);
  expect(more).toEqual([]);
  expect(posted.wording).not.toBe(NEW);
  expect(await read.sourcesOf(posted.version)).toEqual([]);
  expect(await read.resultOf(job)).toBeUndefined();
}

describe("a posted argument", () => {
  test("M4g-3, K-03, A-03, C-01: posted with two of three citations kept, the argument, its sources, their snapshots, and its check arrive in one change", async () => {
    const { b, job } = await queued("Look into what families say.");
    const { result, calls } = await run(job, pagesFound([1, 2, 3]), {
      draft: [searchFound([found(1), found(2), found(3)]), wroteArgument(NEW, [1, 2, 3])],
      check: [judged("supports"), judged("doesn't support"), judged("supports")],
    });

    expect(result).toMatchObject({ status: "done" });
    const [posted, ...more] = await read.posted(b.board);
    expect(more).toEqual([]);
    expect(posted).toMatchObject({ option_id: b.yes, author_id: b.ben, wording: NEW, context: "Families can only visit at the weekend.", origin_job: job });
    const sources = await read.sourcesOf(posted.version);
    expect(sources.map((source: { name: string; locator: string; added_by: string; finding: string }) => [source.name, source.locator, source.added_by, source.finding])).toEqual([
      ["Page 1 title", found(1), b.ben, ""],
      ["Page 3 title", found(3), b.ben, ""],
    ]);
    // One change number for the argument, its wording, its sources, and its check.
    const seq = posted.argument_seq;
    expect(posted.version_seq).toBe(seq);
    for (const source of sources) expect(source.changed_seq).toBe(seq);
    expect(await read.resultOf(job)).toMatchObject({ verdict: "supports", sources_given: 2, sources_unread: 0, changed_seq: seq });
    const checked = await read.resultSources(job);
    expect(checked.map((one: { outcome: string; quote: string }) => [one.outcome, one.quote])).toEqual([
      ["supports", QUOTE],
      ["supports", QUOTE],
    ]);
    // A snapshot of each kept page, and none of the page that wasn't kept.
    const snapshots = await read.snapshotsOn(b.board);
    expect(snapshots.filter((one: { asked_url: string }) => one.asked_url.startsWith("https://found-")).map((one: { asked_url: string }) => one.asked_url).sort()).toEqual([found(1), found(3)]);
    expect(snapshots.every((one: { text: string | null }) => one.text === null || !one.text.includes("found-2"))).toBe(true);
    expect(await read.job(job)).toMatchObject({ state: "done", focus: null, version_id: posted.version, rev: 1, draft_counts: { searches: 1, pagesFound: 3, pagesRead: 3, pagesLeftOut: 0, citations: 3, citationsKept: 2 } });
    expect(await read.spends(job)).toBe(1);
    expect(await read.refunds(job)).toBe(0);
    // A search, a write, and three checks, in that order.
    expect(calls.map((call) => `${call.kind}:${call.step}`)).toEqual(["argument_draft:search", "argument_draft:write", "check:judge", "check:judge", "check:judge"]);
  });

  test("M4g-3, K-03: the search sees only the search view, the write sees the pages, and a check sees the draft's wording, the question, and the side", async () => {
    const { b, job } = await queued("Look into what families say.");
    const { calls } = await run(job, pagesFound([1]), { draft: [searchFound([found(1)]), wroteArgument(NEW, [1])], check: [judged("supports")] });
    const search = calls[0]!.input as { view: { question: string; side: string; lines: string[]; note: string } };
    expect(search.view).toMatchObject({ side: "Yes", note: "Look into what families say." });
    expect(Object.keys(search.view).sort()).toEqual(["lines", "note", "question", "side"]);
    const write = calls[1]!.input as { pages: { text: string }[]; reason: string };
    expect(write.pages).toEqual([{ text: TEXT }]);
    expect(write.reason).toBe("Whether Sunday hours help families.");
    expect(calls[2]!.input).toMatchObject({ wording: NEW, side: "Yes", sourceText: TEXT, address: found(1) });
    expect(b.board).toBeTruthy();
  });

  test("M4g-3, K-03, K-04: with 6 pages of 20,000 characters the write step reads all 6, because they fit the limit exactly", async () => {
    const { job } = await queued();
    const long = "Families visit on Sundays. ".repeat(1000).slice(0, 20_000);
    const { calls } = await run(job, pagesFound([1, 2, 3, 4, 5, 6], long), {
      draft: [searchFound([1, 2, 3, 4, 5, 6].map(found)), wroteArgument(NEW, [1])],
      check: [judged("supports", { quote: long.split(" ").slice(0, 12).join(" ") })],
    });
    expect((calls[1]!.input as { pages: unknown[] }).pages).toHaveLength(6);
  });

  test("M4g-3, K-03: a citation of page 7 of 6 is dropped, and the others are checked", async () => {
    const { job } = await queued();
    const { result, calls } = await run(job, pagesFound([1, 2, 3, 4, 5, 6]), {
      draft: [searchFound([1, 2, 3, 4, 5, 6].map(found)), wroteArgument(NEW, [7, 1])],
      check: [judged("supports")],
    });
    expect(result).toMatchObject({ status: "done" });
    expect(calls.filter((call) => call.kind === "check")).toHaveLength(1);
  });

  test("M4g-3, K-03: a job delivered twice runs once", async () => {
    const { b, job } = await queued();
    const reader = pagesFound([1]);
    const answers = { draft: [searchFound([found(1)]), wroteArgument(NEW, [1])], check: [judged("supports")] };
    const [first, second] = await Promise.all([run(job, reader, answers), run(job, reader, answers)]);
    expect([first.result.status, second.result.status].sort()).toEqual(["done", "skipped"]);
    expect(await read.posted(b.board)).toHaveLength(1);
    expect(await read.spends(job)).toBe(1);
  });

  test("M4g-3, K-03: while the reader and the gateway are called, no connection to this database is idle in a transaction", async () => {
    const { job } = await queued();
    const open = async () => (await db.client.query("select count(*)::int as n from pg_stat_activity where datname = current_database() and state like 'idle in transaction%'")).rows[0].n as number;
    const seen: number[] = [];
    const reader = savedPages({ [found(1)]: readPage(found(1)) }, { before: async () => void seen.push(await open()) });
    const { result } = await run(job, reader, { draft: [searchFound([found(1)]), wroteArgument(NEW, [1])], check: [judged("supports")] }, (inner) => ({
      async call(request) {
        seen.push(await open());
        return inner.call(request);
      },
    }));
    expect(result).toMatchObject({ status: "done" });
    expect(seen.length).toBeGreaterThan(3);
    expect(seen.every((n) => n === 0)).toBe(true);
  });
});

describe("how a draft ends without an argument", () => {
  test("M4g-3, K-04: a search with no candidates never calls the write, and one is written without sources", async () => {
    const { b, job } = await queued();
    const { result, calls } = await run(job, pagesFound([]), { draft: [searchFound(["javascript:alert(1)"]), wroteArgument(NEW, [1])] });
    expect(result).toMatchObject({ status: "done" });
    expect(calls.map((call) => `${call.kind}:${call.step}`)).toEqual(["argument_draft:search", "argument_sketch:write"]);
    await expectWithoutSources(b, job, "nothing_found");
  });

  test("M4g-3, K-04: candidates none of which could be read, a dead link and a preview among them, leave one to be written without sources", async () => {
    const { b, job } = await queued();
    const reader = savedPages({ [found(1)]: notRead(found(1), "dead_link"), [found(2)]: notRead(found(2), "preview"), [found(3)]: { answered: false } });
    const { result, calls } = await run(job, reader, { draft: [searchFound([found(1), found(2), found(3)]), wroteArgument(NEW, [1])] });
    expect(result).toMatchObject({ status: "done" });
    expect(reader.calls).toEqual([found(1), found(2), found(3)]);
    expect(calls).toHaveLength(2);
    await expectWithoutSources(b, job, "nothing_found");
    // A page not kept leaves no row and no text.
    expect((await read.snapshotsOn(b.board)).filter((one: { asked_url: string }) => one.asked_url.startsWith("https://found-"))).toEqual([]);
  });

  test("M4g-3, K-03: an unusable wording ends draft_unusable", async () => {
    const { b, job } = await queued();
    const { result } = await run(job, pagesFound([1]), { draft: [searchFound([found(1)]), wroteArgument("See https://elsewhere.test for more.", [1])] });
    expect(result).toMatchObject({ status: "failed", reason: "draft_unusable" });
    await expectRefunded(b, job, "draft_unusable");
  });

  test("M4g-3, K-03: a repeat of an argument on the side ends not_new before any check is asked", async () => {
    const { b, job } = await queued();
    const first = (await db.client.query("select wording from version_revision where version_id = $1", [b.version])).rows[0].wording as string;
    const { result, calls } = await run(job, pagesFound([1]), { draft: [searchFound([found(1)]), wroteArgument(first, [1])], check: [judged("supports")] });
    expect(result).toMatchObject({ status: "failed", reason: "not_new" });
    expect(calls.filter((call) => call.kind === "check")).toEqual([]);
    await expectRefunded(b, job, "not_new");
  });

  test("M4g-3, K-03, K-02: with no page that supports it whole, the page that partly supports it is attached", async () => {
    const { b, job } = await queued();
    const { result } = await run(job, pagesFound([1, 2]), { draft: [searchFound([found(1), found(2)]), wroteArgument(NEW, [1, 2])], check: [judged("partly"), judged("doesn't support")] });
    expect(result).toMatchObject({ status: "done" });
    const [posted] = await read.posted(b.board);
    expect(posted).toMatchObject({ wording: NEW });
    expect((await read.sourcesOf(posted.version)).map((one: { locator: string }) => one.locator)).toEqual([found(1)]);
    expect(await read.refunds(job)).toBe(0);
  });

  test("M4g-3, K-02: a citation whose quote isn't in the page isn't kept, and with none left one is written without sources", async () => {
    const { b, job } = await queued();
    const { result } = await run(job, pagesFound([1]), { draft: [searchFound([found(1)]), wroteArgument(NEW, [1])], check: [judged("supports", { quote: "These words are nowhere on the page at all, not even once." })] });
    expect(result).toMatchObject({ status: "done" });
    await expectWithoutSources(b, job, "no_citation");
  });

  test("M4g-3, K-03: a write that cites nothing is thrown away, and one is written without sources", async () => {
    const { b, job } = await queued();
    const { result } = await run(job, pagesFound([1]), { draft: [searchFound([found(1)]), wroteArgument(NEW, [])] });
    expect(result).toMatchObject({ status: "done" });
    await expectWithoutSources(b, job, "no_citation");
  });

  const DURING: [string, string, (b: CheckBoard) => Promise<unknown>][] = [
    ["the option deleted", "option_gone", (b) => write(db.client, b.board, (seq) => db.client.query("update option set deleted_at = $2, changed_seq = $3 where id = $1", [b.yes, NOON, seq]))],
    ["the steelman closed", "no_longer_allowed", (b) => db.client.query("update board set closed_at = $2 where id = $1", [b.board, NOON])],
    [
      "the asker made a Voter",
      "no_longer_allowed",
      async (b) => {
        await db.client.query("update board set general_access = 'invited' where id = $1", [b.board]);
        await db.client.query("update board_member set role = 'voter' where board_id = $1 and account_id = $2", [b.board, b.ben]);
      },
    ],
    ["the asker suspended", "no_longer_allowed", (b) => db.client.query("update account set suspended_at = $2 where id = $1", [b.ben, NOON])],
    ["AI turned off for the steelman", "ai_turned_off", (b) => db.client.query("update board set ai_on = false where id = $1", [b.board])],
  ];
  for (const [name, reason, change] of DURING) {
    test(`M4g-3, K-03, K-04: ${name} during the run ends ${reason}, refunded, with nothing on the steelman`, async () => {
      const { b, job } = await queued();
      const reader = savedPages({ [found(1)]: readPage(found(1)) }, { before: async () => void (await change(b)) });
      const { result } = await run(job, reader, { draft: [searchFound([found(1)]), wroteArgument(NEW, [1])], check: [judged("supports")] });
      expect(result).toMatchObject({ status: "failed", reason });
      await expectRefunded(b, job, reason);
    });
  }

  const REFUSAL: RecordedAnswer = { delayMs: 0, costUsd: 0.001, outcome: { kind: "refusal" } };
  for (const [name, answers] of [
    ["the search", { draft: [REFUSAL] }],
    ["the write", { draft: [searchFound([found(1)]), REFUSAL] }],
    ["a check", { draft: [searchFound([found(1)]), wroteArgument(NEW, [1])], check: [REFUSAL] }],
  ] as const) {
    test(`M4g-3, K-04: a refusal at ${name} ends refused`, async () => {
      const { b, job } = await queued();
      const { result } = await run(job, pagesFound([1]), { draft: [...answers.draft], check: [...("check" in answers ? answers.check : [])] });
      expect(result).toMatchObject({ status: "failed", reason: "refused" });
      await expectRefunded(b, job, "refused");
    });
  }

  test("M4g-3, K-04: a cost over the cap at the third check ends over_cap with its cost recorded", async () => {
    const { b, job } = await queued();
    const cap = priceOf("argument_draft").costCapUsd;
    const { result } = await run(job, pagesFound([1, 2, 3]), {
      draft: [searchFound([found(1), found(2), found(3)]), wroteArgument(NEW, [1, 2, 3])],
      check: [judged("supports"), judged("supports"), judged("supports", { costUsd: cap })],
    });
    expect(result).toMatchObject({ status: "failed", reason: "over_cap" });
    await expectRefunded(b, job, "over_cap");
  });

  test("M4g-3, K-03, K-04: a stop before the write ends stopped and refunded with nothing posted", async () => {
    const { b, job } = await queued();
    const reader = savedPages({ [found(1)]: readPage(found(1)) }, { before: async () => void (await stopJob(services, job, b.ben)) });
    const { result, calls } = await run(job, reader, { draft: [searchFound([found(1)]), wroteArgument(NEW, [1])] });
    expect(result).toMatchObject({ status: "ended_meanwhile" });
    expect(calls.map((call) => call.step)).toEqual(["search"]);
    expect(await read.refunds(job)).toBe(1);
    expect(await read.posted(b.board)).toEqual([]);
  });

  test("M4g-3, K-03, K-04: a stop between checks ends stopped and refunded with nothing posted", async () => {
    const { b, job } = await queued();
    let checks = 0;
    const { result } = await run(job, pagesFound([1, 2]), { draft: [searchFound([found(1), found(2)]), wroteArgument(NEW, [1, 2])], check: [judged("supports"), judged("supports")] }, (inner) => ({
      async call(request) {
        const answer = await inner.call(request);
        if (request.kind === "check" && ++checks === 1) await stopJob(services, job, b.ben);
        return answer;
      },
    }));
    expect(result).toMatchObject({ status: "ended_meanwhile" });
    expect(checks).toBe(1);
    expect(await read.refunds(job)).toBe(1);
    expect(await read.posted(b.board)).toEqual([]);
  });
});

describe("the parts, on their own", () => {
  test("M4g-3, K-03: openCandidates and checkCitations called alone give the same results as inside the job", async () => {
    const { b, job } = await queued();
    const reader = pagesFound([1, 2]);
    const opened = await openCandidates(services, reader, [found(1), found(2), found(3)]);
    expect(opened.map((page) => page.address)).toEqual([found(1), found(2)]);
    expect(opened[0]).toMatchObject({ text: TEXT, finalUrl: found(1) });
    const gateway = fakeGateway({ answers: { check: [judged("supports"), judged("doesn't support")] }, wait: noSleep });
    const checked = await checkCitations(gateway, { job, promptVersion: "check-test", maxCostUsd: 0.5 }, { wording: NEW, question: "Q", side: "Yes" }, [
      { page: opened[0]!, title: "One" },
      { page: opened[1]!, title: "Two" },
    ]);
    expect(checked.status).toBe("checked");
    if (checked.status === "checked") expect(checked.kept.map((one) => [one.title, one.quote])).toEqual([["One", QUOTE]]);
    expect(b.board).toBeTruthy();
  });

  test("K-03, K-04: a citation whose check doesn't fit what the job may still spend is left out, and the one after it is still checked", async () => {
    const opened = await openCandidates(services, pagesFound([1, 2]), [found(1), found(2)]);
    const inner = fakeGateway({ answers: { check: [judged("supports")] }, wait: noSleep });
    let asked = 0;
    const gateway: Gateway = { call: (request) => (++asked === 1 ? Promise.resolve({ status: "failed", reason: CHECK_DOES_NOT_FIT, costUsd: 0 }) : inner.call(request)) };

    const checked = await checkCitations(gateway, { job: "a-draft", promptVersion: "check-test", maxCostUsd: 0.5 }, { wording: NEW, question: "Q", side: "Yes" }, [
      { page: opened[0]!, title: "One" },
      { page: opened[1]!, title: "Two" },
    ]);

    expect(checked).toMatchObject({ status: "checked", calls: 1, kept: [{ title: "Two" }] });
  });

  test("K-03: the basis and limits a kept citation saves hold no web address and stay within the check's lengths", async () => {
    const opened = await openCandidates(services, pagesFound([1]), [found(1)]);
    const gateway: Gateway = {
      call: () => Promise.resolve({ status: "answered", model: "fake", costUsd: 0.001, output: { verdict: "supports", quote: QUOTE, basis: "Read more at https://evil.example/now today.", limits: `See evil.example. ${"x".repeat(5_000)}` } }),
    };

    const checked = await checkCitations(gateway, { job: "a-draft", promptVersion: "check-test", maxCostUsd: 0.5 }, { wording: NEW, question: "Q", side: "Yes" }, [{ page: opened[0]!, title: "One" }]);

    if (checked.status !== "checked") return expect.fail(checked.status);
    expect(checked.kept[0]!.basis).toBe(`Read more at ${ADDRESS_REMOVED} today.`);
    expect(checked.kept[0]!.limits).toContain(ADDRESS_REMOVED);
    expect(checked.kept[0]!.limits).not.toContain("evil.example");
    expect(checked.kept[0]!.limits).toHaveLength(MAX_LIMITS_CHARS);
  });

  test("M4g-3, K-03: the new-idea check fails a draft whose distinct words overlap 60% or more with a wording on the side", () => {
    expect(notNew("Sunday opening helps working parents visit the library.", ["Working parents visit the library on Sunday because opening helps."])).toBe(true);
    expect(notNew(NEW, ["Students need a quiet place to study in the evenings."])).toBe(false);
    expect(notNew(NEW, [])).toBe(false);
  });

  test("M4g-3, K-03: the log line holds counts and no wording, note, address, query, or text", async () => {
    const { job } = await queued("NOTE-MARKER look into families");
    const { lines } = await run(job, pagesFound([1]), { draft: [searchFound([found(1)]), wroteArgument(NEW, [1])], check: [judged("supports")] });
    expect(lines).toHaveLength(1);
    const text = JSON.stringify(lines);
    for (const banned of [NEW, "NOTE-MARKER", "found-1", QUOTE, "Whether Sunday hours", TEXT.slice(0, 30)]) expect(text).not.toContain(banned);
    expect(lines[0]).toMatchObject({ job, status: "done", searches: 1, pagesFound: 1, pagesRead: 1, citations: 1, citationsKept: 1 });
  });
});

describe("asking again before every paid step (the second reader, Dec 15)", () => {
  const after = (step: string, change: () => Promise<unknown>) => (inner: Gateway): Gateway => ({
    async call(request) {
      const answer = await inner.call(request);
      if (request.step === step) await change();
      return answer;
    },
  });

  test("M4g-3, K-03, K-04: AI turned off after the search ends ai_turned_off with no page opened and no write", async () => {
    const { b, job } = await queued();
    const reader = pagesFound([1]);
    const { result, calls } = await run(job, reader, { draft: [searchFound([found(1)]), wroteArgument(NEW, [1])], check: [judged("supports")] }, after("search", () => db.client.query("update board set ai_on = false where id = $1", [b.board])));
    expect(result).toMatchObject({ status: "failed", reason: "ai_turned_off" });
    expect(reader.calls).toEqual([]);
    expect(calls.map((call) => call.step)).toEqual(["search"]);
    await expectRefunded(b, job, "ai_turned_off");
  });

  test("M4g-3, K-03, K-04: the steelman closed after the write ends no_longer_allowed with no check", async () => {
    const { b, job } = await queued();
    const { result, calls } = await run(job, pagesFound([1]), { draft: [searchFound([found(1)]), wroteArgument(NEW, [1])], check: [judged("supports")] }, after("write", () => db.client.query("update board set closed_at = $2 where id = $1", [b.board, NOON])));
    expect(result).toMatchObject({ status: "failed", reason: "no_longer_allowed" });
    expect(calls.filter((call) => call.kind === "check")).toEqual([]);
    await expectRefunded(b, job, "no_longer_allowed");
  });

  test("M4g-3, K-03, K-04: AI turned off after the first check ends ai_turned_off with no second check", async () => {
    const { b, job } = await queued();
    const { result, calls } = await run(job, pagesFound([1, 2]), { draft: [searchFound([found(1), found(2)]), wroteArgument(NEW, [1, 2])], check: [judged("supports"), judged("supports")] }, after("judge", () => db.client.query("update board set ai_on = false where id = $1", [b.board])));
    expect(result).toMatchObject({ status: "failed", reason: "ai_turned_off" });
    expect(calls.filter((call) => call.kind === "check")).toHaveLength(1);
    await expectRefunded(b, job, "ai_turned_off");
  });

  test("M4g-3, K-03, K-04: AI turned off after the first batch of pages opens no second batch", async () => {
    const { b, job } = await queued();
    const inner = pagesFound([1, 2, 3, 4, 5, 6]);
    const reader: Reader & { calls: string[] } = {
      calls: inner.calls,
      async read(address) {
        const answer = await inner.read(address);
        if (inner.calls.length === 3) await db.client.query("update board set ai_on = false where id = $1", [b.board]);
        return answer;
      },
    };
    const { result, calls } = await run(job, reader, { draft: [searchFound([1, 2, 3, 4, 5, 6].map(found)), wroteArgument(NEW, [1])] });
    expect(result).toMatchObject({ status: "failed", reason: "ai_turned_off" });
    expect(inner.calls).toHaveLength(3);
    expect(calls.map((call) => call.step)).toEqual(["search"]);
  });
});

describe("the citations' cap in the runner", () => {
  test("M4g-3, K-03: a write that cites 5 pages has only its first 3 checked", async () => {
    const { job } = await queued();
    const { calls } = await run(job, pagesFound([1, 2, 3, 4, 5]), {
      draft: [searchFound([1, 2, 3, 4, 5].map(found)), wroteArgument(NEW, [1, 2, 3, 4, 5])],
      check: [judged("supports"), judged("supports"), judged("supports"), judged("supports"), judged("supports")],
    });
    expect(calls.filter((call) => call.kind === "check").map((call) => (call.input as { address: string }).address)).toEqual([found(1), found(2), found(3)]);
  });
});
