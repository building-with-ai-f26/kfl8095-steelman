import { describe, expect, test } from "vitest";
import { PACK_LIST } from "../server/src/payments/packs.ts";
import { MULTIPLIER, checkPriceList, cheapestCreditNetValueUsd, loadedCostUsd } from "../server/src/payments/pricing.ts";
import { PRICE_LIST } from "../server/src/runner/prices.ts";

// The drafts' prices after the builder's decision of December 15 (K-04,
// M4f-6; plans/ai-buildout.md §13, answer 25). Both drafts cost 10 credits
// with a cost cap of 75¢ and a time cap of 20 minutes, and their estimates are
// the pricing analysis's figures on Gemini 4 Hydrogen until the evaluation.

const DRAFTS = ["wording_draft", "argument_draft"] as const;

describe("the drafts' prices of December 15", () => {
  test("M4f-6, K-04: the price list holds both drafts at 10 credits, a 75¢ cap, and 20 minutes, each marked as an estimate, under a new version", () => {
    for (const kind of DRAFTS) {
      expect(PRICE_LIST.kinds[kind], kind).toMatchObject({ credits: 10, costCapUsd: 0.75, timeCapMinutes: 20, measured: { estimate: true } });
    }
    expect(PRICE_LIST.version).not.toBe("2026-12-12-check-ten-sources-and-wording-draft-estimate");
    expect(PRICE_LIST.version).toMatch(/wording-draft/);
  });

  test("M4f-6, K-04: the estimates are the analysis's figures on Gemini 4 Hydrogen", () => {
    expect(PRICE_LIST.kinds.wording_draft.measured).toMatchObject({ meanUsd: 0.104, p95Usd: 0.331, notChargedShare: 0.15, estimate: true });
    expect(PRICE_LIST.kinds.argument_draft.measured).toMatchObject({ meanUsd: 0.14, p95Usd: 0.356, notChargedShare: 0.3, estimate: true });
    for (const kind of DRAFTS) expect(PRICE_LIST.kinds[kind].measured.source, kind).toMatch(/ai-pricing-2026-12-12/);
  });

  test("M4f-6, K-04: 10 credits bring in 95.5¢ at the cheapest credit sold", () => {
    expect(Math.round(10 * cheapestCreditNetValueUsd(PACK_LIST.packs) * 1000) / 10).toBe(95.5);
  });

  test("M4f-6, K-04: each draft's estimate meets the multiplier of 3 at its mean", () => {
    const brings = 10 * cheapestCreditNetValueUsd(PACK_LIST.packs);
    for (const kind of DRAFTS) {
      expect(MULTIPLIER * loadedCostUsd(PRICE_LIST.kinds[kind].measured), kind).toBeLessThanOrEqual(brings);
    }
  });

  test("M4f-6, K-04: the price guard passes on the list as committed", () => {
    expect(checkPriceList(PACK_LIST.packs, PRICE_LIST)).toEqual([]);
  });
});
