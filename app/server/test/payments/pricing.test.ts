// The pricing rule (M4d-2, K-04; plans/ai-buildout.md §7, "What a credit
// costs"). The worked example there takes a check's provider cost on three
// models, adds OpenRouter's fee and the jobs we don't charge for, multiplies
// by 3, and finds the lowest list price for a credit when the cheapest credit
// sold brings in 86% of it. These tests run the same numbers through the
// functions. The rule divides by the jobs that were charged, so "15% more"
// in the table is a not-charged share of 0.15 / 1.15; a share of 15% gives a
// little more, and the last two rows come out the same either way.

import { describe, expect, test } from "vitest";
import { PACK_LIST, packById, type Pack } from "../../src/payments/packs.ts";
import {
  FLOOR_CENTS_PER_CREDIT,
  MULTIPLIER,
  centsPerCredit,
  cheapestCreditNetValueUsd,
  creditNetValueUsd,
  creditsForListPrice,
  loadedCostUsd,
  lowestListPriceCents,
  priceHolds,
} from "../../src/payments/pricing.ts";

const TABLE = [
  { model: "Opus 5.5", providerUsd: 0.09, loadedCents: 10.9, timesThreeCents: 33, listCents: 39, creditsIn10: 25 },
  { model: "Sonnet 5.5", providerUsd: 0.05, loadedCents: 6.1, timesThreeCents: 18, listCents: 22, creditsIn10: 45 },
  { model: "Haiku 5.5", providerUsd: 0.0025, loadedCents: 0.3, timesThreeCents: 0.9, listCents: 10, creditsIn10: 100 },
];

/** The share of jobs not charged for at which dividing by charged jobs adds 15%. */
const FIFTEEN_PERCENT_MORE = 0.15 / 1.15;
const NET_SHARE = 0.86;

const pack = (id: string): Pack => packById(id) ?? expect.fail(`No pack ${id}`);

describe("the worked example of ai-buildout.md §7", () => {
  for (const row of TABLE) {
    test(`M4d-2, K-04: a check on ${row.model} comes out as the plan's table says`, () => {
      const loaded = loadedCostUsd({ meanUsd: row.providerUsd, notChargedShare: FIFTEEN_PERCENT_MORE });
      expect(loaded * 100).toBeCloseTo(row.loadedCents, 1);
      expect(MULTIPLIER * loaded * 100).toBeCloseTo(row.timesThreeCents, row.timesThreeCents < 1 ? 1 : 0);
      const list = lowestListPriceCents(loaded, NET_SHARE);
      expect(list).toBe(row.listCents);
      expect(creditsForListPrice(1000, list)).toBe(row.creditsIn10);
      // At that price one credit for a check holds the multiplier, and a cent less doesn't unless the floor set it.
      expect(priceHolds(1, (NET_SHARE * list) / 100, loaded)).toBe(true);
      if (list > FLOOR_CENTS_PER_CREDIT) expect(priceHolds(1, (NET_SHARE * (list - 1)) / 100, loaded)).toBe(false);
    });
  }

  test("M4d-2, K-04: dividing by the charged jobs when 15% aren't charged adds 17.6%, and the list prices stay 39¢, 22¢, and 10¢", () => {
    const loaded = TABLE.map((row) => loadedCostUsd({ meanUsd: row.providerUsd, notChargedShare: 0.15 }));
    expect(loaded.map((usd) => Math.round(usd * 1000) / 10)).toEqual([11.2, 6.2, 0.3]);
    expect(loaded.map((usd) => lowestListPriceCents(usd, NET_SHARE))).toEqual([39, 22, 10]);
  });

  test("M4d-2, K-04: the Haiku price before the floor is 2¢, and the floor raises it to 10¢", () => {
    const loaded = loadedCostUsd({ meanUsd: 0.0025, notChargedShare: FIFTEEN_PERCENT_MORE });
    expect(Math.ceil((MULTIPLIER * loaded * 100) / NET_SHARE)).toBe(2);
    expect(lowestListPriceCents(loaded, NET_SHARE)).toBe(FLOOR_CENTS_PER_CREDIT);
  });

  test("M4d-2, K-04: the cheapest credit in the committed packs brings in 86% of a $10 pack's credit", () => {
    expect(cheapestCreditNetValueUsd(PACK_LIST.packs) * 100 / centsPerCredit(pack("pack10"))).toBeCloseTo(NET_SHARE, 2);
  });
});

describe("the committed packs", () => {
  test("M4d-2, K-04: each pack's price per credit and net value per credit", () => {
    expect(centsPerCredit(pack("pack10"))).toBeCloseTo(11.111, 3);
    expect(centsPerCredit(pack("pack25"))).toBeCloseTo(10.638, 3);
    expect(centsPerCredit(pack("pack50"))).toBeCloseTo(10.101, 3);
    // $10 less 2.9% and 30¢ for Stripe and 2% for the allowance leaves $9.21, over 90 credits.
    expect(creditNetValueUsd(pack("pack10")) * 100).toBeCloseTo(10.233, 3);
    expect(creditNetValueUsd(pack("pack25")) * 100).toBeCloseTo(9.989, 3);
    expect(creditNetValueUsd(pack("pack50")) * 100).toBeCloseTo(9.545, 3);
    expect(cheapestCreditNetValueUsd(PACK_LIST.packs)).toBe(creditNetValueUsd(pack("pack50")));
  });

  test("M4d-2, K-04: a pack is found by its ID, and an unknown ID finds nothing", () => {
    expect(packById("pack25")).toMatchObject({ cents: 2500, credits: 235 });
    expect(packById("pack100")).toBeUndefined();
  });
});

describe("an action's loaded cost", () => {
  test("M4d-2, K-04: every provider dollar is divided by the charged jobs, and OpenRouter's 5.5% is added", () => {
    expect(loadedCostUsd({ meanUsd: 0.1, notChargedShare: 0 })).toBeCloseTo(0.1055, 6);
    expect(loadedCostUsd({ meanUsd: 0.1, notChargedShare: 0.5 })).toBeCloseTo(0.211, 6);
  });

  test("M4d-2, K-04: a kind with no charged jobs has no loaded cost to compare", () => {
    expect(() => loadedCostUsd({ meanUsd: 0.1, notChargedShare: 1 })).toThrow();
  });
});
