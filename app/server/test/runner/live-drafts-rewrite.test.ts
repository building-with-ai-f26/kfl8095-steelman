import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { createFakeClock, createSeededIds } from "@steelman/shared/testing";
import { liveResult, runLiveDrafts, summarizeLive, summaryText, type LiveRunOptions, type Steelman } from "../../../scripts/ai-live-drafts-lib.ts";
import { createDatabase } from "../../src/db/database.ts";
import type { Db } from "../../src/db/database.ts";
import { DRAFTS, REWRITE_SPEC, draftEvalResultProblems } from "../../src/runner/draft-model.ts";
import type { OpenRouterFetch } from "../../src/runner/openrouter.ts";
import { NOON } from "../support/board.ts";
import { useTestDatabase } from "../support/database.ts";
import { QUOTE, TEXT, readPage, savedPages } from "./check-world.ts";

// The live measurement runs the app's own rewrite of a side's draft (K-03,
// K-04; approved December 17), and keeps both drafts and both checks for an
// invented steelman. The sender, the key's usage, and the page are pretend.

const db = useTestDatabase({ migrated: true });
const ids = createSeededIds(9303);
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

const FOUND = "https://found.test/page";
const STEELMAN: Steelman = {
  id: "library",
  invented: true,
  question: "Should the town library open on Sundays?",
  options: [
    { name: "Open on Sundays", arguments: [{ wording: "Students need a quiet place.", context: "", cites: [] }] },
    { name: "Stay closed", arguments: [{ wording: "Staff need a shared day off.", context: "", cites: [] }] },
  ],
  row: { option: 0, argument: 0, note: "" },
  side: { option: 0, note: "NOTE-MARKER" },
};
const WIDE = "Sunday opening lets every working parent bring their children to borrow books together.";
const NARROW = "Sunday opening can let some weekday workers borrow books alongside their children.";

/** A pretend OpenRouter: the first check of the wide wording says partly, and a check of the narrow one says `second`. */
function pretend({ givesUp = false, second = "supports", checkUsd = 0.002 } = {}) {
  const steps: string[] = [];
  let total = 1;
  const send: OpenRouterFetch = async (_url, init) => {
    const request = JSON.parse(init.body) as { model: string; plugins?: unknown; response_format: { json_schema: { name: string } } };
    const name = request.response_format.json_schema.name;
    const step = request.plugins ? "search" : name === REWRITE_SPEC.schemaName ? "rewrite" : Object.hasOwn(DRAFTS, name) ? "write" : "check";
    steps.push(step);
    if (step === "rewrite") expect(init.body).not.toContain("NOTE-MARKER");
    const content = {
      search: { reason: "Whether Sunday hours help families." },
      write: { wording: WIDE, context: "The survey asked residents.", citations: [{ page: 1, title: "Library survey" }] },
      rewrite: givesUp ? { gives_up: true, option: "", wording: "", context: "" } : { gives_up: false, option: "Open on Sundays", wording: NARROW, context: "Many said so." },
      check: { verdict: init.body.includes(NARROW) ? second : "partly", quote: QUOTE, basis: "The page says so.", limits: "It is one city." },
    }[step];
    const annotations = step === "search" ? [{ type: "url_citation", url_citation: { url: FOUND, title: "A page", content: "" } }] : [];
    const cost = step === "check" ? checkUsd : 0.002;
    total += cost;
    return { status: 200, text: async () => JSON.stringify({ model: request.model, choices: [{ finish_reason: "stop", message: { role: "assistant", content: JSON.stringify(content), annotations } }], usage: { prompt_tokens: 1000, completion_tokens: 100, cost } }) };
  };
  return { send, steps, readUsage: async () => total };
}
const run = (fake: ReturnType<typeof pretend>, options: Partial<LiveRunOptions> = {}) =>
  runLiveDrafts({ steelmen: [STEELMAN], admin: db.client, services: { db: appDb, clock, ids }, reader: savedPages({ [FOUND]: readPage(FOUND) }), key: "stand-in", send: fake.send, readUsage: fake.readUsage, wait: async () => {}, limitUsd: 2, kinds: ["argument_draft"], ...options });

