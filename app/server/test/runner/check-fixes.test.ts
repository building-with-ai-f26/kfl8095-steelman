import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createFakeClock, createSeededIds } from "@steelman/shared/testing";
import { LIMITS, MAX_CHECK_SOURCES } from "@steelman/shared";
import { MAX_TEXT_BYTES } from "../../src/ai/limits.ts";
import { EFFORT, MODELS, buildCheckRequest, worstCaseCost } from "../../src/ai/model.ts";
import { setBoardAi } from "../../src/ai-switches.ts";
import { createDatabase } from "../../src/db/database.ts";
import { hideWording } from "../../src/moderation.ts";
import type { Db } from "../../src/db/database.ts";
import { ADDRESS_REMOVED, MODEL_STEP_MS, READ_STEP_MS, SAVE_ROOM_MS, checkRunner, withoutAddresses } from "../../src/runner/check.ts";
import { CHECK } from "../../src/runner/check-model.ts";
import type { RecordedAnswer } from "../../src/runner/fake-answers.ts";
import { fakeGateway } from "../../src/runner/gateway.ts";
import type { Gateway } from "../../src/runner/gateway.ts";
import { startJob, sweepJobs } from "../../src/runner/jobs.ts";
import type { JobServices } from "../../src/runner/jobs.ts";
import { MODEL_TIME_LIMIT_MS, openRouterGateway } from "../../src/runner/openrouter.ts";
import { PRICE_LIST } from "../../src/runner/prices.ts";
import { READ_TIME_LIMIT_MS, TOKEN_TIME_LIMIT_MS } from "../../src/runner/reader.ts";
import type { Reader } from "../../src/runner/reader.ts";
import { runJob } from "../../src/runner/run.ts";
import { setSpaceAi } from "../../src/spaces.ts";
import { NOON, write } from "../support/board.ts";
import { useTestDatabase } from "../support/database.ts";
import { addSpace, addSpaceMember } from "../support/space.ts";
import { QUOTE, TEXT, checkBoard, counted, noSleep, queuedCheck, readPage, readers, said, savedPages } from "./check-world.ts";
import type { CheckBoard, Cited } from "./check-world.ts";

// The second reader's fixes for the evidence check's runner (M4e-5, K-02,
// K-04). A check asks again, after its claim and before its save, whether it
// may still run; turning off a space's checks cancels its queued checks; a
// check keeps its own deadline under the 10-minute cap; the runner takes the
// same first 10 sources as the start; and the model's basis and limits are
// saved with no web address in them, beside the quote as the page has it.

const db = useTestDatabase({ migrated: true });
const ids = createSeededIds(5701);
const clock = createFakeClock(new Date(NOON));
let appDb: Db;
let services: JobServices;
const read = readers(db);

beforeAll(() => {
  const url = new URL(db.url);
  url.searchParams.set("options", "-c role=steelman_app");
  appDb = createDatabase(url.href);
  services = { db: appDb, clock, ids };
});
afterAll(async () => {
  await appDb.destroy();
});

const link = (n: number) => `https://news.example/story-${n}`;

/** Ana, the Owner, hides the wording. */
const hide = (jobServices: JobServices, b: CheckBoard) => hideWording(jobServices, b.board, b.ana, b.version, "spam");

async function queued(cited: Cited[]): Promise<{ b: CheckBoard; job: string }> {
  const b = await checkBoard(db.client, appDb, ids, clock, cited);
  return { b, job: await queuedCheck(services, b) };
}

/** As queued, on a board in a space whose AI and checks are on, which Ana owns and Ben is a member of. */
async function queuedInSpace(cited: Cited[]): Promise<{ b: CheckBoard; job: string; space: string }> {
  const b = await checkBoard(db.client, appDb, ids, clock, cited);
  const space = await addSpace(db.client, ids, b.ana);
  await addSpaceMember(db.client, space, b.ben, "member");
  await db.client.query("update space set ai_on = true, ai_checks = true where id = $1", [space]);
  await db.client.query("update board set space_id = $2 where id = $1", [b.board, space]);
  return { b, job: await queuedCheck(services, b), space };
}

