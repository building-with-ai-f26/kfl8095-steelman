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
// worst-case model calls on the cheapest model. Its measured cost comes from
// record 007's evaluation of December 16, 2026, on Claude Haiku 5.5
// (evals/results/check-e6c5b014f7161a0d.json), so it is no longer an
// estimate, and the OpenRouter gateway may start on it once AI_GATEWAY says
// openrouter.
//
// `wording_draft` is a row's AI draft (M4f-1) and `argument_draft` a side's
// (M4g-1). Both prices are the builder's of December 17 (ai-buildout.md §13,
// answer 25): 6 credits, down from the 10 of December 15. A fall needs no
// notice. The cost cap is 54¢, down from 75¢: the most the bands' guard allows
// at 6 credits, which bring in 54.3¢ after OpenRouter's fee, and more than the
// worst case of about 52¢ for a side's draft that is rewritten once. The time
// cap is 20 minutes, inside Cloud Tasks' 30, because each draft searches the
// web, opens pages, and checks them. Their measured costs come from the run of
// December 17, which ran 8 whole drafts of each kind with a live search on
// Gemini 4 Hydrogen (scripts/ai-live-drafts.ts; record 007), so the gateway
// may send them once real AI is on.
//
// `wording_sketch` and `argument_sketch` are the drafts without sources
// (M4g-7, the builder's decision of December 15): 1 credit each, a cost cap
// of 9¢, and a time cap of 5 minutes. They read no source and search nothing,
// so their cost is one model call, which the evaluation of December 16 measured
// on Gemini 4 Hydrogen (record 007).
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
  // The evaluation of December 16, 2026 (record 007) sent one source on each request. On the 25 real pages it read,
  // Claude Haiku 5.5 cost a mean of 0.126¢ a source and 0.233¢ at the 95th percentile, as OpenRouter reported. The
  // invented hard pages cost less, so they are left out. One credit covers a check of up to 10 sources, and the list
  // assumes every check reads all 10: the mean is 10 times a source's mean, and the 95th percentile is 10 times a
  // source's 95th percentile, which is more than the 95th percentile of a sum of 10. Most wordings cite fewer, so the
  // real cost of a check should be lower. A check that reads none of its sources is given back. The run left 6 of 31
  // real sources unread, about 19%, so 20% of checks are taken as not charged for, and the mean is still that of a
  // check that read all 10, which overstates what the uncharged ones cost. The weekly margin report and the reprice
  // use the jobs' recorded costs, not these figures.
  check: {
    credits: 1,
    costCapUsd: 0.095,
    timeCapMinutes: 10,
    measured: { meanUsd: 0.0126, p95Usd: 0.0234, notChargedShare: 0.2, source: "evals/results/check-e6c5b014f7161a0d.json", estimate: false },
  },
  // Two live runs on December 17, 2026 (8 drafts on 8 steelmen, then 4 of those steelmen again) cost 4.05¢ a draft on
  // average and 5.29¢ at most. The key was charged exactly what OpenRouter reported, the search's fee of 0.7¢ included.
  // The dearest of 12 isn't a 95th percentile, so this is a bound that 95% of drafts fall under with 95% confidence, if
  // costs are spread normally: the mean and 3.187 standard deviations, the factor for 8 drafts, because there were only
  // 8 steelmen. They were small and invented, so a long one can cost more. Every draft was posted, which can't show a
  // share of failures this small, so the analysis's 15% stays as the cautious figure.
  wording_draft: {
    credits: 6,
    costCapUsd: 0.54,
    timeCapMinutes: 20,
    measured: { meanUsd: 0.0405, p95Usd: 0.0695, notChargedShare: 0.15, source: "evals/results/wording-draft-300c03d7ced0821b-live.json", estimate: false },
  },
  // The same runs' 12 drafts for a side cost 4.89¢ on average and 6.05¢ at most, and the 95th percentile is the same
  // kind of bound. In the first run 4 of 8 kept no citation, so their credits would have come back: 50%. The second run
  // isn't counted in that share, because its 4 steelmen were chosen for having failed.
  // Both runs came before the one rewrite of a side's draft (argument-draft.ts). It adds about 2¢ to a draft that would
  // otherwise fail, by estimate, so the next live run measures this kind again.
  argument_draft: {
    credits: 6,
    costCapUsd: 0.54,
    timeCapMinutes: 20,
    measured: { meanUsd: 0.0489, p95Usd: 0.073, notChargedShare: 0.5, source: "evals/results/argument-draft-bded194f173d4d65-live.json", estimate: false },
  },
  // One call with the steelman's first wordings and no source. On 10 small invented steelmen it cost 0.62¢ on average
  // and 0.73¢ at the 95th percentile, rounded up here. A long steelman costs more to read: the most a draft is sent,
  // about 30,000 characters, adds about 1¢. That 10% aren't charged for (a duplicate) is still an assumption.
  wording_sketch: {
    credits: 1,
    costCapUsd: 0.09,
    timeCapMinutes: 5,
    measured: { meanUsd: 0.0062, p95Usd: 0.0074, notChargedShare: 0.1, source: "evals/results/wording-sketch-e2a3ed2b9a49c465.json", estimate: false },
  },
  // The same call writing a context too. Two runs of 10 invented sides cost 0.94¢ and 0.90¢ on average, and 1.04¢ and
  // 1.06¢ at the 95th percentile, and the higher of each is used. The result file is the second run's, on the cases
  // against. That 20% aren't charged for (an argument the side already makes) is still an assumption.
  argument_sketch: {
    credits: 1,
    costCapUsd: 0.09,
    timeCapMinutes: 5,
    measured: { meanUsd: 0.0094, p95Usd: 0.0107, notChargedShare: 0.2, source: "evals/results/argument-sketch-3265274599e32412.json", estimate: false },
  },
} as const;

