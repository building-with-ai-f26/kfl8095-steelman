import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createFakeClock, createSeededIds } from "@steelman/shared/testing";
import { MODELS } from "../../src/ai/model.ts";
import { createDatabase } from "../../src/db/database.ts";
import type { Db } from "../../src/db/database.ts";
import { argumentDraftRunner } from "../../src/runner/argument-draft.ts";
import { SIDE_MOST_PAGES } from "../../src/runner/candidates.ts";
import { checkRoomUsd } from "../../src/runner/check-model.ts";
import {
  DRAFTS,
  MAX_CITATIONS,
  REWRITE_SPEC,
  ROW_SEARCH_SPEC,
  SEARCH_SPEC,
  buildArgumentRewriteRequest,
  buildArgumentWriteRequest,
  buildSearchRequest,
  draftFingerprint,
  draftWorstCaseCost,
  readSearchAnswer,
  searchWorstCaseCost,
} from "../../src/runner/draft-model.ts";
import { fakeGateway } from "../../src/runner/gateway.ts";
import type { JobServices } from "../../src/runner/jobs.ts";
import { openRouterDraftsGateway, routedGateway } from "../../src/runner/openrouter-drafts.ts";
import type { OpenRouterFetch } from "../../src/runner/openrouter.ts";
import { priceOf } from "../../src/runner/prices.ts";
import { runJob } from "../../src/runner/run.ts";
import { MAX_DRAFT_SOURCE_CHARS } from "../../src/runner/wording-draft.ts";
import { NOON } from "../support/board.ts";
import { useApi } from "../support/api.ts";
import { useTestDatabase } from "../support/database.ts";
import { argumentBoard, argumentReaders, found, judged, queuedArgument } from "./argument-world.ts";
import { noSleep, readPage, savedPages } from "./check-world.ts";

// The search step's output cap (K-03, K-04). In the live run of December 17 a
// side's search reached its cap of 1,000 tokens, reasoning included, and a
// paid search was thrown away. The cap is 2,000 now, for a row's search and a
// side's, and a search that still reaches it keeps the pages it named, because
// the pages are what the next step needs. Nothing here uses the network.

const db = useTestDatabase({ migrated: true });
useApi(db, { seed: 7401 });
const ids = createSeededIds(7402);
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

const GEMINI = MODELS.find((model) => model.id === DRAFTS.argument_draft.model)!;
const TAG = "abcdefabcdefabcdef";
const VIEW = { question: "Should the library open on Sunday?", side: "Open", lines: ["Many people work all week."], note: null };
const WORDING = "Sunday opening lets working parents bring their children to borrow books together.";

const annotations = (urls: string[]) => urls.map((url) => ({ type: "url_citation", url_citation: { url, title: "A page", content: "" } }));
const answer = (message: Record<string, unknown>, finish: string, completion = 2_000) => ({ model: GEMINI.id, choices: [{ finish_reason: finish, message }], usage: { prompt_tokens: 3_000, completion_tokens: completion, cost: 0.019 } });
/** A search cut at its cap: half a sentence, or no text at all when the reasoning took every token. */
const cut = (urls: string[], content: string | null = '{"reason": "Drivers who pay an ent') => answer({ content, annotations: annotations(urls) }, "length");

describe("the search step's cap", () => {
  test("K-03: is 2,000 tokens for a row's search and a side's, and each request carries it", () => {
    expect(SEARCH_SPEC.maxTokens).toBe(2_000);
    expect(ROW_SEARCH_SPEC.maxTokens).toBe(2_000);
    for (const kind of ["wording_draft", "argument_draft"] as const) expect(buildSearchRequest(VIEW, { kind, model: GEMINI.id, tag: TAG }).max_tokens, kind).toBe(2_000);
  });

  test("K-04: a whole side's draft at its worst still fits the 54¢ cap: the search, six full pages of plain letters, three checks, and the rewrite with its check", () => {
    const size = (request: unknown) => Buffer.byteLength(JSON.stringify(request), "utf8");
    const page = { text: "a".repeat(MAX_DRAFT_SOURCE_CHARS) };
    // A side of 20 arguments, each with a wording of 150 characters and a context of 300.
    const args = Array.from({ length: 20 }, () => ({ wording: "w".repeat(150), context: "c".repeat(300) }));
    const { question, side } = VIEW;
    const searchUsd = searchWorstCaseCost(GEMINI.price, size(buildSearchRequest({ ...VIEW, lines: args.map((one) => one.wording) }, { model: GEMINI.id, tag: TAG })));
    const writeUsd = draftWorstCaseCost(GEMINI.price, size(buildArgumentWriteRequest({ question, side, otherSides: ["Stay closed"], arguments: args, reason: "r".repeat(200), focus: "n".repeat(200), pages: Array(SIDE_MOST_PAGES).fill(page) }, { model: GEMINI.id, tag: TAG })), DRAFTS.argument_draft.maxTokens);
    const checkUsd = checkRoomUsd({ question, side, sourceText: page.text, address: "https://a.test/page" });
    const rewriteUsd = draftWorstCaseCost(GEMINI.price, size(buildArgumentRewriteRequest({ question, side, arguments: args, draft: { wording: "w".repeat(500), context: "c".repeat(700) }, page, check: { basis: "b".repeat(300), limits: "l".repeat(300) } }, { model: GEMINI.id, tag: TAG })), REWRITE_SPEC.maxTokens);
    // The larger cap adds 0.825¢ to the search's worst case.
    expect(searchUsd - searchWorstCaseCost({ ...GEMINI.price, output: 0 }, size(buildSearchRequest({ ...VIEW, lines: args.map((one) => one.wording) }, { model: GEMINI.id, tag: TAG })))).toBeCloseTo(0.0165, 9);
    expect(searchUsd + writeUsd + MAX_CITATIONS * checkUsd + rewriteUsd + checkUsd).toBeLessThan(priceOf("argument_draft").costCapUsd);
  });
});

