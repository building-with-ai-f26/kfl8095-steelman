// The pricing rule (M4d-2, K-04; plans/ai-buildout.md §7, "What a credit
// costs"). Three steps:
//
// 1. An action's loaded cost is every provider dollar spent on that kind of
//    job, charged or not, divided by the jobs that were charged, plus
//    OpenRouter's fee on the dollars we load onto its key.
// 2. A credit's net value is what a pack sold for, less Stripe's fee and an
//    allowance for refunds, disputes, and the tax service, divided by the
//    credits in the pack. The rule uses the cheapest credit sold.
// 3. The price holds when credits per action × the credit's net value is at
//    least the multiplier × the action's loaded cost.
//
// `checkPriceList` applies the rule to the packs and the runner's price list,
// and the price guard (app/test/price-guard.test.ts) runs it on the files as
// they are committed.

import type { Pack } from "./packs.ts";
import type { MeasuredCost, Price } from "../runner/prices.ts";

/** Stripe's published US card rate: 2.9% of a purchase. */
export const STRIPE_SHARE = 0.029;
/** Stripe's published US card rate: 30¢ a purchase. */
export const STRIPE_FIXED_CENTS = 30;
/** The allowance for refunds, disputes, and the tax service: 2% of sales. */
export const ALLOWANCE_SHARE = 0.02;
/** OpenRouter's fee on what we load onto the key: 5.5%. */
export const OPENROUTER_SHARE = 0.055;
/** What a credit must bring in, as a multiple of an action's loaded cost. */
export const MULTIPLIER = 3;
/** No credit sells for less than this, in cents. */
export const FLOOR_CENTS_PER_CREDIT = 10;
/** The pack the others' credits for each dollar are compared with. */
export const BASE_PACK = "pack10";
/** How many more credits for each dollar a pack holds than the base pack, as shares. */
export const BONUS_RANGES: Record<string, { min: number; max: number }> = {
  pack25: { min: 0.04, max: 0.06 },
  pack50: { min: 0.09, max: 0.11 },
};
/** The only kind that may go without a measured cost: the test job, which runs a fake model. */
export const UNMEASURED_KIND = "test";

/** What a pack charges for one credit, in cents. */
export function centsPerCredit(pack: Pack): number {
  return pack.cents / pack.credits;
}

/** Stripe's fee on one payment of `cents`, estimated from its published rate (2.9% and 30¢), in cents (M4d-8). */
export function stripeFeeCents(cents: number): number {
  return cents * STRIPE_SHARE + STRIPE_FIXED_CENTS;
}

/**
 * What one credit of a real purchase brought in, in cents: what was paid less Stripe's estimated fee, over its credits
 * (M4d-8). The 2% allowance isn't taken out, because the margin report lists the real refunds and disputes instead.
 */
export function purchaseNetCentsPerCredit(purchase: { cents: number; credits: number }): number {
  return (purchase.cents - stripeFeeCents(purchase.cents)) / purchase.credits;
}

/** What one credit in a pack brings in after Stripe's fee and the allowance, in dollars. */
export function creditNetValueUsd(pack: Pack): number {
  const netCents = pack.cents - (pack.cents * STRIPE_SHARE + STRIPE_FIXED_CENTS) - pack.cents * ALLOWANCE_SHARE;
  return netCents / pack.credits / 100;
}

/** The net value of the cheapest credit sold, across the packs, in dollars. */
export function cheapestCreditNetValueUsd(packs: readonly Pack[]): number {
  if (packs.length === 0) throw new Error("There are no packs to price a credit by.");
  return Math.min(...packs.map(creditNetValueUsd));
}

/**
 * An action's loaded cost, in dollars: the measured mean over all its jobs,
 * divided by the share that were charged, with OpenRouter's fee added.
 */
export function loadedCostUsd(measured: Pick<MeasuredCost, "meanUsd" | "notChargedShare">): number {
  const chargedShare = 1 - measured.notChargedShare;
  if (!(chargedShare > 0)) throw new Error("A kind with no charged jobs has no loaded cost.");
  return (measured.meanUsd * (1 + OPENROUTER_SHARE)) / chargedShare;
}

/**
 * The share of a kind's jobs that weren't charged for, for loadedCostUsd: `whole` jobs paid the whole price, and
 * `lessCredits` were paid by the drafts that cost less than their price because they were written without sources
 * (jobs.ts finishForLessIn). Those count as the part of today's price they paid, so a draft of 6 credits that cost 1 is
 * a sixth of a charged job, and its whole cost still counts.
 */
