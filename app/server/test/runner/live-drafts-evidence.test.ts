import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { createFakeClock, createSeededIds } from "@steelman/shared/testing";
import { liveResult, runLiveDrafts, summarizeLive, summaryText, type LiveCall, type LiveRow, type LiveRun, type Steelman } from "../../../scripts/ai-live-drafts-lib.ts";
import { createDatabase } from "../../src/db/database.ts";
import type { Db } from "../../src/db/database.ts";
import { DRAFTS, draftEvalResultProblems, draftFingerprint } from "../../src/runner/draft-model.ts";
import type { OpenRouterFetch } from "../../src/runner/openrouter.ts";
import { NOON } from "../support/board.ts";
import { useTestDatabase } from "../support/database.ts";
import { QUOTE, TEXT, readPage, savedPages } from "./check-world.ts";

// What the measurement of a whole draft saves (K-03, K-04), after the first
// real run of December 17 couldn't say why four sides ended in no_citation:
// each draft's wording, the pages it cited, and what each check said, for the
// invented steelmen only. And the costs a run settles on once the key's charge
// over the whole run is known. Nothing here is sent or opened.

const db = useTestDatabase({ migrated: true });
const ids = createSeededIds(9302);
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
const CURLY_TEXT = TEXT.replace("Most weekday visitors said they could not come", "Most “weekday” visitors said they couldn’t come");
const STEELMAN: Steelman = {
  id: "library",
  invented: true,
  question: "Should the town library open on Sundays?",
  options: [
    { name: "Open on Sundays", arguments: [{ wording: "Students need a quiet place.", context: "", cites: [] }] },
    { name: "Stay closed", arguments: [{ wording: "Staff need a shared day off.", context: "", cites: [] }] },
  ],
  row: { option: 0, argument: 0, note: "" },
  side: { option: 0, note: "" },
};
const WORDING = "Sunday opening lets working parents bring their children to borrow books together.";

function sender(check: { verdict: string; quote: string }): OpenRouterFetch {
  return async (_url, init) => {
    const request = JSON.parse(init.body) as { model: string; plugins?: unknown; response_format: { json_schema: { name: string } } };
    const name = request.response_format.json_schema.name;
    const content = request.plugins
      ? { reason: "Whether Sunday hours help families." }
      : Object.hasOwn(DRAFTS, name)
        ? { wording: WORDING, context: "The survey asked residents.", citations: [{ page: 1, title: "Library survey" }] }
        : { ...check, basis: "The page says so.", limits: "It is one city." };
    const annotations = request.plugins ? [{ type: "url_citation", url_citation: { url: FOUND, title: "A page", content: "" } }] : [];
    return { status: 200, text: async () => JSON.stringify({ model: request.model, choices: [{ finish_reason: "stop", message: { role: "assistant", content: JSON.stringify(content), annotations } }], usage: { prompt_tokens: 1000, completion_tokens: 100, cost: 0.002 } }) };
  };
}
const run = (check: { verdict: string; quote: string }, { text = TEXT, steelman = STEELMAN } = {}) =>
  runLiveDrafts({ steelmen: [steelman], admin: db.client, services: { db: appDb, clock, ids }, reader: savedPages({ [FOUND]: readPage(FOUND, text) }), key: "stand-in", send: sender(check), readUsage: async () => 1, wait: async () => {}, limitUsd: 2 });

describe("what a run saves about each draft", () => {
  test("K-03: a draft whose page only partly supports it keeps its wording, its context, the pages it cited, and what each check said", async () => {
    const result = await run({ verdict: "partly", quote: QUOTE });
    const side = result.rows[1]!;
    expect(side).toMatchObject({ posted: true, reason: null, draft: WORDING });
    expect(side.evidence).toEqual({
      wording: WORDING,
      context: "The survey asked residents.",
      citations: [{ page: 1, title: "Library survey" }],
      checks: [{ address: FOUND, verdict: "partly", quote: QUOTE, basis: "The page says so.", limits: "It is one city.", outcome: "not_supported" }],
    });
    // The page's own text is never saved.
    expect(JSON.stringify(result)).not.toContain("evening hours were popular");
  });

  test("K-03: a check that keeps the citation, a quote that isn't on the page, and one that differs only in its marks are told apart", async () => {
    const outcome = async (quote: string, text?: string) => (await run({ verdict: "supports", quote }, { text })).rows[1]!.evidence!.checks[0]!.outcome;
    expect(await outcome(QUOTE)).toBe("kept");
    expect(await outcome("Most weekend visitors said that they would rather stay at home all day")).toBe("quote_not_found");
    // Marks that are only typed differently are the app's own to forgive, and one that is left out isn't.
    expect(await outcome("Most \"weekday\" visitors said they couldn't come during working hours", CURLY_TEXT)).toBe("kept");
    expect(await outcome("Most weekday visitors said they couldn't come during working hours", CURLY_TEXT)).toBe("quote_differs_in_marks");
    // The app's own rule drops that last one: the script only says why.
    expect((await run({ verdict: "supports", quote: "Most weekday visitors said they couldn't come during working hours" }, { text: CURLY_TEXT })).rows[1]!.posted).toBe(false);
  });

  test("K-03: a steelman that isn't marked as invented is refused before anything is sent", async () => {
    await expect(run({ verdict: "supports", quote: QUOTE }, { steelman: { ...STEELMAN, invented: false } as unknown as Steelman })).rejects.toThrow("The steelman library isn't marked as invented, so the script doesn't run on it.");
  });
});

