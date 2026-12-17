import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { MODELS } from "../server/src/ai/model.ts";
import { PACK_LIST } from "../server/src/payments/packs.ts";
import { checkPriceList } from "../server/src/payments/pricing.ts";
import { NAMED_MODELS } from "../server/src/payments/report-email.ts";
import { CHECK } from "../server/src/runner/check-model.ts";
import { DRAFTS, draftEvalResultProblems, draftFingerprint, type DraftKind, type SketchRequestInput } from "../server/src/runner/draft-model.ts";
import { draftRoutes, openRouterDraftsGateway } from "../server/src/runner/openrouter-drafts.ts";
import { PRICE_LIST, priceOf } from "../server/src/runner/prices.ts";

// The builder's decision of December 16, 2026 on the drafts' models: "Stick
// with Gemini for now." (K-03, record 007). Gemini 4 Hydrogen writes every AI
// draft, with sources or without, and Claude Haiku 5.5 stays on the checks.
// The drafts without sources were measured as the app runs them, so their
// prices rest on the run. The drafts with sources replayed saved search
// answers, so the cost of a live search isn't measured, and their prices stay
// marked as estimates. The gateway sends nothing for a kind so marked.

const RESULTS = join(import.meta.dirname, "..", "evals", "results");
const GEMINI = "google/gemini-4-hydrogen";
/** The fingerprints the runs' own summaries named for Gemini 4 Hydrogen. */
const RUNS: Record<DraftKind, string> = {
  wording_draft: "wording-draft-300c03d7ced0821b",
  argument_draft: "argument-draft-bded194f173d4d65",
  wording_sketch: "wording-sketch-e2a3ed2b9a49c465",
  argument_sketch: "argument-sketch-3265274599e32412",
};
const KINDS = Object.keys(DRAFTS) as DraftKind[];
const resultOf = (kind: DraftKind) => readFileSync(join(RESULTS, `${RUNS[kind]}.json`), "utf8");

const VIEW: SketchRequestInput = {
  question: "Should the library open on Sunday?",
  options: [
    { name: "Open on Sunday", arguments: ["Many people work every weekday."] },
    { name: "Stay closed", arguments: ["Staff need a shared day off."] },
  ],
  row: [{ wording: "Many people work every weekday.", context: "" }],
  focus: null,
} as SketchRequestInput;

describe("Gemini 4 Hydrogen writes every AI draft", () => {
  test("K-03: each kind of draft names Gemini 4 Hydrogen, and its result file is committed under the fingerprint the code computes", () => {
    for (const kind of KINDS) {
      expect(DRAFTS[kind].model, kind).toBe(GEMINI);
      expect(draftFingerprint(kind), kind).toBe(RUNS[kind]);
      expect(existsSync(join(RESULTS, `${RUNS[kind]}.json`)), kind).toBe(true);
      expect(draftEvalResultProblems(kind, DRAFTS[kind].model, resultOf(kind)), kind).toEqual([]);
      expect((JSON.parse(resultOf(kind)) as { kind: string }).kind).toBe(kind);
    }
    expect(CHECK.model).toBe("anthropic/claude-haiku-5.5");
  });

  test("K-03, K-04: the drafts without sources carry their measured cost, never under the result file's, and the drafts with sources stay estimates", () => {
    for (const kind of ["wording_sketch", "argument_sketch"] as const) {
      const measured = PRICE_LIST.kinds[kind].measured;
      const run = (JSON.parse(resultOf(kind)) as { models: { model: string; meanCostUsd: number; p95CostUsd: number }[] }).models.find((one) => one.model === GEMINI)!;
      expect(measured.source, kind).toBe(`evals/results/${RUNS[kind]}.json`);
      expect(priceOf(kind).measured?.estimate, kind).toBe(false);
      expect(measured.meanUsd, kind).toBeGreaterThanOrEqual(run.meanCostUsd);
      expect(measured.p95Usd, kind).toBeGreaterThanOrEqual(run.p95CostUsd);
      expect(PRICE_LIST.kinds[kind]).toMatchObject({ credits: 1, costCapUsd: 0.09, timeCapMinutes: 5 });
    }
    for (const kind of ["wording_draft", "argument_draft"] as const) {
      expect(priceOf(kind).measured?.estimate, kind).toBe(true);
      expect(PRICE_LIST.kinds[kind]).toMatchObject({ credits: 10, costCapUsd: 0.75, timeCapMinutes: 20 });
    }
    expect(checkPriceList(PACK_LIST.packs, PRICE_LIST)).toEqual([]);
  });

  test("K-03, K-04: with the committed models and prices, the gateway sends a draft without sources to Gemini and sends nothing for a draft with sources", async () => {
    const sent: string[] = [];
    const gateway = openRouterDraftsGateway({
      key: "stand-in",
      routes: draftRoutes(MODELS),
      fetch: (async (_url: string, init: { body: string }) => {
        sent.push((JSON.parse(init.body) as { model: string }).model);
        return { status: 500, text: async () => "{}" };
      }) as never,
    });
    for (const kind of KINDS) {
      const answer = await gateway.call({ job: "job", kind, step: "write", promptVersion: draftFingerprint(kind), input: VIEW, maxCostUsd: 0.09 } as never);
      if (kind === "wording_draft" || kind === "argument_draft") {
        expect(answer).toEqual({ status: "failed", reason: "This kind of draft's price still rests on an estimate, so the gateway sent nothing.", costUsd: 0 });
        expect(sent, kind).toEqual([]);
      }
    }
    // The argument's draft needs a side, so only the wording's is whole here.
    expect(sent).toEqual([GEMINI]);
  });

  test("K-04: the weekly email watches the list prices of the check's model and the drafts' model", () => {
    expect([...NAMED_MODELS].sort()).toEqual(["anthropic/claude-haiku-5.5", GEMINI]);
  });
});