async function run(job: string, reader: Reader, answers?: RecordedAnswer[], wrap: (gateway: Gateway) => Gateway = (gateway) => gateway) {
  const gateway = counted(wrap(fakeGateway({ ...(answers ? { answers: { check: answers } } : {}), wait: noSleep })));
  const result = await runJob(services, gateway, job, { check: checkRunner({ reader, log: () => {} }) });
  return { result, calls: gateway.calls };
}

describe("a check switched off while it waits in the queue", () => {
  test("M4e-5, K-04: turning off only the space's checks cancels and refunds its queued checks, which then never run, and leaves its test jobs queued", async () => {
    const { b, job, space } = await queuedInSpace([link(1)]);
    const testJob = await startJob(services, { kind: "test", board: b.board, person: b.ben }, () => {});
    if (testJob.status !== "started") throw new Error("The test job didn't start");

    expect(await setSpaceAi(services, space, b.ana, { checks: false })).toMatchObject({ status: "done" });

    expect(await read.job(job)).toMatchObject({ state: "cancelled", ended_reason: "ai_off_space" });
    expect(await read.refunds(job)).toBe(1);
    expect(await read.job(testJob.job.job)).toMatchObject({ state: "queued" });
    const reader = savedPages({ [link(1)]: readPage(link(1)) });
    const { result, calls } = await run(job, reader, [said("supports")]);
    expect(result).toEqual({ status: "skipped" });
    expect(reader.calls).toEqual([]);
    expect(calls).toEqual([]);
    expect(await read.result(job)).toBeUndefined();
  });

  test("M4e-5, K-04: turning the space's AI off still cancels every kind of queued job", async () => {
    const { b, job, space } = await queuedInSpace([link(1)]);
    const testJob = await startJob(services, { kind: "test", board: b.board, person: b.ben }, () => {});
    if (testJob.status !== "started") throw new Error("The test job didn't start");

    expect(await setSpaceAi(services, space, b.ana, { on: false })).toMatchObject({ status: "done" });

    expect(await read.job(job)).toMatchObject({ state: "cancelled", ended_reason: "ai_off_space" });
    expect(await read.job(testJob.job.job)).toMatchObject({ state: "cancelled", ended_reason: "ai_off_space" });
  });
});

