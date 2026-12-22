import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { createFakeClock, createSeededIds } from "@steelman/shared/testing";
import { feeVerdict, loadSteelmen, publicSources, readKeyUsage, runLiveDrafts, summarizeLive, summaryText, type LiveRunOptions, type Steelman } from "../../../scripts/ai-live-drafts-lib.ts";
import { createDatabase } from "../../src/db/database.ts";
import type { Db } from "../../src/db/database.ts";
import { MODELS } from "../../src/ai/model.ts";
import { CHECK } from "../../src/runner/check-model.ts";
import { DRAFTS, SEARCH_WORST_USD, searchWorstCaseCost } from "../../src/runner/draft-model.ts";
import type { OpenRouterFetch } from "../../src/runner/openrouter.ts";
import { PRICE_LIST } from "../../src/runner/prices.ts";
import { NOON } from "../support/board.ts";
import { useTestDatabase } from "../support/database.ts";
import { QUOTE, readPage, savedPages } from "./check-world.ts";

// The measurement of a whole draft with a live search (K-03, K-04, record
// 007): scripts/ai-live-drafts.ts runs the app's own job, with its own
// gateways, on a throwaway database. Here the sender, the key's usage, and the
// pages are all pretend, so nothing is sent and nothing is opened.

const db = useTestDatabase({ migrated: true });
const ids = createSeededIds(9301);
const clock = createFakeClock(new Date(NOON));
let appDb: Db;

beforeAll(() => {
  const url = new URL(db.url);
  url.searchParams.set("options", "-c role=steelman_app");
  appDb = createDatabase(url.href);
});
afterAll(async () => {
  await appDb.destroy();
});
beforeEach(() => {
  vi.stubGlobal("fetch", () => {
    throw new Error("These tests may not use the network.");
  });
  return () => vi.unstubAllGlobals();
});

const APP = join(import.meta.dirname, "..", "..", "..");
const CITED = "https://cited.test/one";
const FOUND = "https://found.test/page";
const PAGES = { [CITED]: readPage(CITED), [FOUND]: readPage(FOUND) };
const STEELMAN: Steelman = {
  id: "library",
  invented: true,
  question: "Should the town library open on Sundays?",
  options: [
    { name: "Open on Sundays", arguments: [{ wording: "Sunday is the only free day for many people.", context: "They work all week.", cites: [CITED] }, { wording: "Students need a quiet place.", context: "", cites: [] }] },
    { name: "Stay closed", arguments: [{ wording: "Staff need a shared day off.", context: "", cites: [] }] },
  ],
  row: { option: 0, argument: 0, note: "Make it plainer." },
  side: { option: 1, note: "" },
};

const FEE = 0.014;
/** Gemini's price for these tokens is 0.15¢ and 0.075¢, so each search costs 0.225¢ in tokens. */
const USAGE = { prompt_tokens: 1000, completion_tokens: 100 };
const TOKENS_USD = (1000 * 1.5 + 100 * 7.5) / 1_000_000;

interface Sent { model: string; step: "search" | "write" | "check"; body: string }