export const PRICE_LIST = {
  version: "2026-12-17-wording-draft-and-argument-draft-six-credits",
  kinds: KINDS satisfies PriceKinds<typeof KINDS>,
} as const satisfies { version: string; kinds: Record<string, Price> };

export type JobKind = keyof typeof PRICE_LIST.kinds;

/**
 * Each kind's band (K-04, M4j-5; plans/build-plan.md, M4j, "The bands"): its floor is its price on the list above, and
 * the weekly reprice (payments/reprice.ts) moves it by one step at a time, never under the floor or over the ceiling.
 * Both researched drafts run from 6 to 20 credits by 2. The evidence check's ceiling is its floor, because 1 credit is
 * one check of up to 10 sources (ai-buildout.md §13, answers 5 and 27), so its price never moves. The drafts without
 * sources run from 1 to 2 credits by 1 (M4g-7). The test job has no band. The price guard checks each band
 * (current-price.ts, checkPriceBands).
 */
export interface PriceBand {
  /** The most credits the kind may cost. */
  ceiling: number;
  /** How many credits one reprice moves the price by. */
  step: number;
}

export type BandedKind = Exclude<JobKind, "test">;

export const PRICE_BANDS: Readonly<Record<BandedKind, PriceBand>> = {
  check: { ceiling: 1, step: 1 },
  wording_draft: { ceiling: 20, step: 2 },
  argument_draft: { ceiling: 20, step: 2 },
  wording_sketch: { ceiling: 2, step: 1 },
  argument_sketch: { ceiling: 2, step: 1 },
};

/** Whether a kind has a band, which every kind but the test job has. */
export function hasBand(kind: JobKind): kind is BandedKind {
  return Object.hasOwn(PRICE_BANDS, kind);
}

/** Whether a stored word names a kind on the list. */
export function isJobKind(kind: string): kind is JobKind {
  return Object.hasOwn(PRICE_LIST.kinds, kind);
}

/** A kind's price, its cost cap, and its time cap. */
export function priceOf(kind: JobKind): Price {
  return PRICE_LIST.kinds[kind];
}