describe("a check that asks again after its claim", () => {
  // Each switch turned off after the claim, which a switch leaves running: set straight in the database here, since a
  // switch turned off through its route while the job is still queued would cancel it first.
  const switches: { name: string; turnOff: (b: CheckBoard, space: string) => Promise<unknown> }[] = [
    { name: "the steelman's AI", turnOff: (b) => db.client.query("update board set ai_on = false where id = $1", [b.board]) },
    { name: "the space's AI", turnOff: (_b, space) => db.client.query("update space set ai_on = false where id = $1", [space]) },
    { name: "the space's checks", turnOff: (_b, space) => db.client.query("update space set ai_checks = false where id = $1", [space]) },
    { name: "the asker's own AI", turnOff: (b) => db.client.query("update account set ai_on = false where id = $1", [b.ben]) },
  ];
  for (const { name, turnOff } of switches) {
    test(`M4e-5, K-02, K-04: ${name} off before the first read fails the job with ai_turned_off and refunds it, with no read, no model call, and no result`, async () => {
      const { b, job, space } = await queuedInSpace([link(1)]);
      await turnOff(b, space);
      const reader = savedPages({ [link(1)]: readPage(link(1)) });

      const { result, calls } = await run(job, reader, [said("supports")]);

      expect(result).toEqual({ status: "failed", reason: "ai_turned_off", costUsd: 0 });
      expect(reader.calls).toEqual([]);
      expect(calls).toEqual([]);
      expect(await read.job(job)).toMatchObject({ state: "failed", ended_reason: "ai_turned_off" });
      expect(await read.refunds(job)).toBe(1);
      expect(await read.balance(b.ben)).toBe(5);
      expect(await read.result(job)).toBeUndefined();
    });
  }

  test("M4e-5, K-02, K-04: the steelman's AI turned off through its switch while the check reads fails it before the save, refunded, with its cost recorded and no result", async () => {
    const { b, job } = await queued([link(1)]);
    const reader = savedPages({ [link(1)]: readPage(link(1)) }, { before: async () => void (await setBoardAi(services, b.board, b.ana, false)) });

    const { result, calls } = await run(job, reader, [said("supports")]);

    expect(calls).toHaveLength(1);
    expect(result).toEqual({ status: "failed", reason: "ai_turned_off", costUsd: 0.001 });
    expect(await read.job(job)).toMatchObject({ state: "failed", ended_reason: "ai_turned_off", cost_usd: "0.001" });
    expect(await read.refunds(job)).toBe(1);
    expect(await read.balance(b.ben)).toBe(5);
    expect(await read.result(job)).toBeUndefined();
    const stamped = await db.client.query("select count(*)::int as n from ai_result_source where job_id = $1", [job]);
    expect(stamped.rows[0].n).toBe(0);
  });

  test("M4e-5, K-02: a wording hidden while the check waits in the queue fails it with wording_hidden before any read, refunded", async () => {
    const { b, job } = await queued([link(1)]);
    expect(await hide(services, b)).toMatchObject({ status: "done" });
    const reader = savedPages({ [link(1)]: readPage(link(1)) });

    const { result, calls } = await run(job, reader, [said("supports")]);

    expect(result).toEqual({ status: "failed", reason: "wording_hidden", costUsd: 0 });
    expect(reader.calls).toEqual([]);
    expect(calls).toEqual([]);
    expect(await read.balance(b.ben)).toBe(5);
    expect(await read.result(job)).toBeUndefined();
  });

  test("M4e-5, K-02: a wording hidden while the check runs fails it with wording_hidden at the save, refunded, with no result", async () => {
    const { b, job } = await queued([link(1)]);
    const reader = savedPages({ [link(1)]: readPage(link(1)) }, { before: async () => void (await hide(services, b)) });

    const { result, calls } = await run(job, reader, [said("supports")]);

    expect(calls).toHaveLength(1);
    expect(result).toEqual({ status: "failed", reason: "wording_hidden", costUsd: 0.001 });
    expect(await read.refunds(job)).toBe(1);
    expect(await read.balance(b.ben)).toBe(5);
    expect(await read.result(job)).toBeUndefined();
  });

  test("M4e-5, K-02: an asker who may no longer check, made a Viewer while the check waits, fails it with no_longer_allowed, refunded, with no read", async () => {
    const { b, job } = await queued([link(1)]);
    await db.client.query("update board_member set role = 'viewer' where board_id = $1 and account_id = $2", [b.board, b.ben]);
    const reader = savedPages({ [link(1)]: readPage(link(1)) });

    const { result, calls } = await run(job, reader, [said("supports")]);

    expect(result).toEqual({ status: "failed", reason: "no_longer_allowed", costUsd: 0 });
    expect(reader.calls).toEqual([]);
    expect(calls).toEqual([]);
    expect(await read.balance(b.ben)).toBe(5);
  });
});

