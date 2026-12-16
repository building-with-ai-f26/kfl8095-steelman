import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createFakeClock, createSeededIds } from "@steelman/shared/testing";
import { checkFingerprint } from "../../src/runner/check-model.ts";
import { checkRunner } from "../../src/runner/check.ts";
import { createDatabase } from "../../src/db/database.ts";
import type { Db } from "../../src/db/database.ts";
import { draftFingerprint } from "../../src/runner/draft-model.ts";
import type { RecordedAnswer } from "../../src/runner/fake-answers.ts";
import { fakeGateway } from "../../src/runner/gateway.ts";
import type { GatewayRequest } from "../../src/runner/gateway.ts";
import { stopJob } from "../../src/runner/jobs.ts";
import type { JobServices } from "../../src/runner/jobs.ts";
import { openRouterGateway } from "../../src/runner/openrouter.ts";
import type { OpenRouterFetch } from "../../src/runner/openrouter.ts";
import { openRouterDraftsGateway, routedGateway } from "../../src/runner/openrouter-drafts.ts";
import { runJob } from "../../src/runner/run.ts";
import { wordingDraftRunner } from "../../src/runner/wording-draft.ts";
import { NOON } from "../support/board.ts";
import { useTestDatabase } from "../support/database.ts";
import { ARTICLE_QUOTE, MODEL_A, answer } from "../ai/slice-support.ts";
import { checkBoard, noSleep, queuedCheck, readPage, said, savedPages } from "./check-world.ts";
import { draftBoard, link, queuedDraft, wrote } from "./draft-world.ts";

// Each job's token and search counts (K-04, M4j-4; plans/build-plan.md, M4j).
// The gateways add up the counts in OpenRouter's `usage` for each call of a
// job, and the runner records them on the job once, whatever ended it: done,
// failed, or stopped by the person while a call was out. A call whose answer
// has no `usage` adds nothing, and a job none of whose calls had one keeps
// empty counts. Every answer here is recorded; nothing reaches the network.

const db = useTestDatabase({ migrated: true });
const ids = createSeededIds(3203);
const clock = createFakeClock(new Date(NOON));
let appDb: Db;
let services: JobServices;

beforeAll(() => {
  const url = new URL(db.url);
  url.searchParams.set("options", "-c role=steelman_app");
  appDb = createDatabase(url.href);
  services = { db: appDb, clock, ids };
});
afterAll(async () => {
  await appDb.destroy();
});

const countsOf = async (job: string) => (await db.client.query("select state, input_tokens, output_tokens, searches from ai_job where id = $1", [job])).rows[0];
const counted = (answer: RecordedAnswer, inputTokens: number, outputTokens: number, searches = 0): RecordedAnswer => ({ ...answer, counts: { inputTokens, outputTokens, searches } });

describe("the counts a job records", () => {
  test("M4j-4, K-04: a finished check records the tokens its calls returned, added up, and no search", async () => {
    const b = await checkBoard(db.client, appDb, ids, clock, [link(1), link(2)]);
    const job = await queuedCheck(services, b);
    const gateway = fakeGateway({ answers: { check: [counted(said("supports"), 1500, 80), counted(said("supports"), 1700, 90)] }, wait: noSleep });

    const result = await runJob(services, gateway, job, { check: checkRunner({ reader: savedPages({ [b.links[0]!]: readPage(b.links[0]!), [b.links[1]!]: readPage(b.links[1]!) }), log: () => {} }) });

    expect(result).toMatchObject({ status: "done" });
    expect(await countsOf(job)).toEqual({ state: "done", input_tokens: 3200, output_tokens: 170, searches: 0 });
  });

  test("M4j-4, K-04: a finished draft records its search's and its write's counts, with the search counted", async () => {
    const b = await draftBoard(db.client, appDb, ids, clock, [link(1)]);
    const job = await queuedDraft(services, b);
    const search: RecordedAnswer = counted({ delayMs: 0, costUsd: 0.01, outcome: { kind: "answer", output: { reason: "", citations: [] } } }, 4000, 40, 1);
    const gateway = fakeGateway({ answers: { "wording_draft:search": [search], wording_draft: [counted(wrote("Many people can only visit on Sunday."), 6000, 200)] }, wait: noSleep });

    const result = await runJob(services, gateway, job, { wording_draft: wordingDraftRunner({ reader: savedPages({ [link(1)]: readPage(link(1)) }), ids, log: () => {} }) });

    expect(result).toMatchObject({ status: "done" });
    expect(await countsOf(job)).toEqual({ state: "done", input_tokens: 10000, output_tokens: 240, searches: 1 });
  });

  test("M4j-4, K-04: a failed draft records the counts of the call it failed on", async () => {
    const b = await draftBoard(db.client, appDb, ids, clock, [link(1)]);
    const job = await queuedDraft(services, b);
    const refused: RecordedAnswer = counted({ delayMs: 0, costUsd: 0.001, outcome: { kind: "refusal" } }, 900, 12);
    const gateway = fakeGateway({ answers: { wording_draft: [refused] }, wait: noSleep });

    const result = await runJob(services, gateway, job, { wording_draft: wordingDraftRunner({ reader: savedPages({ [link(1)]: readPage(link(1)) }), ids, log: () => {} }) });

    expect(result).toMatchObject({ status: "failed", reason: "refused" });
    expect(await countsOf(job)).toEqual({ state: "failed", input_tokens: 900, output_tokens: 12, searches: 0 });
  });

  test("M4j-4, K-04: a draft the person stops while its write is out records the counts that call returned", async () => {
    const b = await draftBoard(db.client, appDb, ids, clock, [link(1)]);
    const job = await queuedDraft(services, b);
    // The fake model's wait is where the call is out: the person presses Stop then, and the answer still comes back.
    const gateway = fakeGateway({ answers: { wording_draft: [counted(wrote("Many people can only visit on Sunday."), 6000, 200)] }, wait: async () => void (await stopJob(services, job, b.ben)) });

    const result = await runJob(services, gateway, job, { wording_draft: wordingDraftRunner({ reader: savedPages({ [link(1)]: readPage(link(1)) }), ids, log: () => {} }) });

    expect(result).toMatchObject({ status: "ended_meanwhile" });
    expect(await countsOf(job)).toEqual({ state: "stopped", input_tokens: 6000, output_tokens: 200, searches: 0 });
  });

  test("M4j-4, K-04: a job whose calls returned no usage keeps empty counts", async () => {
    const b = await draftBoard(db.client, appDb, ids, clock, [link(1)]);
    const job = await queuedDraft(services, b);
    const gateway = fakeGateway({ answers: { wording_draft: [wrote("Many people can only visit on Sunday.")] }, wait: noSleep });

    await runJob(services, gateway, job, { wording_draft: wordingDraftRunner({ reader: savedPages({ [link(1)]: readPage(link(1)) }), ids, log: () => {} }) });

    expect(await countsOf(job)).toEqual({ state: "done", input_tokens: null, output_tokens: null, searches: null });
  });
});