describe("a search that still reaches its cap", () => {
  test("K-03: gives the pages it named and no sentence, whether its text was cut or it wrote none", () => {
    for (const content of ['{"reason": "Drivers who pay an ent', "", null]) {
      expect(readSearchAnswer(200, cut([found(1), found(2)], content)), String(content)).toEqual({ kind: "answer", reason: "", citations: [found(1), found(2)], reportedUsd: 0.019, responseModel: GEMINI.id });
    }
  });

  test("K-03: still fails when it named no page, and a refusal or an error that names pages is never used", () => {
    for (const body of [cut([]), answer({ content: "{", annotations: [{ type: "url_citation" }, { type: "file", url_citation: { url: found(1) } }] }, "length"), answer({ content: "{" }, "length")]) {
      expect(readSearchAnswer(200, body)).toMatchObject({ kind: "failed", failure: "length" });
    }
    expect(readSearchAnswer(200, answer({ content: "{", refusal: "No.", annotations: annotations([found(1)]) }, "length"))).toMatchObject({ kind: "failed", failure: "refused" });
    expect(readSearchAnswer(200, answer({ content: "{", annotations: annotations([found(1)]) }, "stop"))).toMatchObject({ kind: "failed", failure: "unreadable" });
    expect(readSearchAnswer(502, cut([found(1)]))).toMatchObject({ kind: "failed", failure: "error" });
  });

  /** A side's draft through the real gateway with these answers, and one recorded check that supports it. */
  async function draft(bodies: unknown[]) {
    const b = await argumentBoard(db.client, appDb, ids, clock);
    const job = await queuedArgument(services, b);
    await db.client.query("update ai_job set prompt_version = $2 where id = $1", [job, draftFingerprint("argument_draft")]);
    const sent: string[] = [];
    const fetch: OpenRouterFetch = async (_url, init) => (sent.push(init.body), { status: 200, text: async () => JSON.stringify(bodies[sent.length - 1]) });
    const drafts = openRouterDraftsGateway({ key: "stand-in-key", routes: { argument_draft: { model: GEMINI.id, price: GEMINI.price } }, fetch, newTag: () => TAG });
    const reader = savedPages({ [found(1)]: readPage(found(1)) });
    const gateway = routedGateway({ check: fakeGateway({ answers: { check: [judged("supports")] }, wait: noSleep }), drafts });
    const result = await runJob(services, gateway, job, { argument_draft: argumentDraftRunner({ reader, ids, log: () => {} }) });
    return { b, job, sent, reader, result };
  }

  test("K-03, K-04: a side's draft goes on with those pages and posts, and nothing of the cut sentence is passed on", async () => {
    const write = answer({ content: JSON.stringify({ wording: WORDING, context: "Families visit.", citations: [{ page: 1, title: "A page" }] }) }, "stop", 500);
    const { b, job, sent, reader, result } = await draft([cut([found(1), "http://127.0.0.1/private"]), write]);
    expect(result).toMatchObject({ status: "done" });
    expect(sent).toHaveLength(2);
    expect(sent[1]).not.toContain("Drivers who pay an ent");
    // The pages go through the same rules as any search's.
    expect(reader.calls).toContain(found(1));
    expect((await read.posted(b.board))[0]).toMatchObject({ wording: WORDING });
    expect(await read.refunds(job)).toBe(0);
  });

  test("K-04: a side's draft whose cut search named no page still fails, with one refund and the search's cost recorded", async () => {
    const { b, job, sent, result } = await draft([cut([])]);
    expect(result).toMatchObject({ status: "failed", reason: "failed", costUsd: 0.019 });
    expect(sent).toHaveLength(1);
    expect(await read.refunds(job)).toBe(1);
    expect(await read.posted(b.board)).toEqual([]);
  });

  test("K-03: a row's search keeps its pages the same way", async () => {
    const fetch: OpenRouterFetch = async () => ({ status: 200, text: async () => JSON.stringify(cut([found(1)])) });
    const gateway = openRouterDraftsGateway({ key: "stand-in-key", routes: { wording_draft: { model: GEMINI.id, price: GEMINI.price } }, fetch, newTag: () => TAG });
    expect(await gateway.call({ job: "j", kind: "wording_draft", step: "search", promptVersion: draftFingerprint("wording_draft"), input: { view: VIEW }, maxCostUsd: 0.54 })).toEqual({ status: "answered", output: { reason: "", citations: [found(1)] }, model: GEMINI.id, costUsd: 0.019 });
  });
});
