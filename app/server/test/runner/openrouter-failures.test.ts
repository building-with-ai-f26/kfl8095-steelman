import { afterAll, beforeAll, beforeEach, describe, expect, test } from "vitest";
import { createFakeClock, createSeededIds } from "@steelman/shared/testing";
import { MODELS, worstCaseCost } from "../../src/ai/model.ts";
import { createDatabase } from "../../src/db/database.ts";
import type { Db } from "../../src/db/database.ts";
import { CHECK } from "../../src/runner/check-model.ts";
import { checkRunner } from "../../src/runner/check.ts";
import { draftFingerprint } from "../../src/runner/draft-model.ts";
import type { GatewayRequest } from "../../src/runner/gateway.ts";
import { DAILY_UNPAID_USD, DRAFTS_PER_HOUR, HOURLY_JOBS, startJob } from "../../src/runner/jobs.ts";
import type { JobServices } from "../../src/runner/jobs.ts";
import { draftRoutes, openRouterDraftsGateway } from "../../src/runner/openrouter-drafts.ts";
import { billedNothing, keyTrouble, neverConnected, printKeyAlert, type KeyAlertLine } from "../../src/runner/openrouter-failures.ts";
import { openRouterGateway, type OpenRouterFetch } from "../../src/runner/openrouter.ts";
import { runJob } from "../../src/runner/run.ts";
import { NOON } from "../support/board.ts";
import { useTestDatabase } from "../support/database.ts";
import { checkBoard, queuedCheck, readPage, readers, savedPages } from "./check-world.ts";

// What a call to OpenRouter that failed costs, and who hears when the key fails (K-02, K-03, K-04; the builder's "Yes
// fix the problems." of December 17). A call that OpenRouter turned away before any work cost nothing, so it counts as
// nothing. One that may have run still counts its worst case, as the audit of December 16 left it.

const KEY = "sk-or-v1-a-stand-in-that-is-never-real";
const model = MODELS.find((one) => one.id === CHECK.model)!;
type Reply = { status: number; json?: unknown; text?: string; unreadable?: true } | Error;

function replying(reply: Reply) {
  const bodies: string[] = [];
  const fetch: OpenRouterFetch = async (_url, init) => {
    bodies.push(init.body);
    if (reply instanceof Error) throw reply;
    return {
      status: reply.status,
      text: async () => {
        if (reply.unreadable) throw new Error("The connection closed.");
        return reply.text ?? JSON.stringify(reply.json);
      },
    };
  };
  return { fetch, bodies };
}

const CHECK_CALL: GatewayRequest = {
  job: "a-job",
  kind: "check",
  step: "judge",
  promptVersion: CHECK.promptVersion,
  input: { wording: "A wording.", question: "A question?", side: "A side", sourceText: "The text of a page.", address: "https://news.example/story" },
  maxCostUsd: 0.095,
};
const SEARCH_CALL: GatewayRequest = {
  job: "a-job",
  kind: "argument_draft",
  step: "search",
  promptVersion: draftFingerprint("argument_draft"),
  input: { view: { question: "A question?", side: "A side", lines: [], note: null } },
  maxCostUsd: 0.54,
};

/** Both gateways' answers to one reply, with the alerts each printed. */
async function both(reply: Reply) {
  const results = [];
  for (const kind of ["check", "draft"] as const) {
    const alerts: KeyAlertLine[] = [];
    const { fetch, bodies } = replying(reply);
    const log = (line: KeyAlertLine) => void alerts.push(line);
    const gateway = kind === "check" ? openRouterGateway({ key: KEY, model: model.id, price: model.price, fetch, log }) : openRouterDraftsGateway({ key: KEY, routes: draftRoutes(MODELS), fetch, log });
    results.push({ kind, answer: await gateway.call(kind === "check" ? CHECK_CALL : SEARCH_CALL), alerts, bodies });
  }
  return results;
}

const error = (message: string, metadata?: object) => ({ error: { message, ...(metadata ? { metadata } : {}) } });
const thrown = (name: string, cause?: object) => Object.assign(new TypeError("fetch failed"), { name, ...(cause ? { cause } : {}) });

