import { describe, expect, test } from "vitest";
import { PACK_LIST } from "../server/src/payments/packs.ts";
import { checkPriceBands } from "../server/src/payments/current-price.ts";
import { PRICE_BANDS, PRICE_LIST } from "../server/src/runner/prices.ts";
import type { PriceBand } from "../server/src/runner/prices.ts";

// The price guard's band (K-04, M4j-5; plans/build-plan.md, M4j, "The
// bands"): each floor meets the multiplier at its estimate, each ceiling is
// at least its floor, each step divides the distance between them, and, for a
// kind whose price can move, the cap at the ceiling is no more than its
// break-even cap. It runs on prices.ts as committed, and the changed copies
// below prove each rule bites.

const withBand = (kind: keyof typeof PRICE_BANDS, band: PriceBand) => ({ ...PRICE_BANDS, [kind]: band });

describe("the bands", () => {
  test("M4j-5, K-04: the bands chosen: drafts 10 to 20 by 2, the check 1 to 1, and drafts without sources 1 to 2 by 1, and the test job has none", () => {
    expect(PRICE_BANDS).toEqual({
      check: { ceiling: 1, step: 1 },
      wording_draft: { ceiling: 20, step: 2 },
      argument_draft: { ceiling: 20, step: 2 },
      wording_sketch: { ceiling: 2, step: 1 },
      argument_sketch: { ceiling: 2, step: 1 },
    });
    expect(PRICE_BANDS).not.toHaveProperty("test");
    expect(PRICE_LIST.kinds.wording_draft.credits).toBe(10);
    expect(PRICE_LIST.kinds.wording_sketch.credits).toBe(1);
  });

  test("M4j-5, K-04: the bands as committed pass the guard", () => {
    expect(checkPriceBands(PACK_LIST.packs, PRICE_LIST, PRICE_BANDS)).toEqual([]);
  });

  test("M4j-5, K-04: a ceiling under its floor fails", () => {
    const problems = checkPriceBands(PACK_LIST.packs, PRICE_LIST, withBand("wording_draft", { ceiling: 8, step: 2 }));
    expect(problems).toEqual([expect.stringMatching(/^The kind wording_draft has a ceiling of 8 credits, which is under its floor of 10\.$/)]);
  });

  test("M4j-5, K-04: a step that doesn't divide the band fails, and so does a step under 1", () => {
    expect(checkPriceBands(PACK_LIST.packs, PRICE_LIST, withBand("argument_draft", { ceiling: 20, step: 3 }))).toEqual([expect.stringMatching(/^The kind argument_draft moves by 3 credits, which doesn't divide/)]);
    expect(checkPriceBands(PACK_LIST.packs, PRICE_LIST, withBand("argument_draft", { ceiling: 20, step: 0 }))).toEqual([expect.stringMatching(/^The kind argument_draft moves by 0 credits/)]);
  });

  test("M4j-5, K-04: a cap over its break-even at the ceiling fails for a kind whose price can move", () => {
    // The check's 9.5¢ cap at 1 credit grows to 19¢ at 2 credits, past the 18.1¢ that 2 credits bring in after the fee.
    const list = { ...PRICE_LIST, kinds: { ...PRICE_LIST.kinds, check: { ...PRICE_LIST.kinds.check } } };
    const problems = checkPriceBands(PACK_LIST.packs, list, withBand("check", { ceiling: 2, step: 1 }), { capAtCeiling: (kind, credits) => (kind === "check" ? 0.095 * credits : 0) });
    expect(problems).toEqual([expect.stringMatching(/^The kind check has a cost cap of .* at its ceiling of 2 credits, which is more than its break-even cap of/)]);
  });

  test("M4j-5, K-04: a floor under the multiplier at its estimate fails", () => {
    const list = { ...PRICE_LIST, kinds: { ...PRICE_LIST.kinds, wording_sketch: { ...PRICE_LIST.kinds.wording_sketch, measured: { ...PRICE_LIST.kinds.wording_sketch.measured, meanUsd: 0.05 } } } };
    expect(checkPriceBands(PACK_LIST.packs, list, PRICE_BANDS)).toEqual([expect.stringMatching(/^The kind wording_sketch's floor of 1 credit brings in less than 3 times/)]);
  });

  test("M4j-5, K-04: the check's price never moves: its ceiling is its floor", () => {
    expect(PRICE_BANDS.check.ceiling).toBe(PRICE_LIST.kinds.check.credits);
  });
});
