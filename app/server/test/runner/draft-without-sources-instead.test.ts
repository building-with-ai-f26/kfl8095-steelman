import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createFakeClock, createSeededIds } from "@steelman/shared/testing";
import { MODELS } from "../../src/ai/model.ts";
import { aiMarkOf } from "../../src/ai-mark.ts";
import { createDatabase } from "../../src/db/database.ts";
import type { Db } from "../../src/db/database.ts";
import { argumentDraftRunner } from "../../src/runner/argument-draft.ts";
import { MODEL_STEP_MS } from "../../src/runner/check.ts";
import { draftPromptVersion } from "../../src/runner/draft-model.ts";
import type { RecordedAnswer } from "../../src/runner/fake-answers.ts";
import { fakeGateway } from "../../src/runner/gateway.ts";
import type { Gateway, GatewayRequest } from "../../src/runner/gateway.ts";
import { jobsOf, stopJob } from "../../src/runner/jobs.ts";
import type { JobServices } from "../../src/runner/jobs.ts";
import { draftRoutes, openRouterDraftsGateway, routedGateway } from "../../src/runner/openrouter-drafts.ts";
import type { OpenRouterFetch } from "../../src/runner/openrouter.ts";
import { priceOf } from "../../src/runner/prices.ts";
import { runJob } from "../../src/runner/run.ts";
import { sketchRoomUsd, sketchView } from "../../src/runner/sketch.ts";
import { wordingDraftRunner } from "../../src/runner/wording-draft.ts";
import { readSnapshot } from "../../src/read.ts";
import { NOON, write as writeBoard } from "../support/board.ts";
import { useApi } from "../support/api.ts";
import { useTestDatabase } from "../support/database.ts";
import { argumentBoard, argumentReaders, found, judged, queuedArgument, searchFound, wroteArgument } from "./argument-world.ts";
import { TEXT, counted, noSleep, notRead, readPage, savedPages } from "./check-world.ts";
import type { CheckBoard } from "./check-world.ts";
import { draftBoard, queuedDraft } from "./draft-world.ts";

// When no source backs a draft with Search on, the same job writes one without
// sources, for the price of the matching draft without sources (K-03, K-04;
// plans/build-plan.md, M4g, "A draft with Search on ends with an argument",
// the builder's decision of December 21). It never sees the discarded draft or
// the pages. The rest of the credits come back in the save's own transaction.
// Every page and answer here is recorded, and nothing touches the network.

const db = useTestDatabase({ migrated: true });
useApi(db, { seed: 7701 });
const ids = createSeededIds(7702);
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

const DISCARDED = "DISCARDED Sunday opening raised visits by forty percent across every city branch last year.";
const PLAIN = "People who work on weekdays would finally get a day when they can borrow books in person.";
const PAGE = `${TEXT} PAGE-MARKER`;
const REFUSED: RecordedAnswer = { delayMs: 0, costUsd: 0.002, outcome: { kind: "refusal" } };
const FAILED: RecordedAnswer = { delayMs: 0, costUsd: 0.002, outcome: { kind: "failure", reason: "It broke." } };
const NOT_THERE = "These words are nowhere on the page at all, not even once.";
const plain = (output: Record<string, unknown> = {}, costUsd = 0.003): RecordedAnswer => ({ delayMs: 0, costUsd, outcome: { kind: "answer", output: { option: "Yes", wording: PLAIN, context: "It is the one day most of them have.", ...output } } });
const reader = savedPages({ [found(1)]: readPage(found(1), PAGE), [found(2)]: readPage(found(2), PAGE), [found(9)]: notRead(found(9), "preview") });

type Where = "side" | "row";
interface Answers {
  search: RecordedAnswer;
  write?: RecordedAnswer;
  check?: RecordedAnswer[];
  /** The draft without sources' answers. */
  plain?: RecordedAnswer[];
}
const KIND = { side: "argument_draft", row: "wording_draft" } as const;
const PLAIN_KIND = { side: "argument_sketch", row: "wording_sketch" } as const;
const cites = (where: Where, pages: number[]): RecordedAnswer => (where === "side" ? wroteArgument(DISCARDED, pages) : { delayMs: 0, costUsd: 0.004, outcome: { kind: "answer", output: { wording: DISCARDED, citations: pages.map((page) => ({ page, title: `Page ${page} title` })) } } });

