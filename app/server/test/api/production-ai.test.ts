import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createFakeClock, createSeededIds } from "@steelman/shared/testing";
import { buildApp } from "../../src/app.ts";
import { createDatabase } from "../../src/db/database.ts";
import { NOON } from "../support/board.ts";
import { draftBoard, useDraftApi } from "../support/draft-start.ts";
import { useTestDatabase } from "../support/database.ts";

// AI in production (K-02, K-03, K-04; the builder on December 21: "Okay let's deploy the AI material to prod."). Drafts
// start in production wherever checks can, which is where the service has a queue. The builder chose the drafts' model
// on December 16 and accepted its evaluation on December 18 (plans/decisions/007-model-route.md). The test job runs a
// fake model that a person would pay for, so production still refuses it, and /api/config says nothing about it. With no
// queue, as before the builder's apply, nothing about AI can start and nothing says so.

const db = useTestDatabase({ migrated: true });
const production = useDraftApi(db, 7311, "production");
const ids = createSeededIds(7313);
let withoutQueue: FastifyInstance;

beforeAll(async () => {
  withoutQueue = buildApp({ clock: createFakeClock(new Date(NOON)), ids: createSeededIds(7317), database: createDatabase(db.url), mode: "test" });
  await withoutQueue.ready();
});
afterAll(async () => {
  await withoutQueue.close();
});

const NOT_THERE = { status: 404, body: { reason: "not_found" } };

describe("AI in production, with a queue", () => {
  test("K-02, K-03, K-04: production tells the page that checks and drafts can start, and nothing about the test job", async () => {
    expect((await production.call("GET", "/api/config")).body).toEqual({ analytics: null, ai: { checks: true, drafts: true } });
  });

  test("K-03, K-04: each of the four drafts starts in production, is queued once, and spends the price that the job list shows", async () => {
    const b = await draftBoard(db.client, production, ids, 20);
    const list = (await production.call("GET", "/api/account/jobs", b.ben)).body;
    expect(Object.keys(list.draftPrices).sort()).toEqual(["argument_draft", "wording_draft"]);
    expect(Object.keys(list.sketchPrices).sort()).toEqual(["argument_sketch", "wording_sketch"]);

    let left = 20;
    const before = production.queued.length;
    for (const [kind, research, price] of [
      ["wording_sketch", false, list.sketchPrices.wording_sketch],
      ["argument_sketch", false, list.sketchPrices.argument_sketch],
      ["wording_draft", true, list.draftPrices.wording_draft],
      ["argument_draft", true, list.draftPrices.argument_draft],
    ] as const) {
      const body = { focus: "", research };
      const answer = kind.startsWith("wording") ? await production.draft(b.board, b.argument, body, b.ben) : await production.sideDraft(b.board, b.yes, body, b.ben);
      expect(answer, kind).toMatchObject({ status: 200, body: { job: { kind, price }, balance: left - price } });
      left -= price;
      // One draft of a row or a side runs at a time, so each is stopped, which gives its credits back.
      await production.call("POST", `/api/account/jobs/${answer.body.job.job}/stop`, b.ben);
      left += price;
    }
    expect(production.queued.length - before).toBe(4);
  });

  test("K-02, K-04: production refuses the test job as a route that isn't there, spends nothing, and the job list says it can't start", async () => {
    const b = await draftBoard(db.client, production, ids, 5);
    const before = production.queued.length;

    expect(await production.call("POST", `/api/boards/${b.board}/test-jobs`, b.ben)).toEqual(NOT_THERE);
    expect((await production.call("GET", "/api/account/jobs", b.ben)).body).toMatchObject({ canTest: false, running: [], ended: [], balance: 5 });
    expect(production.queued.length).toBe(before);
  });
});

describe("AI with no queue", () => {
  test("K-02, K-03, K-04: nothing about AI can start, the page is told nothing about it, and no draft has a price", async () => {
    const b = await draftBoard(db.client, production, ids, 5);
    const ask = async (method: "GET" | "POST", url: string) => {
      const response = await withoutQueue.inject({ method, url, headers: { "x-steelman-test-user": b.ben }, ...(method === "POST" ? { payload: { focus: "" } } : {}) });
      return { status: response.statusCode, body: response.json() };
    };

    expect((await ask("GET", "/api/config")).body).toEqual({ analytics: null });
    for (const url of [`arguments/${b.argument}/drafts`, `options/${b.yes}/drafts`, `versions/${b.version}/checks`, "test-jobs"]) expect(await ask("POST", `/api/boards/${b.board}/${url}`), url).toEqual(NOT_THERE);
    const list = (await ask("GET", "/api/account/jobs")).body;
    expect(list).toMatchObject({ canTest: false });
    expect(list).not.toHaveProperty("draftPrices");
    expect(list).not.toHaveProperty("sketchPrices");
  });
});