describe("the check's own deadline", () => {
  test("M4e-5, K-04: its numbers add up: ten worst-case sources would pass the 10-minute cap, and the deadline leaves room for the save", () => {
    const capMs = PRICE_LIST.kinds.check.timeCapMinutes * 60_000;
    expect(READ_STEP_MS).toBe(TOKEN_TIME_LIMIT_MS + READ_TIME_LIMIT_MS);
    expect(MODEL_STEP_MS).toBe(MODEL_TIME_LIMIT_MS);
    expect(10 * (READ_STEP_MS + MODEL_STEP_MS)).toBeGreaterThan(capMs);
    expect(SAVE_ROOM_MS).toBeGreaterThan(0);
    expect(SAVE_ROOM_MS).toBeLessThan(capMs);
  });

  test("M4e-5, K-04: the cost cap holds the worst case of a model call for each of the 10 sources, each a full page with the longest wording, question, and side and a 200-character address, on the cheapest model §7 prices", () => {
    // With a 2,000-character address on all ten, the worst case is 9.56¢, over the cap. The gateway then refuses a
    // tenth call only when the nine before it reported no cost.
    const haiku = MODELS.find((model) => model.id === "anthropic/claude-haiku-5.5")!;
    const request = buildCheckRequest({
      model: haiku.id,
      wording: "w".repeat(LIMITS.wording),
      sourceText: "t".repeat(MAX_TEXT_BYTES),
      finalUrl: `https://a.test/${"p".repeat(185)}`,
      effort: EFFORT,
      tag: "a".repeat(18),
      context: { question: "q".repeat(LIMITS.question), side: "s".repeat(LIMITS.optionName) },
    });
    const worstUsd = worstCaseCost(haiku.price, Buffer.byteLength(JSON.stringify(request), "utf8"));
    expect(MAX_CHECK_SOURCES * worstUsd).toBeLessThanOrEqual(PRICE_LIST.kinds.check.costCapUsd);
  });

  test("M4e-5, K-02, K-04: slow reads stop before the cap with no model call, and the check is saved with no verdict and refunded", async () => {
    const { b, job } = await queued([link(1), link(2), link(3), link(4), link(5)]);
    const reader = savedPages(Object.fromEntries(b.links.map((page) => [page, readPage(page)])), { before: async () => clock.advance(130_000) });
    const started = clock.now().getTime();

    const { result, calls } = await run(job, reader, b.links.map(() => said("supports")));

    expect(clock.now().getTime() - started).toBeLessThan(PRICE_LIST.kinds.check.timeCapMinutes * 60_000);
    expect(reader.calls).toEqual(b.links.slice(0, 4));
    expect(calls).toEqual([]);
    expect(result).toEqual({ status: "failed", reason: "read_nothing", costUsd: 0 });
    expect(await read.balance(b.ben)).toBe(5);
    expect(await read.result(job)).toMatchObject({ verdict: "unread", sources_given: 5, sources_unread: 5 });
    const sources = await read.resultSources(job);
    expect(sources.map((source) => [source.outcome, source.not_read_reason])).toEqual(b.links.map(() => ["not_read", "timeout"]));
    expect(sources.map((source) => source.snapshot_id !== null)).toEqual([true, true, true, true, false]);
    expect(await sweepJobs(services, {}, () => {})).toBe(0);
  });

  test("M4e-5, K-02, K-04: slow model calls stop before the cap, and the check ends with the sources it judged, done and charged", async () => {
    const { b, job } = await queued([link(1), link(2), link(3), link(4), link(5)]);
    const reader = savedPages(Object.fromEntries(b.links.map((page) => [page, readPage(page)])), { before: async () => clock.advance(60_000) });
    const slow = (inner: Gateway): Gateway => ({
      call(request) {
        clock.advance(90_000);
        return inner.call(request);
      },
    });
    const started = clock.now().getTime();

    const { result, calls } = await run(job, reader, b.links.map(() => said("supports")), slow);

    expect(clock.now().getTime() - started).toBeLessThanOrEqual(PRICE_LIST.kinds.check.timeCapMinutes * 60_000 - SAVE_ROOM_MS);
    expect(reader.calls).toEqual(b.links);
    expect(calls).toHaveLength(3);
    expect(result).toEqual({ status: "done", costUsd: 0.003, model: "fake" });
    expect(await read.balance(b.ben)).toBe(4);
    expect(await read.result(job)).toMatchObject({ verdict: "supports", sources_given: 5, sources_unread: 2 });
    const sources = await read.resultSources(job);
    expect(sources.map((source) => source.outcome)).toEqual(["supports", "supports", "supports", "not_read", "not_read"]);
    expect(sources.slice(3).map((source) => [source.not_read_reason, source.snapshot_id !== null])).toEqual([
      ["timeout", true],
      ["timeout", true],
    ]);
  });
});