/** Ben queues a draft with Search on. The row's wording cites no source, so nothing is carried over. */
async function queued(where: Where, focus = "") {
  if (where === "side") {
    const b = await argumentBoard(db.client, appDb, ids, clock);
    return { b, job: await queuedArgument(services, b, focus) };
  }
  const b = await draftBoard(db.client, appDb, ids, clock, []);
  await writeBoard(db.client, b.board, () => db.client.query("delete from revision_source where version_id = $1", [b.version]));
  return { b, job: await queuedDraft(services, b, focus) };
}
const kindsWith = (log: (line: object) => void) => ({ argument_draft: argumentDraftRunner({ reader, ids, log }), wording_draft: wordingDraftRunner({ reader, ids, log }) });

async function draft(where: Where, answers: Answers, { wrap = (inner) => inner, focus = "" }: { wrap?: (inner: Gateway, job: string, b: CheckBoard) => Gateway; focus?: string } = {}) {
  const { b, job } = await queued(where, focus);
  const before = await read.balance(b.ben);
  const inner = counted(
    fakeGateway({
      answers: {
        ...(where === "side" ? { argument_draft: [answers.search, answers.write ?? cites("side", [1])] } : { "wording_draft:search": [answers.search], wording_draft: [answers.write ?? cites("row", [1])] }),
        check: answers.check ?? [],
        [PLAIN_KIND[where]]: answers.plain ?? [],
      },
      wait: noSleep,
    }),
  );
  const lines: Record<string, unknown>[] = [];
  const kinds = kindsWith((line) => lines.push(line as Record<string, unknown>));
  const gateway = wrap(inner, job, b);
  const result = await runJob(services, gateway, job, kinds);
  return { b, job, before, result, line: lines[0]!, calls: inner.calls, asked: inner.calls.map((call) => `${call.kind}:${call.step}`), again: () => runJob(services, gateway, job, kinds) };
}
type Drafted = Awaited<ReturnType<typeof draft>>;

const ledger = async (job: string) => (await db.client.query("select amount, reason, note, refund_of is not null as back from credit_ledger where job_id = $1 order by id", [job])).rows;
const PRICE = { side: () => priceOf("argument_draft").credits, row: () => priceOf("wording_draft").credits };

async function expectPlain(where: Where, { b, job, before, result, line, calls }: Drafted, why: "nothing_found" | "no_citation") {
  expect(result).toMatchObject({ status: "done" });
  const [posted, ...more] = await read.posted(b.board);
  expect(more).toEqual([]);
  expect(posted).toMatchObject({ wording: PLAIN, context: where === "side" ? "It is the one day most of them have." : "", origin_job: job, author_id: b.ben });
  if (where === "row") expect(posted.argument).toBe(b.argument);
  else expect(posted).toMatchObject({ option_id: b.yes });
  expect(await read.sourcesOf(posted.version)).toEqual([]);
  expect(await read.resultOf(job)).toBeUndefined();
  expect((await read.snapshotsOn(b.board)).filter((one: { asked_url: string }) => one.asked_url.includes("found-"))).toEqual([]);
  expect(await read.job(job)).toMatchObject({ state: "done", ended_reason: why, focus: null, version_id: posted.version, rev: 1, draft_counts: { searches: 1, citationsKept: 0, withoutSources: 1 } });
  // The whole price came back and the smaller one was spent, in the save's transaction.
  const price = PRICE[where]();
  expect(await ledger(job)).toEqual([
    { amount: -price, reason: "spend", note: null, back: false },
    { amount: price, reason: "refund", note: "without_sources", back: true },
    { amount: -1, reason: "spend", note: null, back: false },
  ]);
  expect(await read.balance(b.ben)).toBe(before + price - 1);
  // The draft without sources is asked for with its own kind's prompt version, and never sees the discarded draft or a page.
  const asked = calls.at(-1)!;
  expect(asked).toMatchObject({ kind: PLAIN_KIND[where], step: "write", promptVersion: draftPromptVersion(PLAIN_KIND[where]) });
  expect(asked.input).toMatchObject({ options: expect.any(Array), focus: null });
  expect(JSON.stringify(asked.input)).not.toMatch(/DISCARDED|PAGE-MARKER|found-|title/);
  expect(line).toMatchObject({ severity: "INFO", status: "done", ending: "without_sources", noSource: why, withoutSources: 1 });
  expect(JSON.stringify(line)).not.toMatch(/DISCARDED|PAGE-MARKER|found-|borrow books/);
}
async function expectRefunded({ b, job, before }: Drafted, reason: string, state = "failed") {
  const price = -(await ledger(job))[0].amount;
  expect(await read.job(job)).toMatchObject({ state, ended_reason: reason, version_id: null, focus: null });
  expect(await ledger(job)).toEqual([expect.objectContaining({ amount: -price }), expect.objectContaining({ amount: price, reason: "refund", note: reason })]);
  expect(await read.balance(b.ben)).toBe(before + price);
  expect(await read.posted(b.board)).toEqual([]);
}

