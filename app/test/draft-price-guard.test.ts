import { describe, expect, test } from "vitest";
import { PACK_LIST } from "../server/src/payments/packs.ts";
import { checkPriceList, cheapestCreditNetValueUsd, type PriceListToCheck } from "../server/src/payments/pricing.ts";
import { PRICE_LIST, type Price } from "../server/src/runner/prices.ts";

// The price guard on the wording draft (K-04, M4f-1; the M4f backlog's
// "The kind and its price"). A wording draft costs 3 credits with a cost cap
// of 25¢ and a time cap of 10 minutes, and its measured cost is an estimate
// until the evaluation. 3 credits of the cheapest credit sold bring in about
// 28.6¢, so a cap above that fails the guard.

const withKind = (kind: string, price: Price): PriceListToCheck => ({ ...PRICE_LIST, kinds: { ...PRICE_LIST.kinds, [kind]: price } });

describe("the wording draft's price", () => {
  test("M4f-1, K-04: the price list holds the wording draft at 10 credits, a 75¢ cap, and 20 minutes, with its measured cost, under a new version", () => {
    expect(PRICE_LIST.kinds.wording_draft).toMatchObject({ credits: 10, costCapUsd: 0.75, timeCapMinutes: 20, measured: { estimate: false } });
    expect(PRICE_LIST.version).not.toBe("2026-12-11-check-estimate");
  });

  test("M4f-1, K-04: the price guard passes with the new kind", () => {
    expect(checkPriceList(PACK_LIST.packs, PRICE_LIST)).toEqual([]);
  });

  test("M4f-1, K-04: 3 credits bring in 28.6¢ at the cheapest credit sold", () => {
    expect(Math.round(3 * cheapestCreditNetValueUsd(PACK_LIST.packs) * 1000) / 10).toBe(28.6);
  });

  test("M4f-1, K-04: a wording draft with a cap above 95.5¢ fails the guard", () => {
    const problems = checkPriceList(PACK_LIST.packs, withKind("wording_draft", { ...PRICE_LIST.kinds.wording_draft, costCapUsd: 0.96 }));
    expect(problems).toEqual([expect.stringMatching(/^The kind wording_draft .*cap/)]);
  });
});

// The side's argument draft (K-04, M4g-1; the M4g backlog's "The kind and its
// price"): 10 credits, a cost cap of 75¢, and a time cap of 20 minutes, inside
// Cloud Tasks' 30, with its measured cost an estimate. 10 credits of the
// cheapest credit sold bring in about 95.5¢, so a cap above that fails.

describe("the argument draft's price", () => {
  test("M4g-1, K-04: the price list holds the argument draft at 10 credits, a 75¢ cap, and 20 minutes, with its measured cost, under a new version", () => {
    expect(PRICE_LIST.kinds.argument_draft).toMatchObject({ credits: 10, costCapUsd: 0.75, timeCapMinutes: 20, measured: { meanUsd: 0.0489, p95Usd: 0.073, notChargedShare: 0.5, estimate: false } });
    expect(PRICE_LIST.version).not.toBe("2026-12-11-wording-draft-estimate");
  });

  test("M4g-1, K-04: the price guard passes with the new kind", () => {
    expect(checkPriceList(PACK_LIST.packs, PRICE_LIST)).toEqual([]);
  });

  test("M4g-1, K-04: 10 credits bring in 95.5¢ at the cheapest credit sold", () => {
    expect(Math.round(10 * cheapestCreditNetValueUsd(PACK_LIST.packs) * 1000) / 10).toBe(95.5);
  });

  test("M4g-1, K-04: an argument draft with a cap above 95.5¢ fails the guard", () => {
    const problems = checkPriceList(PACK_LIST.packs, withKind("argument_draft", { ...PRICE_LIST.kinds.argument_draft, costCapUsd: 0.96 }));
    expect(problems).toEqual([expect.stringMatching(/^The kind argument_draft .*cap/)]);
  });
});

// The draft without sources (K-04, M4g-7): each of its two kinds costs 1
// credit with a cost cap of 9¢ and a time cap of 5 minutes, its cost measured
// by the evaluation of December 16. 1 credit of the cheapest credit sold brings
// in about 9.55¢, so the guard accepts 9¢ and refuses a cap above 9.55¢.

describe("the draft without sources' price", () => {
  for (const kind of ["wording_sketch", "argument_sketch"] as const) {
    test(`M4g-7, K-04: the price list holds ${kind} at 1 credit, a 9¢ cap, and 5 minutes, with its measured cost, and the guard accepts it`, () => {
      expect(PRICE_LIST.kinds[kind]).toMatchObject({ credits: 1, costCapUsd: 0.09, timeCapMinutes: 5, measured: { estimate: false } });
      expect(checkPriceList(PACK_LIST.packs, PRICE_LIST)).toEqual([]);
    });

    test(`M4g-7, K-04: ${kind} with a cap above 9.55¢ fails the guard`, () => {
      const problems = checkPriceList(PACK_LIST.packs, withKind(kind, { ...PRICE_LIST.kinds[kind], costCapUsd: 0.096 }));
      expect(problems).toEqual([expect.stringMatching(new RegExp(`^The kind ${kind} .*cap`))]);
    });
  }
});