describe("the counts the OpenRouter gateways hand on", () => {
  type Reply = { status: number; json: unknown };
  const fetchOf = (replies: Reply[]): OpenRouterFetch => async () => {
    const reply = replies.shift()!;
    return { status: reply.status, text: async () => JSON.stringify(reply.json) };
  };
  const checkRequest = (job: string): GatewayRequest => ({
    job,
    kind: "check",
    step: "judge",
    promptVersion: checkFingerprint(MODEL_A.id),
    input: { wording: "Lowering the speed limit cut injuries.", question: "Should the town lower it?", side: "Yes", sourceText: `The report says this. ${ARTICLE_QUOTE}.`, address: "https://ledger.test/a" },
    maxCostUsd: 0.05,
  });
  const draftAnswer = (usage: unknown) => ({
    status: 200,
    json: { model: MODEL_A.id, choices: [{ finish_reason: "stop", message: { content: JSON.stringify({ wording: "Many people can only visit on Sunday.", citations: [] }) } }], ...(usage === undefined ? {} : { usage }) },
  });
  const draftRequest = (job: string): GatewayRequest => ({
    job,
    kind: "wording_draft",
    step: "write",
    promptVersion: draftFingerprint("wording_draft", MODEL_A.id),
    input: { question: "Q?", option: "Yes", wordings: [{ wording: "A wording.", context: "" }], sources: [], pages: [], focus: null },
    maxCostUsd: 0.75,
  });

  test("M4j-4, K-04: the check's gateway adds up each call's prompt and completion tokens for the job, and hands them on once", async () => {
    const one = answer({ verdict: "supports", quote: ARTICLE_QUOTE, promptTokens: 1300, completionTokens: 70 });
    const gateway = openRouterGateway({ key: "stand-in", model: MODEL_A.id, price: MODEL_A.price, fetch: fetchOf([one, one]), newTag: () => "abcdefabcdefabcdef" });

    await gateway.call(checkRequest("job-a"));
    await gateway.call(checkRequest("job-a"));

    expect(gateway.takeCounts?.("job-a")).toEqual({ inputTokens: 2600, outputTokens: 140, searches: 0 });
    expect(gateway.takeCounts?.("job-a")).toBeNull();
    expect(gateway.takeCounts?.("job-b")).toBeNull();
  });

  test("M4j-4, K-04: the drafts' gateway counts a search step's searches, and an answer with no usage adds nothing", async () => {
    const routes = { wording_draft: { model: MODEL_A.id, price: MODEL_A.price } };
    const drafts = openRouterDraftsGateway({
      key: "stand-in",
      routes,
      estimate: () => false,
      fetch: fetchOf([draftAnswer({ prompt_tokens: 5000, completion_tokens: 150, cost: 0.004 }), draftAnswer(undefined)]),
      newTag: () => "abcdefabcdefabcdef",
    });
    const gateway = routedGateway({ check: fakeGateway({ wait: noSleep }), drafts });

    await gateway.call(draftRequest("job-c"));
    await gateway.call(draftRequest("job-d"));

    expect(gateway.takeCounts?.("job-c")).toEqual({ inputTokens: 5000, outputTokens: 150, searches: 0 });
    expect(gateway.takeCounts?.("job-d")).toBeNull();
  });

  test("M4j-4, K-04: OpenRouter's count of web searches is read from usage when it gives one", async () => {
    const { readCallCounts } = await import("../../src/runner/counts.ts");
    expect(readCallCounts({ usage: { prompt_tokens: 10, completion_tokens: 2, server_tool_use_details: { web_search_requests: 3 } } }, { search: true })).toEqual({ inputTokens: 10, outputTokens: 2, searches: 3 });
    expect(readCallCounts({ usage: { prompt_tokens: 10, completion_tokens: 2 } }, { search: true })).toEqual({ inputTokens: 10, outputTokens: 2, searches: 1 });
    expect(readCallCounts({ usage: { prompt_tokens: 10, completion_tokens: 2 } }, { search: false })).toEqual({ inputTokens: 10, outputTokens: 2, searches: 0 });
    expect(readCallCounts({ usage: { prompt_tokens: "10" } }, { search: false })).toBeNull();
    expect(readCallCounts({}, { search: false })).toBeNull();
  });
});