for (const where of ["side", "row"] as const) {
  const none = { search: searchFound([found(1)]), check: [judged("doesn't support")] };

  describe(`a ${where}'s draft that no source backs is written without sources, for 1 credit`, () => {
    const CASES: [string, Answers, "nothing_found" | "no_citation"][] = [
      ["the search finds no page", { search: searchFound([]) }, "nothing_found"],
      ["no page it finds can be read", { search: searchFound([found(9)]) }, "nothing_found"],
      ["the draft cites no page", { search: searchFound([found(1)]), write: cites(where, []) }, "no_citation"],
      ["the draft cites only a page that wasn't sent", { search: searchFound([found(1)]), write: cites(where, [7]) }, "no_citation"],
      ["its page doesn't support it", none, "no_citation"],
      ["its page can't be judged", { ...none, check: [judged("not enough to judge")] }, "no_citation"],
      ["the check's quote isn't on the page", { ...none, check: [judged("supports", { quote: NOT_THERE })] }, "no_citation"],
    ];
    for (const [name, answers, why] of CASES) {
      test(`K-03, K-04, A-03: when ${name}`, async () => {
        await expectPlain(where, await draft(where, { ...answers, plain: [plain()] }), why);
      });
    }

    test("K-04: every cost of the job counts, and a task delivered again changes nothing", async () => {
      const done = await draft(where, { ...none, plain: [plain()] });
      expect(Number((await read.job(done.job)).cost_usd)).toBeCloseTo(0.01 + 0.004 + 0.001 + 0.003, 9);
      const before = await ledger(done.job);
      expect(await done.again()).toEqual({ status: "skipped" });
      expect(await ledger(done.job)).toEqual(before);
      expect(await read.posted(done.b.board)).toHaveLength(1);
    });

    test("K-02, K-03: the card goes back to its write step, and the job list says it is writing without sources and then what it cost", async () => {
      const seen: unknown[] = [];
      const done = await draft(where, { ...none, plain: [plain()] }, {
        wrap: (inner, _job, b) => ({
          async call(request) {
            const [running] = (await jobsOf(services, b.ben, () => {})).running;
            seen.push([request.kind, running!.step, running!.withoutSources]);
            return inner.call(request);
          },
        }),
      });
      expect(seen).toEqual([[KIND[where], "search", undefined], [KIND[where], "write", undefined], ["check", "check", undefined], [PLAIN_KIND[where], "write", true]]);
      const [ended] = (await jobsOf(services, done.b.ben, () => {})).ended;
      expect(ended).toMatchObject({ state: "done", price: PRICE[where](), paid: 1, withoutSources: true, endedReason: "no_citation" });
    });

    test("K-03: it is given the asker's note, as a draft without sources is", async () => {
      const done = await draft(where, { ...none, plain: [plain()] }, { focus: "Think about families." });
      expect(done.calls.at(-1)!.input).toMatchObject({ focus: "Think about families." });
    });

    test("K-01: the mark's counts say that it searched and wrote without sources", async () => {
      const done = await draft(where, { ...none, plain: [plain()] });
      const { draft_counts: counts } = await read.job(done.job);
      expect(aiMarkOf({ kind: KIND[where], model: "fake", createdAt: clock.now(), counts }).counts).toMatchObject({ searches: 1, newPagesRead: 1, citations: 1, citationsKept: 0, withoutSources: 1 });
    });
  });

  describe(`a ${where}'s draft that ends with nothing posted gives every credit back`, () => {
    test("K-03, K-04: when the draft without sources is refused, fails, can't be posted, or repeats one that is there", async () => {
      const b = await queued(where);
      const there = (await db.client.query("select wording from version_revision where version_id = $1", [b.b.version])).rows[0].wording as string;
      const cases: [RecordedAnswer, string, string][] = [
        [REFUSED, "refused", "WARNING"],
        [FAILED, "failed", "WARNING"],
        [plain({ wording: "See https://elsewhere.test/a." }), "draft_unusable", "WARNING"],
        [plain({ wording: "" }), "draft_unusable", "WARNING"],
        [plain({ wording: there }), where === "side" ? "not_new" : "draft_same", "INFO"],
        [plain({}, priceOf(KIND[where]).costCapUsd), "over_cap", "WARNING"],
        ...(where === "side" ? ([[plain({ option: "No" }), "draft_unusable", "WARNING"]] as [RecordedAnswer, string, string][]) : []),
      ];
      for (const [answer, reason, severity] of cases) {
        const done = await draft(where, { ...none, plain: [answer] });
        expect(done.result).toMatchObject({ status: "failed", reason });
        await expectRefunded(done, reason);
        expect(done.line).toMatchObject({ severity, reason, ending: reason, noSource: "no_citation", withoutSources: 1 });
        expect(Number((await read.job(done.job)).cost_usd)).toBeCloseTo(0.015 + answer.costUsd, 9);
      }
    });

    test("K-03, K-04: when the search or the write is refused or fails, or the draft can't be posted, no draft without sources is asked for", async () => {
      const cases: [Answers, string][] = [
        [{ search: REFUSED }, "refused"],
        [{ search: FAILED }, "failed"],
        [{ search: searchFound([found(1)]), write: REFUSED }, "refused"],
        [{ search: searchFound([found(1)]), write: FAILED }, "failed"],
        [{ search: searchFound([found(1)]), write: where === "side" ? wroteArgument("", [1]) : { delayMs: 0, costUsd: 0.004, outcome: { kind: "answer", output: { wording: "", citations: [] } } } }, "draft_unusable"],
      ];
      for (const [answers, reason] of cases) {
        const done = await draft(where, { ...answers, plain: [plain()] });
        await expectRefunded(done, reason);
        expect(done.asked).not.toContain(`${PLAIN_KIND[where]}:write`);
      }
    });

    for (const [when, step] of [["before", "judge"], ["during", PLAIN_KIND[where]]] as const) {
      test(`K-03, K-04: when it is stopped, AI is turned off, its ${where === "side" ? "option" : "argument"} is deleted, or the asker may no longer add, ${when} the draft without sources`, async () => {
        const gone = where === "side" ? "option" : "argument";
        const cases: [string, string, (job: string, b: CheckBoard) => Promise<unknown>][] = [
          ["stopped_by_person", "stopped", (job, b) => stopJob(services, job, b.ben)],
          ["ai_turned_off", "failed", (_job, b) => db.client.query("update board set ai_on = false where id = $1", [b.board])],
          [`${gone}_gone`, "failed", (_job, b) => writeBoard(db.client, b.board, (seq) => db.client.query(`update ${gone} set deleted_at = $2, changed_seq = $3 where id = $1`, [where === "side" ? b.yes : b.argument, clock.now(), seq]))],
          ["no_longer_allowed", "failed", (_job, b) => db.client.query("update board_member set role = 'voter' where board_id = $1 and account_id = $2", [b.board, b.ben])],
        ];
        for (const [reason, state, change] of cases) {
          const done = await draft(where, { ...none, plain: [plain()] }, {
            wrap: (inner, job, b) => ({
              async call(request) {
                const answer = await inner.call(request);
                if (request.step === step || request.kind === step) await change(job, b);
                return answer;
              },
            }),
          });
          await expectRefunded(done, reason, state);
          expect(done.asked.includes(`${PLAIN_KIND[where]}:write`)).toBe(when === "during");
        }
      });
    }

    test("K-04: when its worst case doesn't fit what the job may still spend, or its call doesn't fit the time, nothing is asked for and it ends as it did before", async () => {
      const cap = priceOf(KIND[where]).costCapUsd;
      // The search takes all but less than the draft without sources could cost.
      const tight = await draft(where, { search: searchFound([], cap - 0.02), plain: [plain()] });
      const reason = where === "side" ? "nothing_found" : "no_citation";
      expect(tight.asked).toEqual([`${KIND[where]}:search`]);
      await expectRefunded(tight, reason);
      expect((await read.job(tight.job)).draft_counts).toBeNull();
      expect(tight.line).toMatchObject({ severity: "INFO", ending: reason });
      expect(tight.line).not.toHaveProperty("withoutSources");

      const ends = clock.now().getTime() + priceOf(KIND[where]).timeCapMinutes * 60_000 - 30_000;
      const late = await draft(where, { search: searchFound([]), plain: [plain()] }, {
        wrap: (inner) => ({
          async call(request) {
            const answer = await inner.call(request);
            if (request.step === "search") clock.advance(ends - clock.now().getTime() - MODEL_STEP_MS + 1);
            return answer;
          },
        }),
      });
      expect(late.asked).toEqual([`${KIND[where]}:search`]);
      await expectRefunded(late, reason);
    });

    test("K-04: when the draft without sources is switched off because it loses money", async () => {
      const row = await db.client.query("insert into ai_price (kind, credits, cost_cap_usd, effective_at, reason, paused, created_at) values ($1, 1, 0.09, $2, 'pause', true, $2) returning id", [PLAIN_KIND[where], clock.now()]);
      const done = await draft(where, { ...none, plain: [plain()] });
      await db.client.query("delete from ai_price where id = $1", [row.rows[0].id]);
      expect(done.asked).not.toContain(`${PLAIN_KIND[where]}:write`);
      await expectRefunded(done, "no_citation");
    });
  });

  test(`K-04: a ${where}'s draft pays the price that a draft without sources had when it started, and never more than its button showed`, async () => {
    const raise = (credits: number, at: Date) => db.client.query("insert into ai_price (kind, credits, cost_cap_usd, effective_at, reason, paused, created_at) values ($1, $2, 0.18, $3, 'raise', false, $3) returning id", [PLAIN_KIND[where], credits, at]);
    clock.advance(1000);
    const rows: string[] = [];
    // A raise that takes effect while the draft runs doesn't reach it.
    const during = await draft(where, { ...none, plain: [plain()] }, {
      wrap: (inner) => ({
        async call(request) {
          if (request.step === "search") {
            clock.advance(1000);
            rows.push((await raise(2, clock.now())).rows[0].id as string);
          }
          return inner.call(request);
        },
      }),
    });
    expect((await ledger(during.job)).at(-1)).toMatchObject({ amount: -1, reason: "spend" });
    const after = await draft(where, { ...none, plain: [plain()] });
    expect((await ledger(after.job)).at(-1)).toMatchObject({ amount: -2, reason: "spend" });
    expect((await jobsOf(services, after.b.ben, () => {})).ended[0]).toMatchObject({ paid: 2 });
    await db.client.query("delete from ai_price where id = any($1)", [rows]);
  });
}