/** A pretend OpenRouter: it answers each step, and the key's usage rises by what each request really cost. */
function pretend({ reportsFee = true, verdict = "supports", lag = 0, writeUsd = TOKENS_USD, fee = FEE, status = 200 } = {}) {
  const sent: Sent[] = [];
  const usage: number[] = [5];
  let total = 5;
  const send: OpenRouterFetch = async (_url, init) => {
    const request = JSON.parse(init.body) as { model: string; plugins?: unknown; response_format: { json_schema: { name: string } } };
    const name = request.response_format.json_schema.name;
    const step = request.plugins ? "search" : Object.hasOwn(DRAFTS, name) ? "write" : "check";
    sent.push({ model: request.model, step, body: init.body });
    const real = step === "search" ? TOKENS_USD + fee : step === "write" ? writeUsd : 0.001;
    total += real;
    const reported = step === "search" && !reportsFee ? TOKENS_USD : real;
    const pages = (init.body.match(/<source_[a-z0-9]+ number/g) ?? []).length;
    const content =
      step === "search"
        ? { reason: "Whether Sunday hours help families." }
        : step === "write"
          ? { option: "Stay closed", wording: "Sunday opening lets working parents bring their children to borrow books together.", context: "The survey asked residents.", citations: [{ page: (name === "wording_draft" ? pages : 0) + 1, title: "Library survey" }] }
          : { verdict, quote: QUOTE, basis: "The page says so.", limits: "" };
    const annotations = step === "search" ? [{ type: "url_citation", url_citation: { url: FOUND, title: "A page", content: "" } }] : [];
    return { status, text: async () => JSON.stringify({ model: request.model, choices: [{ finish_reason: "stop", message: { role: "assistant", content: JSON.stringify(content), annotations } }], usage: { ...USAGE, cost: reported } }) };
  };
  const readUsage = async () => {
    usage.push(total);
    return usage[Math.max(0, usage.length - 1 - lag)]!;
  };
  return { send, sent, readUsage };
}

const run = (fake: ReturnType<typeof pretend>, options: Partial<LiveRunOptions> = {}) =>
  runLiveDrafts({ steelmen: [STEELMAN], admin: db.client, services: { db: appDb, clock, ids }, reader: savedPages(PAGES), key: "stand-in", send: fake.send, readUsage: fake.readUsage, wait: async () => {}, limitUsd: 2, ...options });

describe("a live draft runs the app's own job", () => {
  test("K-03, K-02: a row and a side each search and write on Gemini, check on Haiku, and post through the app's own save", async () => {
    const fake = pretend();
    const result = await run(fake);
    expect(result.stopped).toBeNull();
    expect(result.rows.map((row) => [row.kind, row.status, row.posted])).toEqual([["wording_draft", "done", true], ["argument_draft", "done", true]]);
    expect(fake.sent.map((one) => `${one.step} ${one.model}`)).toEqual(Array(2).fill([`search ${DRAFTS.wording_draft.model}`, `write ${DRAFTS.wording_draft.model}`, `check ${CHECK.model}`]).flat());
    for (const row of result.rows) {
      const job = (await db.client.query("select state, ended_reason, model from ai_job where id = $1", [row.job])).rows[0];
      expect(job).toEqual({ state: "done", ended_reason: null, model: DRAFTS[row.kind].model });
      expect(row.draft).toBe("Sunday opening lets working parents bring their children to borrow books together.");
      expect(row).toMatchObject({ searches: 1, checks: 1, citationsKept: 1 });
    }
    // The steelman reached the write step as the app sends it, with the row's own source and the page the search found.
    expect(fake.sent[1]!.body).toContain("They work all week.");
    expect(fake.sent[1]!.body).toContain("Make it plainer.");
  });

  test("K-03: a quote that isn't on the page keeps no citation, and a side's draft with none is written without sources", async () => {
    const result = await run(pretend({ verdict: "doesn't support" }));
    expect(result.rows.map((row) => [row.kind, row.posted, row.reason, row.citationsKept])).toEqual([["wording_draft", true, null, 0], ["argument_draft", true, null, 0]]);
    expect(result.rows[1]).toMatchObject({ withoutSources: "no_citation" });
  });

  test("K-04: a run changes no price mark: both drafts with sources stay measured on the list", async () => {
    await run(pretend());
    expect(PRICE_LIST.kinds.wording_draft.measured.estimate).toBe(false);
    expect(PRICE_LIST.kinds.argument_draft.measured.estimate).toBe(false);
  });
});

