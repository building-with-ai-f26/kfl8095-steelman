import { describe, expect, test } from "vitest";
import { PACK_LIST, type Pack } from "../server/src/payments/packs.ts";
import { checkPriceList, type PriceListToCheck } from "../server/src/payments/pricing.ts";
import { PRICE_LIST, type MeasuredCost, type Price } from "../server/src/runner/prices.ts";

// The price guard (M4d-2, K-04; plans/ai-buildout.md §7, "What keeps it true
// after launch", and §9, "In CI"). It runs the pricing rule on the packs and
// the price list as they are committed, so a pull request that sells a credit
// too cheaply, prices an action under the multiplier, or sets a cap above what
// an action brings in fails here. The changed copies below prove each rule
// bites.

const PACKS: readonly Pack[] = PACK_LIST.packs;
const PRICES: PriceListToCheck = PRICE_LIST;

const withPack = (id: string, change: Partial<Pack>): Pack[] => PACKS.map((pack) => (pack.id === id ? { ...pack, ...change } : pack));
const withKind = (kind: string, price: Price): PriceListToCheck => ({ ...PRICES, kinds: { ...PRICES.kinds, [kind]: price } });

const CHECK_MEASURED: MeasuredCost = { meanUsd: 0.02, p95Usd: 0.05, notChargedShare: 0.1, source: "evals/results/example.json" };
const CHECK: Price = { credits: 1, costCapUsd: 0.06, timeCapMinutes: 5, measured: CHECK_MEASURED };

describe("the price guard", () => {
  test("M4d-2, K-04: the packs and the price list as committed pass", () => {
    expect(checkPriceList(PACKS, PRICES)).toEqual([]);
  });

  test("M4d-2, K-04: a kind that is measured and priced well passes", () => {
    expect(checkPriceList(PACKS, withKind("check", CHECK))).toEqual([]);
  });

  test("M4d-2, K-04: a pack that sells a credit for less than 10¢ fails", () => {
    const problems = checkPriceList(withPack("pack50", { credits: 520 }), PRICES);
    expect(problems).toContainEqual(expect.stringMatching(/^The \$50 pack .*10¢/));
  });

  test("M4d-2, K-04: a $25 pack outside 4% to 6% more credits for each dollar fails, on either side", () => {
    expect(checkPriceList(withPack("pack25", { credits: 230 }), PRICES)).toContainEqual(expect.stringMatching(/^The \$25 pack .*4% to 6%/));
    expect(checkPriceList(withPack("pack25", { credits: 240 }), PRICES)).toContainEqual(expect.stringMatching(/^The \$25 pack .*4% to 6%/));
  });

  test("M4d-2, K-04: a $50 pack outside 9% to 11% more credits for each dollar fails, on either side", () => {
    expect(checkPriceList(withPack("pack50", { credits: 485 }), PRICES)).toContainEqual(expect.stringMatching(/^The \$50 pack .*9% to 11%/));
    // The $10 pack sells fewer credits, so the $50 pack's 495 become too many more.
    expect(checkPriceList(withPack("pack10", { credits: 88 }), PRICES)).toContainEqual(expect.stringMatching(/^The \$50 pack .*9% to 11%/));
  });

  test("M4d-2, K-04: a kind whose cap costs more than its credits bring in fails", () => {
    const problems = checkPriceList(PACKS, withKind("test", { ...PRICE_LIST.kinds.test, costCapUsd: 0.2 }));
    expect(problems).toEqual([expect.stringMatching(/^The kind test .*cap/)]);
  });

  test("M4d-2, K-04: a kind priced under 3 times its loaded cost at the mean fails", () => {
    const problems = checkPriceList(PACKS, withKind("check", { ...CHECK, measured: { ...CHECK_MEASURED, meanUsd: 0.04 } }));
    expect(problems).toEqual([expect.stringMatching(/^The kind check .*3 times/)]);
  });

  test("M4d-2, K-04: a kind whose cap is under its measured 95th percentile fails", () => {
    const problems = checkPriceList(PACKS, withKind("check", { ...CHECK, measured: { ...CHECK_MEASURED, p95Usd: 0.08 } }));
    expect(problems).toEqual([expect.stringMatching(/^The kind check .*95th percentile/)]);
  });

  test("M4d-2, K-04: a kind other than the test job with no measured cost fails", () => {
    const problems = checkPriceList(PACKS, withKind("check", { ...CHECK, measured: null }));
    expect(problems).toEqual([expect.stringMatching(/^The kind check has no measured cost/)]);
  });

  test("M4d-2, K-04: every problem is one plain sentence", () => {
    const problems = checkPriceList(withPack("pack50", { credits: 600 }), withKind("check", { ...CHECK, costCapUsd: 1, measured: null }));
    expect(problems.length).toBeGreaterThan(2);
    for (const problem of problems) expect(problem).toMatch(/^The .+\.$/);
  });
});