test("K-03, K-04: a row that keeps a source of its own is posted with it, as before", async () => {
  const b = await draftBoard(db.client, appDb, ids, clock, [found(1)]);
  const job = await queuedDraft(services, b);
  const inner = counted(fakeGateway({ answers: { "wording_draft:search": [searchFound([])], wording_draft: [cites("row", [])] }, wait: noSleep }));
  const lines: Record<string, unknown>[] = [];
  expect(await runJob(services, inner, job, kindsWith((line) => lines.push(line as Record<string, unknown>)))).toMatchObject({ status: "done" });
  expect(await read.refunds(job)).toBe(0);
  expect(inner.calls.map((call) => call.kind)).toEqual(["wording_draft", "wording_draft"]);
  expect(lines[0]).toMatchObject({ ending: "row_sources" });
});

describe("the guards of the real gateway", () => {
  const GEMINI = MODELS.find((model) => model.id === "google/gemini-4-hydrogen")!;
  const body = (content: unknown, annotations: unknown[] = []) => ({ model: GEMINI.id, choices: [{ finish_reason: "stop", message: { content: JSON.stringify(content), annotations } }], usage: { prompt_tokens: 6_000, completion_tokens: 800, cost: 0.01 } });

  test("K-03, K-04: the draft without sources passes the gateway's own check of its kind, model, and prompt version, and is one request with no search and no page", async () => {
    const { b, job } = await queued("side");
    await db.client.query("update ai_job set prompt_version = $2 where id = $1", [job, draftPromptVersion("argument_draft")]);
    const sent: string[] = [];
    const fetch: OpenRouterFetch = async (_url, init) => {
      sent.push(init.body);
      return { status: 200, text: async () => JSON.stringify(sent.length === 1 ? body({ reason: "Whether it helps." }) : body({ option: "Yes", wording: PLAIN, context: "" })) };
    };
    const drafts = openRouterDraftsGateway({ key: "stand-in-key", routes: draftRoutes(MODELS), fetch });
    const asked: GatewayRequest[] = [];
    const gateway = routedGateway({ check: fakeGateway({ wait: noSleep }), drafts: { ...drafts, call: (request) => (asked.push(request), drafts.call(request)) } });
    expect(await runJob(services, gateway, job, kindsWith(() => {}))).toMatchObject({ status: "done", costUsd: 0.02 });
    const request = JSON.parse(sent[1]!) as { plugins?: unknown; tools?: unknown; response_format: { json_schema: { name: string } } };
    expect([request.plugins, request.tools, request.response_format.json_schema.name]).toEqual([undefined, undefined, "argument_sketch"]);
    expect((await read.posted(b.board))[0]).toMatchObject({ wording: PLAIN });
    // The same call with another prompt version, the job's own among them, is still refused before anything is sent.
    for (const promptVersion of [draftPromptVersion("argument_draft"), "argument-sketch-0000000000000000"]) {
      expect(await drafts.call({ ...asked[1]!, promptVersion })).toMatchObject({ status: "failed", costUsd: 0 });
    }
    expect(sent).toHaveLength(2);
  });

  test("K-04: its room is the gateway's own worst case for the same request", async () => {
    const { b } = await queued("side");
    const view = sketchView((await readSnapshot(appDb, b.board, b.ben))!, { option: b.yes }, "Think about families.");
    const drafts = openRouterDraftsGateway({ key: "stand-in-key", routes: draftRoutes(MODELS), newTag: () => "abcdefabcdefabcdef", fetch: async () => ({ status: 200, text: async () => JSON.stringify(body({ option: "Yes", wording: PLAIN, context: "" })) }) });
    const call = (maxCostUsd: number) => drafts.call({ job: "j", kind: "argument_sketch", step: "write", promptVersion: draftPromptVersion("argument_sketch"), input: view, maxCostUsd });
    const room = sketchRoomUsd("argument_sketch", view);
    expect(await call(room)).toMatchObject({ status: "answered" });
    expect(await call(room - 1e-9)).toMatchObject({ status: "failed", costUsd: 0 });
  });
});