describe("what a failed call costs", () => {
  for (const status of [400, 401, 402, 403, 404, 429]) {
    test(`K-02, K-03, K-04: a ${status}, which OpenRouter answers before any work, costs nothing, with or without a body that can be read`, async () => {
      for (const reply of [{ status, json: error("No.") }, { status, text: "<html>No.</html>" }, { status, unreadable: true as const }]) {
        for (const { kind, answer } of await both(reply)) expect(answer, kind).toMatchObject({ status: "failed", costUsd: 0 });
      }
    });
  }

  test("K-02, K-04: a moderation block, which is also a 403, is refused and costs nothing", async () => {
    for (const { kind, answer } of await both({ status: 403, json: error("Flagged.", { reasons: ["x"] }) })) expect(answer, kind).toMatchObject({ status: "refused", costUsd: 0 });
  });

  test("K-04: a refusal that does report a cost counts that cost", async () => {
    for (const { kind, answer } of await both({ status: 429, json: { ...error("Slow down."), usage: { cost: 0.003 } } })) expect(answer, kind).toMatchObject({ costUsd: 0.003 });
  });

  test("K-02, K-03, K-04: a connection that was never made costs nothing", async () => {
    const refused = { code: "ECONNREFUSED", syscall: "connect" };
    const causes = [refused, { code: "ENOTFOUND", syscall: "getaddrinfo" }, { code: "EAI_AGAIN", syscall: "getaddrinfo" }, { code: "UND_ERR_CONNECT_TIMEOUT" }, { code: "ETIMEDOUT", syscall: "connect" }, { code: "ETIMEDOUT", errors: [{ code: "ETIMEDOUT", syscall: "connect" }, refused] }];
    for (const cause of causes) {
      for (const { kind, answer } of await both(thrown("TypeError", cause))) expect(answer, `${kind} ${JSON.stringify(cause)}`).toMatchObject({ status: "failed", costUsd: 0 });
    }
  });

  test("K-02, K-03, K-04: a call that may have run still counts its worst case: a timeout, a dropped connection, a 408, a 5xx, and an error inside a 200", async () => {
    const replies: Reply[] = [
      thrown("TimeoutError"),
      thrown("AbortError"),
      thrown("TypeError"),
      thrown("TypeError", { code: "ECONNRESET", syscall: "read" }),
      thrown("TypeError", { code: "UND_ERR_SOCKET" }),
      thrown("TypeError", { code: "ETIMEDOUT", syscall: "read" }),
      thrown("TypeError", { code: "ETIMEDOUT", errors: [{ code: "ETIMEDOUT", syscall: "connect" }, { code: "ECONNRESET", syscall: "read" }] }),
      { status: 200, unreadable: true },
      { status: 200, json: error("Upstream failed.") },
      { status: 408, json: error("Timed out.") },
      ...[500, 502, 503, 504].map((status) => ({ status, json: error("Down.") })),
    ];
    for (const reply of replies) {
      const [check, draft] = await both(reply);
      const said = reply instanceof Error ? `${reply.name} ${JSON.stringify(reply.cause)}` : JSON.stringify(reply);
      expect(check!.answer.costUsd, said).toBe(worstCaseCost(model.price, Buffer.byteLength(check!.bodies[0]!, "utf8")));
      expect(draft!.answer.costUsd, said).toBeGreaterThan(0.05);
    }
  });

  test("K-04: the rules stand alone: the statuses billed nothing, and an error with no cause was maybe sent", () => {
    expect([200, 400, 401, 402, 403, 404, 408, 413, 422, 429, 500, 503].filter(billedNothing)).toEqual([400, 401, 402, 403, 404, 429]);
    expect(neverConnected(new Error("x"))).toBe(false);
    expect(neverConnected("x")).toBe(false);
    expect(neverConnected({ cause: { code: "ETIMEDOUT", errors: [] } })).toBe(false);
  });
});