// The costs.

const call = (step: LiveCall["step"], reportedUsd: number, extra: Partial<LiveCall> = {}): LiveCall => ({ step, model: "m", status: 200, inputTokens: 100, outputTokens: 10, searches: step === "search" ? 1 : 0, tokensUsd: reportedUsd, reportedUsd, keyUsd: null, feeUsd: null, fee: null, countedUsd: reportedUsd, ...extra });
const search = (known: boolean): LiveCall => call("search", 0.017, { tokensUsd: 0.01, ...(known ? { keyUsd: 0.017, feeUsd: 0.007, fee: "included" } : { fee: "unclear", countedUsd: 0.067 }) });
function row(kind: LiveRow["kind"], known: boolean, posted = true): LiveRow {
  const calls = [search(known), call("write", 0.03), call("check", 0.001)];
  return { steelman: "x", kind, job: "j", complete: true, status: posted ? "done" : "failed", reason: posted ? null : "no_citation", posted, searches: 1, pagesRead: 2, checks: 1, citationsKept: 0, inputTokens: 300, outputTokens: 30, searchFeeUsd: known ? 0.007 : null, checksUsd: 0.001, appCostUsd: 0.048, totalUsd: calls.reduce((sum, one) => sum + one.countedUsd, 0), draft: "Words.", evidence: null, calls };
}
const RUN = (keyUsd: number | null): LiveRun => ({ rows: [row("wording_draft", true), row("wording_draft", false), row("argument_draft", true), row("argument_draft", true, false)], planned: 4, spentUsd: 0.242, reportedUsd: 0.192, keyUsd, limitUsd: 2, stopped: null });

describe("the costs a run settles on", () => {
  test("K-04: when the key's charge over the whole run matches the reported costs, the fee is included and every draft costs what was reported", () => {
    const summary = summarizeLive(RUN(0.192));
    expect(summary.fee).toBe("included");
    for (const kind of summary.kinds) {
      expect(kind.meanUsd).toBeCloseTo(0.048, 9);
      expect(kind.maxUsd).toBeCloseTo(0.048, 9);
    }
    expect(summaryText(summary)).toContain("OpenRouter's reported cost includes the search's fee.");
  });

  test("K-04: without that match, an unclear reading still counts its worst case and leaves the fee unclear", () => {
    for (const keyUsd of [null, 0.15]) {
      const summary = summarizeLive(RUN(keyUsd));
      expect(summary.fee).toBe("unclear");
      expect(summary.kinds[0]!.maxUsd).toBeCloseTo(0.098, 9);
    }
  });

  test("K-04: the result file of each kind passes the drafts' guard, and holds each draft's cost and no text", () => {
    for (const kind of ["wording_draft", "argument_draft"] as const) {
      const result = liveResult(kind, RUN(0.192));
      const model = DRAFTS[kind].model;
      expect(draftEvalResultProblems(kind, model, JSON.stringify(result))).toEqual([]);
      expect(result.fingerprints).toEqual({ [model]: draftFingerprint(kind) });
      expect(result.models[0]!.live).toMatchObject({ drafts: 2, posted: kind === "wording_draft" ? 2 : 1, noCitation: kind === "wording_draft" ? 0 : 1, meanSearchFeeUsd: 0.007 });
      expect(result.models[0]!.live.costsUsd).toEqual([0.048, 0.048]);
    }
    expect(() => liveResult("wording_draft", RUN(null))).toThrow("The run's costs aren't settled");
  });
});