describe("the search's fee", () => {
  test("K-04: when the key is charged what the search reported, the fee is in the reported cost", async () => {
    const result = await run(pretend());
    for (const row of result.rows) {
      const search = row.calls.find((call) => call.step === "search")!;
      expect(search.keyUsd).toBeCloseTo(TOKENS_USD + FEE, 9);
      expect(search.feeUsd).toBeCloseTo(FEE, 9);
      expect(search.fee).toBe("included");
      expect(row.totalUsd).toBeCloseTo(TOKENS_USD * 2 + FEE + 0.001, 9);
      expect(row).toMatchObject({ inputTokens: 3000, outputTokens: 300 });
    }
    expect(summarizeLive(result).fee).toBe("included");
  });

  test("K-04: when the key is charged more than the search reported, the fee isn't in the reported cost, and the draft's total counts it", async () => {
    const result = await run(pretend({ reportsFee: false }));
    const search = result.rows[0]!.calls.find((call) => call.step === "search")!;
    expect(search.fee).toBe("not_included");
    expect(search.feeUsd).toBeCloseTo(FEE, 9);
    expect(result.rows[0]!.totalUsd).toBeCloseTo(TOKENS_USD * 2 + FEE + 0.001, 9);
    expect(result.rows[0]!.appCostUsd).toBeCloseTo(TOKENS_USD * 2 + 0.001, 9);
    expect(summaryText(summarizeLive(result))).toContain("OpenRouter's reported cost leaves out the search's fee.");
  });

  test("K-04: a key whose usage comes late is read again until it settles, and one that can't be read leaves the fee unclear and counts its worst case", async () => {
    const late = await run(pretend({ lag: 2 }));
    expect(late.rows[1]!.calls.find((call) => call.step === "search")!.fee).toBe("included");
    const none = await run(pretend(), { readUsage: async () => null });
    const search = none.rows[0]!.calls.find((call) => call.step === "search")!;
    expect(search).toMatchObject({ fee: "unclear", keyUsd: null, feeUsd: null });
    expect(search.countedUsd).toBeCloseTo(TOKENS_USD + FEE + SEARCH_WORST_USD, 9);
    expect(summarizeLive(none).fee).toBe("unclear");
  });

  test("K-04: the verdict on a fee needs a real difference", () => {
    expect(feeVerdict({ reportedUsd: 0.016, keyUsd: 0.016, tokensUsd: 0.002 })).toBe("included");
    expect(feeVerdict({ reportedUsd: 0.002, keyUsd: 0.016, tokensUsd: 0.002 })).toBe("not_included");
    expect(feeVerdict({ reportedUsd: 0.002, keyUsd: 0.002, tokensUsd: 0.002 })).toBe("no_fee_seen");
    expect(feeVerdict({ reportedUsd: null, keyUsd: 0.016, tokensUsd: 0.002 })).toBe("unclear");
    expect(feeVerdict({ reportedUsd: 0.016, keyUsd: 0.005, tokensUsd: 0.002 })).toBe("unclear");
  });

  test("K-04: the key's usage is read from OpenRouter's key endpoint with the key in the header only, and a failure answers null without its words", async () => {
    const asked: { url: string; authorization: string | undefined }[] = [];
    const usage = await readKeyUsage("stand-in", async (url, init) => {
      asked.push({ url, authorization: init.headers.authorization });
      return { ok: true, json: async () => ({ data: { label: "x", usage: 3.25 } }) };
    });
    expect(usage).toBe(3.25);
    expect(asked).toEqual([{ url: "https://openrouter.ai/api/v1/key", authorization: "Bearer stand-in" }]);
    expect(await readKeyUsage("stand-in", async () => ({ ok: false, json: async () => ({}) }))).toBeNull();
    expect(await readKeyUsage("stand-in", async () => Promise.reject(new Error("Bearer stand-in")))).toBeNull();
    expect(await readKeyUsage("stand-in", async () => ({ ok: true, json: async () => ({ data: {} }) }))).toBeNull();
  });
});

