import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { MODELS } from "../server/src/ai/model.ts";
import { PACK_LIST } from "../server/src/payments/packs.ts";
import { checkPriceBands } from "../server/src/payments/current-price.ts";
import { checkPriceList } from "../server/src/payments/pricing.ts";
import { DRAFTS, draftEvalResultProblems, draftFingerprint, draftResultFileName } from "../server/src/runner/draft-model.ts";
import { draftRoutes, openRouterDraftsGateway } from "../server/src/runner/openrouter-drafts.ts";
import { PRICE_LIST, priceOf } from "../server/src/runner/prices.ts";

// The drafts with sources carry measured costs (K-03, K-04; record 007): the
// run of December 17, 2026 measured 8 whole drafts of each kind with a live
// search, and the key was charged what OpenRouter reported. The prices rest on
// the two committed result files, which hold each draft's cost.

const KINDS = ["wording_draft", "argument_draft"] as const;
/** The prompts each kind was measured with, before the search step's larger cap and a side's one rewrite changed both fingerprints (Dec 17). */
const MEASURED = { wording_draft: "wording-draft-300c03d7ced0821b", argument_draft: "argument-draft-bded194f173d4d65" } as const;
const fileOf = (kind: (typeof KINDS)[number]) => `evals/results/${MEASURED[kind]}-live.json`;
/** What the guard says of a kind's file: only that it lists the earlier fingerprint. */
const problemsOf = (kind: (typeof KINDS)[number]) => [`evals/results/${draftResultFileName(kind)} doesn't list the fingerprint ${draftFingerprint(kind)} for ${DRAFTS[kind].model}, so it comes from another prompt or model.`];
const textOf = (kind: (typeof KINDS)[number]) => readFileSync(join(import.meta.dirname, "..", fileOf(kind)), "utf8");
const liveOf = (kind: (typeof KINDS)[number]) => (JSON.parse(textOf(kind)) as { models: { live: { drafts: number; posted: number; costsUsd: number[] }; liveRepeat: { costsUsd: number[] } }[] }).models[0]!.live;
const repeatCostsOf = (kind: (typeof KINDS)[number]) => (JSON.parse(textOf(kind)) as { models: { liveRepeat: { costsUsd: number[] } }[] }).models[0]!.liveRepeat.costsUsd;

/** How many standard deviations above the mean of 8 drafts a 95th percentile lies under, with 95% confidence, for costs spread normally (the one-sided tolerance factor). */
const TOLERANCE_FACTOR_8 = 3.187;

describe("the drafts with sources have measured prices", () => {
  test("K-03, K-04: each kind's live result file is committed for its model and prompts, and holds only counts, costs, and fingerprints", () => {
    for (const kind of KINDS) {
      expect(draftEvalResultProblems(kind, DRAFTS[kind].model, textOf(kind)), kind).toEqual(problemsOf(kind));
      expect(liveOf(kind), kind).toMatchObject({ drafts: 8, posted: kind === "wording_draft" ? 8 : 4 });
    }
  });

  test("K-04: each kind's mean is at least the runs', its 95th percentile is a cautious bound, and its share not charged for is at least the first run's", () => {
    for (const kind of KINDS) {
      const { drafts, posted } = liveOf(kind);
      const costsUsd = [...liveOf(kind).costsUsd, ...repeatCostsOf(kind)];
      const mean = costsUsd.reduce((sum, cost) => sum + cost, 0) / costsUsd.length;
      const deviation = Math.sqrt(costsUsd.reduce((sum, cost) => sum + (cost - mean) ** 2, 0) / (costsUsd.length - 1));
      const { meanUsd, p95Usd, notChargedShare, source, estimate } = PRICE_LIST.kinds[kind].measured;
      expect(costsUsd, kind).toHaveLength(drafts + 4);
      expect(meanUsd, kind).toBeGreaterThanOrEqual(mean);
      expect(meanUsd, kind).toBeLessThan(mean + 0.001);
      expect(p95Usd, kind).toBeGreaterThanOrEqual(mean + TOLERANCE_FACTOR_8 * deviation);
      expect(p95Usd, kind).toBeGreaterThan(Math.max(...costsUsd));
      expect(notChargedShare, kind).toBeGreaterThanOrEqual(1 - posted / drafts);
      expect(source, kind).toBe(fileOf(kind));
      expect(estimate, kind).toBe(false);
    }
  });

  test("K-04: the builder's 6 credits, 54¢ cap, and 20 minutes hold, and both price guards pass", () => {
    for (const kind of KINDS) expect(PRICE_LIST.kinds[kind], kind).toMatchObject({ credits: 6, costCapUsd: 0.54, timeCapMinutes: 20 });
    expect(checkPriceList(PACK_LIST.packs, PRICE_LIST)).toEqual([]);
    expect(checkPriceBands(PACK_LIST.packs, PRICE_LIST)).toEqual([]);
  });

  test("K-03: with the committed prices, the gateway sends a draft's search for both kinds, to the model record 007 names", async () => {
    const sent: string[] = [];
    const gateway = openRouterDraftsGateway({
      key: "stand-in",
      routes: draftRoutes(MODELS),
      fetch: (async (_url: string, init: { body: string }) => {
        const body = JSON.parse(init.body) as { model: string; plugins?: unknown };
        sent.push(`${body.model} ${body.plugins ? "search" : "write"}`);
        return { status: 500, text: async () => "{}" };
      }) as never,
    });
    const view = { question: "Should the library open on Sunday?", side: "Open", otherSides: ["Stay closed"], lines: ["Many people work all week."], note: "" };
    for (const kind of KINDS) await gateway.call({ job: "job", kind, step: "search", promptVersion: draftFingerprint(kind), input: { view, sideLinks: [] }, maxCostUsd: priceOf(kind).costCapUsd } as never);
    expect(sent).toEqual(KINDS.map((kind) => `${DRAFTS[kind].model} search`));
  });
});
