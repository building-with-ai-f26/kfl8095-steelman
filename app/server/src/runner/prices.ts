// The price list (K-04, M4c-2; plans/ai-buildout.md §4, "Credits, step by
// step", and §7). For each kind of AI job: what it costs the person in
// credits, the most it may cost us in dollars, and how long it may run
// before the sweep calls it dead. A job records the list's version when it
// starts, so a later price change never changes what an old job cost.
//
// `test` is a job with a fake model that exists outside production only (M4c).
// Its numbers are placeholders. `check` is the evidence check (M4e-5): 1
// credit for up to 10 sources, a cost cap of 9.5¢, and a time cap of 10
// minutes. The builder chose 10¢ on Dec 12; 9.5¢ is the most the price guard
// allows while the cheapest credit sold brings in 9.55¢, and it still holds 10
// worst-case model calls on the cheapest model. Until record 007's
// evaluation run, its measured cost is §7's estimate for the cheapest model,
// marked as an estimate: the price guard accepts it, and the OpenRouter
// gateway doesn't start on it, so no real check runs on a guessed price.
//
// `wording_draft` is a row's AI draft (M4f-1) and `argument_draft` a side's
// (M4g-1). Both prices are the builder's of December 15 (ai-buildout.md §13,
// answer 25; M4f-6): 10 credits, a cost cap of 75¢, and a time cap of 20
// minutes, inside Cloud Tasks' 30, because each draft searches the web, opens
// pages, and checks them. The wording draft rose from 3 credits and 25¢, and
// the rise needs no 30 days' notice, because no one holds credits while
// payments are off everywhere. Their measured costs are the pricing analysis's
// estimates on Gemini 4 Hydrogen until the evaluation, so, as for the check,
// no real model is asked to write one on a guessed price (M4f-3).
//
// `wording_sketch` and `argument_sketch` are the drafts without sources
// (M4g-7, the builder's decision of December 15): 1 credit each, a cost cap
// of 9¢, and a time cap of 5 minutes. They read no source and search nothing,
// so their cost is one model call: the analysis's estimate on Gemini 4
// Hydrogen, about 1¢ and 2¢, until the evaluation.
//
// Each kind also carries its measured cost from an evaluation run (M4d-2;
// ai-buildout.md §9, "Cost"), which the price guard checks against the packs
// with the pricing rule (server/src/payments/pricing.ts). Only the test job
// may have no measured cost, since it runs a fake model.

/** What an evaluation run measured for a kind of job, in dollars per job. */
export interface MeasuredCost {
  /** The mean provider cost over all the kind's jobs, charged or not. */
  meanUsd: number;
  /** The 95th-percentile provider cost of one job, which the cost cap must reach. */
  p95Usd: number;
  /** The share of the kind's jobs that weren't charged for, from 0 up to but not including 1. */
  notChargedShare: number;
  /** The evaluation result file the numbers come from, or where the estimate comes from. */
  source: string;
  /** True while the numbers are an estimate that no evaluation run has measured yet. */
  estimate?: boolean;
}

export interface Price {
  /** What the person pays, in whole credits. */
  credits: number;
  /** The most the job may cost us, in dollars. */
  costCapUsd: number;
  /** How long the job may run, from its claim, before the sweep fails it. */
  timeCapMinutes: number;
  /** The kind's measured cost, or null for the test job alone. */
  measured: MeasuredCost | null;
}

/** Every kind but `test` must carry a measured cost. */
type PriceKinds<T> = { [K in keyof T]: K extends "test" ? Price : Price & { measured: MeasuredCost } };

const KINDS = {
  test: { credits: 1, costCapUsd: 0.01, timeCapMinutes: 2, measured: null },
  // §7's estimate for a check on the cheapest model is 0.25¢, and its worked example assumes 15% of jobs aren't
  // charged for. The 95th percentile is taken as twice the mean until the evaluation measures it.
  check: {
    credits: 1,
    costCapUsd: 0.095,
    timeCapMinutes: 10,
    measured: { meanUsd: 0.0025, p95Usd: 0.005, notChargedShare: 0.15, source: "plans/ai-buildout.md §7", estimate: true },
  },
  // The pricing analysis's figure for a draft that researches on Gemini 4 Hydrogen: 10.4¢ on average and 33.1¢ at its
  // worst case, with 15% of jobs not charged for (a draft that couldn't be written or matched the row gives its credits
  // back).
  wording_draft: {
    credits: 10,
    costCapUsd: 0.75,
    timeCapMinutes: 20,
    measured: { meanUsd: 0.104, p95Usd: 0.331, notChargedShare: 0.15, source: "plans/reviews/ai-pricing-2026-12-12.md", estimate: true },
  },
  // The analysis's figure for an argument draft on Gemini 4 Hydrogen: 14.0¢ on average and 35.6¢ at its worst case, with
  // 30% of jobs not charged for (a draft with no citation the check kept gives its credits back).
  argument_draft: {
    credits: 10,
    costCapUsd: 0.75,
    timeCapMinutes: 20,
    measured: { meanUsd: 0.14, p95Usd: 0.356, notChargedShare: 0.3, source: "plans/reviews/ai-pricing-2026-12-12.md", estimate: true },
  },
  // One call with the steelman's first wordings and no source: about 1¢, with 10% not charged for (a duplicate).
  wording_sketch: {
    credits: 1,
    costCapUsd: 0.09,
    timeCapMinutes: 5,
    measured: { meanUsd: 0.01, p95Usd: 0.02, notChargedShare: 0.1, source: "plans/build-plan.md, M4g-7", estimate: true },
  },
  // The same call writing a context too: about 2¢, with 20% not charged for (an argument the side already makes).
  argument_sketch: {
    credits: 1,
    costCapUsd: 0.09,
    timeCapMinutes: 5,
    measured: { meanUsd: 0.02, p95Usd: 0.04, notChargedShare: 0.2, source: "plans/build-plan.md, M4g-7", estimate: true },
  },
} as const;

export const PRICE_LIST = {
  version: "2026-12-15-wording-draft-ten-credits-and-drafts-without-sources",
  kinds: KINDS satisfies PriceKinds<typeof KINDS>,
} as const satisfies { version: string; kinds: Record<string, Price> };

export type JobKind = keyof typeof PRICE_LIST.kinds;

/** Whether a stored word names a kind on the list. */
export function isJobKind(kind: string): kind is JobKind {
  return Object.hasOwn(PRICE_LIST.kinds, kind);
}

/** A kind's price, its cost cap, and its time cap. */
export function priceOf(kind: JobKind): Price {
  return PRICE_LIST.kinds[kind];
}
