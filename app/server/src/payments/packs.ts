// The credit packs (M4d-2, K-04; plans/ai-buildout.md §7, "Packs"). Each
// pack is a one-time purchase on Stripe's page: what it sells for, in whole
// cents, and the credits it holds. The $25 pack holds about 5% more credits
// for each dollar than the $10 pack and the $50 pack about 10% more, and the
// cheapest credit sold, in the $50 pack, is just over the 10¢ floor.
//
// These numbers are placeholders. Phase 0's measured costs replace them
// before production, and the price guard (app/test/price-guard.test.ts)
// checks every change against the pricing rule. A pack's price changes only
// for new purchases: a purchase records what it paid and the credits it got.

export interface Pack {
  /** The pack's ID, which a purchase records. */
  id: string;
  /** What the pack sells for, in whole US cents. */
  cents: number;
  /** The credits the pack holds. */
  credits: number;
}

export const PACK_LIST = {
  version: "2026-12-11-placeholder",
  packs: [
    { id: "pack10", cents: 1000, credits: 90 },
    { id: "pack25", cents: 2500, credits: 235 },
    { id: "pack50", cents: 5000, credits: 495 },
  ],
} as const satisfies { version: string; packs: readonly Pack[] };

/** The pack with this ID, or nothing when no pack has it. */
export function packById(id: string): Pack | undefined {
  return PACK_LIST.packs.find((pack) => pack.id === id);
}