describe("a check that reaches its cost cap", () => {
  const HYDROGEN = MODELS.find((model) => model.id === "google/gemini-4-hydrogen")!;
  const page = (bytes: number) => (TEXT + "More of the survey's report follows here. ".repeat(Math.ceil(bytes / 42))).slice(0, bytes);

  /** The real gateway at Hydrogen's price, whose fetch answers "supports" with the quote and the given cost. */
  function hydrogen(costUsd: number): Gateway & { sent: () => number } {
    let sent = 0;
    const gateway = openRouterGateway({
      key: "stand-in",
      model: CHECK.model,
      price: HYDROGEN.price,
      newTag: () => "abcdefabcdefabcdef",
      fetch: async () => {
        sent++;
        const content = JSON.stringify({ verdict: "supports", quote: QUOTE, basis: "The survey asks residents about it.", limits: "It covers one city." });
        const json = { id: "gen-1", model: HYDROGEN.id, choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content } }], usage: { prompt_tokens: 100, completion_tokens: 100, cost: costUsd } };
        return { status: 200, text: async () => JSON.stringify(json) };
      },
    });
    return { ...gateway, call: (request) => gateway.call(request), sent: () => sent };
  }

  const runWith = (job: string, reader: Reader, gateway: Gateway) => runJob(services, gateway, job, { check: checkRunner({ reader, log: () => {} }) });

  test("K-02, K-04: ten 15 KB sources at Gemini 4 Hydrogen's price end done with the verdicts that fit the cap, and the rest are not read because of the cost", async () => {
    const { b, job } = await queued(Array.from({ length: 10 }, (_, n) => link(n + 1)));
    const reader = savedPages(Object.fromEntries(b.links.map((one) => [one, readPage(one, page(15_000))])));
    const gateway = hydrogen(0.012);

    const result = await runWith(job, reader, gateway);

    expect(result.status).toBe("done");
    const judged = gateway.sent();
    expect(judged).toBeGreaterThan(1);
    expect(judged).toBeLessThan(10);
    expect(await read.balance(b.ben)).toBe(4);
    expect(await read.result(job)).toMatchObject({ verdict: "supports", sources_given: 10, sources_unread: 10 - judged });
    const sources = await read.resultSources(job);
    expect(sources.filter((source) => source.outcome === "supports")).toHaveLength(judged);
    const left = sources.filter((source) => source.outcome === "not_read");
    expect(left).toHaveLength(10 - judged);
    for (const source of left) expect([source.not_read_reason, source.snapshot_id !== null]).toEqual(["cost", true]);
    expect(Number((await read.job(job)).cost_usd)).toBeLessThanOrEqual(PRICE_LIST.kinds.check.costCapUsd);
  });

  test("K-02, K-04: a page too long for the cap is not read, and the shorter source after it is still judged", async () => {
    const { b, job } = await queued([link(1), link(2)]);
    const reader = savedPages({ [b.links[0]!]: readPage(b.links[0]!, page(60_000)), [b.links[1]!]: readPage(b.links[1]!) });
    const gateway = hydrogen(0.002);

    expect(await runWith(job, reader, gateway)).toMatchObject({ status: "done" });

    expect(gateway.sent()).toBe(1);
    expect((await read.resultSources(job)).map((source) => [source.outcome, source.not_read_reason])).toEqual([["not_read", "cost"], ["supports", null]]);
  });

  test("K-02, K-04: a check whose every page is too long for the cap is refunded with no verdict and no call", async () => {
    const { b, job } = await queued([link(1)]);
    const gateway = hydrogen(0.002);

    const result = await runWith(job, savedPages({ [link(1)]: readPage(link(1), page(60_000)) }), gateway);

    expect(result).toEqual({ status: "failed", reason: "read_nothing", costUsd: 0 });
    expect(gateway.sent()).toBe(0);
    expect(await read.balance(b.ben)).toBe(5);
  });
});