describe("the limits", () => {
  test("K-04: a call whose worst case would pass the limit isn't sent, and the run stops there", async () => {
    const none = pretend();
    const first = await run(none, { limitUsd: 0.05 });
    expect(none.sent).toEqual([]);
    expect(first.stopped).toMatch(/past its limit of \$0\.05/);
    expect(first.rows).toHaveLength(1);
    expect(first.rows[0]).toMatchObject({ complete: false, posted: false, totalUsd: 0 });

    // With a limit that just fits the search's worst case, the search is sent and the write isn't.
    const sample = pretend();
    await run(sample);
    const price = MODELS.find((model) => model.id === DRAFTS.wording_draft.model)!.price;
    const limitUsd = searchWorstCaseCost(price, Buffer.byteLength(sample.sent[0]!.body)) + 1e-6;
    const one = pretend({ fee: SEARCH_WORST_USD + 0.01 });
    const second = await run(one, { limitUsd });
    expect(one.sent.map((call) => call.step)).toEqual(["search"]);
    expect(second.stopped).toMatch(/past its limit/);
    expect(second.spentUsd).toBeLessThanOrEqual(limitUsd);
  });

  test("K-04: a draft that could pass the app's own 54¢ cap stops the run before the call", async () => {
    const fake = pretend({ writeUsd: 0.53 });
    const result = await run(fake, { limitUsd: 10 });
    expect(fake.sent.map((call) => call.step)).toEqual(["search", "write"]);
    expect(result.stopped).toMatch(/54¢/);
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0]!.complete).toBe(false);
  });

  test("K-04: a key that OpenRouter refuses stops the run at its first request", async () => {
    const fake = pretend({ status: 402 });
    const result = await run(fake);
    expect(fake.sent).toHaveLength(1);
    expect(result.stopped).toContain("402");
  });

  test("K-04: the key's whole charge over the run is kept beside what OpenRouter reported", async () => {
    const result = await run(pretend({ reportsFee: false }));
    expect(result.keyUsd! - result.reportedUsd).toBeCloseTo(FEE * 2, 9);
    expect(result.spentUsd).toBeCloseTo(result.keyUsd!, 9);
  });

  test("K-04: a request that fails to send counts its worst case, and nothing it says reaches the results", async () => {
    const result = await run({ ...pretend(), send: async () => Promise.reject(new Error("secret words")) });
    expect(result.spentUsd).toBeGreaterThan(SEARCH_WORST_USD);
    expect(JSON.stringify(result)).not.toContain("secret words");
    expect(JSON.stringify(result)).not.toContain("stand-in");
  });
});

describe("the script", () => {
  const script = (...args: string[]) => {
    const env = { ...process.env, OPENROUTER_API_KEY: "" };
    return spawnSync(process.execPath, ["--import", "tsx", "scripts/ai-live-drafts.ts", ...args], { cwd: APP, env, encoding: "utf8", timeout: 60_000 });
  };
  test("K-03: without a key it stops before it starts anything, and sends nothing", () => {
    const result = script("--limit", "2.00");
    expect(result.status).toBe(1);
    expect(result.stderr.trim()).toBe("OPENROUTER_API_KEY is not set, so the script sent nothing.");
    expect(result.stdout).toBe("");
  }, 60_000);
});

describe("the steelmen it runs on", () => {
  test("K-03: there are 8, each with one row and one side, all marked as invented, and every source they cite is in the public pairs", () => {
    const steelmen = loadSteelmen();
    expect(steelmen).toHaveLength(8);
    const pairs = publicSources();
    for (const one of steelmen) {
      expect(one.invented, one.id).toBe(true);
      expect(one.options[one.row.option]!.arguments[one.row.argument], one.id).toBeDefined();
      expect(one.options[one.side.option], one.id).toBeDefined();
      for (const cite of one.options.flatMap((option) => option.arguments.flatMap((argument) => argument.cites))) expect(pairs.has(cite), cite).toBe(true);
    }
  });
});