describe("who hears when the key fails", () => {
  test("K-02, K-03, K-04: a 401 or a 403 prints one line that says the key is refused, and a 402 or a spending limit one that says it is out of money", async () => {
    const cases: [Reply, string][] = [
      [{ status: 401, json: error("No auth.") }, "ai_key_refused"],
      [{ status: 403, json: error("Forbidden.") }, "ai_key_refused"],
      [{ status: 403, text: "<html>Blocked</html>" }, "ai_key_refused"],
      [{ status: 401, unreadable: true }, "ai_key_refused"],
      [{ status: 402, json: error("No credits.") }, "ai_key_out_of_money"],
      [{ status: 403, json: error("Budget.", { limit_source: "openrouter_key_limit" }) }, "ai_key_out_of_money"],
    ];
    for (const [reply, event] of cases) for (const { kind, alerts } of await both(reply)) expect(alerts, `${kind} ${event}`).toEqual([{ event, job: "a-job", status: (reply as { status: number }).status }]);
  });

  test("K-02, K-04: nothing that a person's own text can cause prints the line: a moderation flag, a guardrail, a bad request, or a busy or broken OpenRouter", async () => {
    const replies: Reply[] = [
      { status: 403, json: error("Flagged.", { reasons: ["x"] }) },
      { status: 403, json: error("Blocked.", { patterns: ["x"] }) },
      ...[400, 404, 429, 500, 502, 503].map((status) => ({ status, json: error("No.") })),
      { status: 200, json: error("Upstream failed.") },
      thrown("TimeoutError"),
      thrown("TypeError", { code: "ECONNREFUSED", syscall: "connect" }),
    ];
    for (const reply of replies) for (const { alerts } of await both(reply)) expect(alerts).toEqual([]);
    expect(keyTrouble(200, {})).toBeNull();
  });

  test("K-02, K-04: the printed line is one JSON line with a fixed sentence, the job, and the status, and nothing of OpenRouter's answer or the key", async () => {
    const printed: string[] = [];
    const real = console.log;
    console.log = (line: string) => void printed.push(line);
    try {
      const { fetch } = replying({ status: 401, json: error(`The key ${KEY} is disabled.`, { raw: KEY }) });
      await openRouterGateway({ key: KEY, model: model.id, price: model.price, fetch }).call(CHECK_CALL);
      await openRouterDraftsGateway({ key: KEY, routes: draftRoutes(MODELS), fetch }).call(SEARCH_CALL);
      printKeyAlert({ event: "ai_key_out_of_money", job: "a-job", status: 402 });
    } finally {
      console.log = real;
    }
    const refused = { severity: "ERROR", message: "OpenRouter refused Steelman's key, so AI jobs are failing.", event: "ai_key_refused", job: "a-job", status: 401 };
    expect(printed.map((line) => JSON.parse(line) as unknown)).toEqual([refused, refused, { severity: "ERROR", message: "OpenRouter's key or account is out of money, so AI jobs are failing.", event: "ai_key_out_of_money", job: "a-job", status: 402 }]);
    expect(printed.join()).not.toContain(KEY);
  });
});

describe("a person's limits while calls fail", () => {
  const DAY = 24 * 60 * 60_000;
  const db = useTestDatabase({ migrated: true });
  const ids = createSeededIds(6411);
  const clock = createFakeClock(new Date(NOON));
  const read = readers(db);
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
  beforeEach(() => clock.advance(DAY));

  const link = "https://news.example/story";
  const failing = (status: number) => openRouterGateway({ key: KEY, model: model.id, price: model.price, fetch: replying({ status, json: error("No.") }).fetch, log: () => {} });
  const kinds = { check: checkRunner({ reader: savedPages({ [link]: readPage(link) }), log: () => {} }) };

  test("K-02, K-04: a check that a dead key fails gives the credit back and records no cost, so it uses up no one's limit", async () => {
    const b = await checkBoard(db.client, appDb, ids, clock, [link]);
    const job = await queuedCheck(services, b);
    const before = await read.balance(b.ben);

    expect(await runJob(services, failing(401), job, kinds)).toEqual({ status: "failed", reason: "failed", costUsd: 0 });

    expect(Number((await read.job(job)).cost_usd)).toBe(0);
    expect(await read.refunds(job)).toBe(1);
    expect(await read.balance(b.ben)).toBe(before + 1);
  });

  test("K-02, K-04: someone who makes calls fail for free is still stopped by the hourly limit, and calls that may have run still use up the 50 cents", async () => {
    const b = await checkBoard(db.client, appDb, ids, clock, [link]);
    for (let n = 0; n < HOURLY_JOBS; n++) await runJob(services, failing(400), await queuedCheck(services, b), kinds);
    expect(await startJob(services, { kind: "test", board: b.board, person: b.ben }, () => {})).toEqual({ status: "refused", reason: "hourly_limit", limit: HOURLY_JOBS });
    expect(DRAFTS_PER_HOUR).toBeLessThan(HOURLY_JOBS);

    clock.advance(DAY);
    const job = await queuedCheck(services, b);
    const result = await runJob(services, failing(502), job, kinds);
    expect(result).toMatchObject({ status: "failed" });
    expect(Number((await read.job(job)).cost_usd)).toBeGreaterThan(0);
    // The rest of the 50 cents, as more calls of the same kind would add it.
    await db.client.query("update ai_job set cost_usd = $2 where id = $1", [job, String(DAILY_UNPAID_USD)]);
    expect(await startJob(services, { kind: "test", board: b.board, person: b.ben }, () => {})).toEqual({ status: "refused", reason: "unpaid_limit" });
  });
});