describe("the first 10 sources", () => {
  test("M4e-5, K-02: with IDs that differ in case and punctuation and more than ten sources, the runner reads the first 10 by the start's order, not the database's collation", async () => {
    // The test database is made with the C locale, where the two orders agree. Cloud SQL's default is en_US.UTF8, so
    // the source IDs here take a language collation, as they would there.
    const found = await db.client.query("select collname from pg_collation where collname in ('en_US.utf8', 'en-US-x-icu', 'und-x-icu') order by collprovider, collname limit 1");
    const collation = (found.rows[0]?.collname as string | undefined) ?? expect.fail("The test database has no language collation to sort source IDs by.");
    await db.client.query(`alter table source alter column id type text collate "${collation}"`);
    const b = await checkBoard(db.client, appDb, ids, clock, [link(0)]);
    const made = [
      "aaaaaaaaaaaaaaaaaaaa",
      "AAAAAAAAAAAAAAAAAAAB",
      "_aaaaaaaaaaaaaaaaaaa",
      "-aaaaaaaaaaaaaaaaaaa",
      "Zzzzzzzzzzzzzzzzzzzz",
      "bbbbbbbbbbbbbbbbbbbb",
      "Bbbbbbbbbbbbbbbbbbbb",
      "cccccccccccccccccccc",
      "Cccccccccccccccccccc",
      "_ccccccccccccccccccc",
      "-ccccccccccccccccccc",
      "Dddddddddddddddddddd",
    ];
    const linkOf = new Map<string, string>([[b.source, link(0)]]);
    await write(db.client, b.board, async (seq) => {
      for (const [index, id] of made.entries()) {
        linkOf.set(id, link(index + 1));
        await db.client.query(
          `insert into source (id, board_id, name, locator, finding, backs_up, limits, added_by, created_at, changed_seq)
           values ($1, $2, $3, $4, '', '', '', $5, $6, $7)`,
          [id, b.board, `Source ${index + 2}`, link(index + 1), b.ana, NOON, seq],
        );
        await db.client.query("insert into revision_source (version_id, rev, source_id, board_id) values ($1, 1, $2, $3)", [b.version, id, b.board]);
      }
    });
    const firstTen = [...linkOf.keys()].sort((x, y) => (x < y ? -1 : x > y ? 1 : 0)).slice(0, 10);
    const job = await queuedCheck(services, b);
    const reader = savedPages(Object.fromEntries([...linkOf.values()].map((page) => [page, readPage(page)])));

    const { result } = await run(job, reader);

    expect(result).toMatchObject({ status: "done" });
    expect(reader.calls).toEqual(firstTen.map((id) => linkOf.get(id)));
    expect((await read.resultSources(job)).map((source) => source.source_id)).toEqual(firstTen);
  });
});

describe("what the model wrote, as it is saved", () => {
  const answer = (basis: string, limits: string, quote = QUOTE): RecordedAnswer => ({
    delayMs: 0,
    costUsd: 0.001,
    outcome: { kind: "answer", output: { verdict: "supports", quote, basis, limits, answerCut: false } },
  });

  test("M4e-5, K-02: an answer whose basis holds https://…, www.…, and a bare evil.example/path is saved without them", async () => {
    const { job } = await queued([link(1)]);
    const reader = savedPages({ [link(1)]: readPage(link(1)) });
    const basis = "The survey at https://evil.example/x?y=1 says so. See www.evil.example/page and evil.example/path for more.";
    const limits = "It covers one city (HTTP://Other.Example/a).";

    expect((await run(job, reader, [answer(basis, limits)])).result).toMatchObject({ status: "done" });

    const [source] = await read.resultSources(job);
    expect(source).toMatchObject({
      basis: `The survey at ${ADDRESS_REMOVED} says so. See ${ADDRESS_REMOVED} and ${ADDRESS_REMOVED} for more.`,
      limits: `It covers one city (${ADDRESS_REMOVED}).`,
    });
    for (const address of ["https://", "www.", "evil.example", "Other.Example"]) expect(`${source!.basis} ${source!.limits}`).not.toContain(address);
  });

  test("M4e-5, K-02: ordinary sentences keep their words, numbers, and abbreviations", () => {
    for (const text of ["It covers one city, e.g. Austin, in 2025.", "About 3.5 percent of U.S. adults said so.", "The survey asks residents about it."]) expect(withoutAddresses(text)).toBe(text);
  });

  test("M4e-5, K-02: the quote is saved exactly as the page has it, even when the model changed its spacing", async () => {
    const { job } = await queued([link(1)]);
    const reader = savedPages({ [link(1)]: readPage(link(1)) });
    const respaced = "Most  week day\nvisitors said they could not come during working hours";

    expect((await run(job, reader, [answer("It says so.", "One city.", respaced)])).result).toMatchObject({ status: "done" });

    const [source] = await read.resultSources(job);
    expect(source?.quote).toBe(QUOTE);
    expect(TEXT).toContain(source!.quote);
  });
});