const check = (verdict: string, outcome: string) => ({ address: FOUND, verdict, quote: QUOTE, basis: "The page says so.", limits: "It is one city.", outcome });

describe("a live side draft that is rewritten", () => {
  test("K-03: both drafts and both checks are kept, with what the rewrite cost, and the posted wording is the narrower one", async () => {
    const fake = pretend();
    const result = await run(fake);
    expect(result.stopped).toBeNull();
    expect(fake.steps).toEqual(["search", "write", "check", "rewrite", "check"]);
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0]).toMatchObject({ kind: "argument_draft", posted: true, draft: NARROW, checks: 2, citationsKept: 1, rewrite: { ended: "kept", usd: 0.002 } });
    expect(result.rows[0]!.totalUsd).toBeCloseTo(0.01, 9);
    expect(result.rows[0]!.evidence).toEqual({
      wording: WIDE,
      context: "The survey asked residents.",
      citations: [{ page: 1, title: "Library survey" }],
      checks: [check("partly", "not_supported")],
      rewrite: { gaveUp: false, wording: NARROW, context: "Many said so.", checks: [check("supports", "kept")] },
    });
    expect(JSON.stringify(result)).not.toContain(TEXT.slice(0, 60));
  });

  test("K-03: a rewrite that gives up, and one whose check says partly again, are told apart, and the first draft is posted for both", async () => {
    const gaveUp = (await run(pretend({ givesUp: true }))).rows[0]!;
    expect(gaveUp).toMatchObject({ posted: true, reason: null, draft: WIDE, rewrite: { ended: "gave_up" }, evidence: { rewrite: { gaveUp: true, checks: [] } } });
    const again = (await run(pretend({ second: "partly" }))).rows[0]!;
    expect(again).toMatchObject({ posted: true, reason: null, draft: WIDE, rewrite: { ended: "not_kept" }, evidence: { rewrite: { gaveUp: false, checks: [check("partly", "not_supported")] } } });
  });

  test("K-03, K-04: the summary counts the rewrites, and the result file holds only counts and costs", async () => {
    const result = await run(pretend());
    const summary = summarizeLive(result);
    expect(summary.planned).toBe(1);
    expect(summary.kinds[1]).toMatchObject({ drafts: 1, posted: 1, rewritten: 1, rewrittenPosted: 1, rewriteEndings: { kept: 1 } });
    expect(summaryText(summary)).toContain("The app rewrote 1 of them once, and 1 of those was posted.");
    const file = liveResult("argument_draft", result);
    expect(file.models[0]!.live).toMatchObject({ drafts: 1, rewritten: 1, rewrittenPosted: 1, meanRewriteCostUsd: 0.002 });
    expect(draftEvalResultProblems("argument_draft", DRAFTS.argument_draft.model, JSON.stringify(file))).toEqual([]);
  });

  test("K-04: a rewrite whose worst case would pass the run's limit isn't sent, and the run stops there", async () => {
    // The check reports 11¢, so 3.6¢ of the 15¢ is left, and a rewrite could cost over 4¢.
    const fake = pretend({ checkUsd: 0.11 });
    const result = await run(fake, { limitUsd: 0.15 });
    expect(fake.steps).toEqual(["search", "write", "check"]);
    expect(result.stopped).toBe("The next request could take the run past its limit of $0.15, so the run stopped.");
    expect(result.rows[0]).toMatchObject({ complete: false, posted: true, draft: WIDE });
    expect(result.rows[0]).not.toHaveProperty("rewrite");
  });
});

test("K-03: the script refuses a kind it doesn't run, before it sends anything", () => {
  const app = join(import.meta.dirname, "..", "..", "..");
  const { status, stderr } = spawnSync(join(app, "node_modules", ".bin", "tsx"), [join(app, "scripts", "ai-live-drafts.ts"), "--limit", "0.10", "--kind", "argument_sketch"], { cwd: app, env: { ...process.env, OPENROUTER_API_KEY: "stand-in" }, encoding: "utf8" });
  expect(status).toBe(1);
  expect(stderr).toBe("The kind argument_sketch isn't wording_draft or argument_draft, so the script sent nothing.\n");
}, 30_000);