export function notChargedShareOf({ jobs, whole, lessCredits, price }: { jobs: number; whole: number; lessCredits: number; price: number }): number {
  return 1 - (whole + lessCredits / price) / jobs;
}

/** Whether an action's credits bring in at least the multiplier times its loaded cost. */
export function priceHolds(credits: number, creditNetUsd: number, loadedUsd: number): boolean {
  return credits * creditNetUsd >= MULTIPLIER * loadedUsd;
}

/**
 * The lowest list price for a credit, in whole cents rounded up, at which an
 * action costing one credit holds the multiplier, when the cheapest credit
 * sold brings in `netShare` of the list price. Never under the floor.
 */
export function lowestListPriceCents(loadedUsd: number, netShare: number): number {
  return Math.max(FLOOR_CENTS_PER_CREDIT, Math.ceil((MULTIPLIER * loadedUsd * 100) / netShare));
}

/** The whole credits a pack holds at a list price, in cents. */
export function creditsForListPrice(packCents: number, listCents: number): number {
  return Math.floor(packCents / listCents);
}

export interface PriceListToCheck {
  version: string;
  kinds: Readonly<Record<string, Price>>;
}

const dollars = (cents: number): string => `$${(cents / 100).toFixed(cents % 100 === 0 ? 0 : 2)}`;
const usd = (value: number): string => `$${value.toFixed(4)}`;
const percent = (share: number): string => `${(share * 100).toFixed(1)}%`;

/**
 * Every way the packs and the price list break the rule, each as one plain
 * sentence that names the pack or the kind. An empty list means they pass.
 */
export function checkPriceList(packs: readonly Pack[], priceList: PriceListToCheck): string[] {
  const problems: string[] = [];

  for (const pack of packs) {
    if (centsPerCredit(pack) < FLOOR_CENTS_PER_CREDIT) {
      problems.push(`The ${dollars(pack.cents)} pack sells a credit for ${centsPerCredit(pack).toFixed(2)}¢, which is under the ${FLOOR_CENTS_PER_CREDIT}¢ floor.`);
    }
  }

  const base = packs.find((pack) => pack.id === BASE_PACK);
  for (const [id, range] of Object.entries(BONUS_RANGES)) {
    const pack = packs.find((candidate) => candidate.id === id);
    if (!base || !pack) {
      problems.push(`The pack list has no ${id} or no ${BASE_PACK}, so the bonus of ${id} can't be checked.`);
      continue;
    }
    const bonus = pack.credits / pack.cents / (base.credits / base.cents) - 1;
    if (bonus < range.min || bonus > range.max) {
      problems.push(
        `The ${dollars(pack.cents)} pack holds ${percent(bonus)} more credits for each dollar than the ${dollars(base.cents)} pack, and it should hold ${Math.round(range.min * 100)}% to ${Math.round(range.max * 100)}% more.`,
      );
    }
  }

  if (packs.length === 0) {
    problems.push("The pack list has no packs, so no price can be checked.");
    return problems;
  }
  const netUsd = cheapestCreditNetValueUsd(packs);

  for (const [kind, price] of Object.entries(priceList.kinds)) {
    const bringsInUsd = price.credits * netUsd;
    if (price.costCapUsd > bringsInUsd) {
      problems.push(`The kind ${kind} has a cost cap of ${usd(price.costCapUsd)}, which is more than the ${usd(bringsInUsd)} its ${price.credits} credits bring in.`);
    }
    const measured = price.measured;
    if (measured === null) {
      if (kind !== UNMEASURED_KIND) problems.push(`The kind ${kind} has no measured cost, and only the ${UNMEASURED_KIND} job may go without one.`);
      continue;
    }
    if (!(measured.notChargedShare >= 0 && measured.notChargedShare < 1)) {
      problems.push(`The kind ${kind} has a share of jobs not charged for of ${measured.notChargedShare}, which must be at least 0 and under 1.`);
      continue;
    }
    const loadedUsd = loadedCostUsd(measured);
    if (!priceHolds(price.credits, netUsd, loadedUsd)) {
      problems.push(
        `The kind ${kind} brings in ${usd(bringsInUsd)} for its ${price.credits} credits, which is less than ${MULTIPLIER} times its loaded cost of ${usd(loadedUsd)}.`,
      );
    }
    if (price.costCapUsd < measured.p95Usd) {
      problems.push(`The kind ${kind} has a cost cap of ${usd(price.costCapUsd)}, which is below its measured 95th percentile of ${usd(measured.p95Usd)}.`);
    }
  }

  return problems;
}
