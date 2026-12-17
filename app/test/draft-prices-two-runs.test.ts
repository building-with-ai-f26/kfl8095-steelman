import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import { draftEvalResultProblems, draftFingerprint, draftResultFileName, DRAFTS } from "../server/src/runner/draft-model.ts";
import { PRICE_LIST } from "../server/src/runner/prices.ts";

// The measured costs of the drafts with sources rest on both live runs of
// December 17 (K-03, K-04; record 007). The second run repeated four steelmen
// chosen because their side's draft wasn't posted, so it counts for the cost
// and not for the share of drafts not charged for.

type Counts = { drafts: number; posted: number; costsUsd: number[]; meanSearchFeeUsd: number };
const KINDS = ["wording_draft", "argument_draft"] as const;
/** The prompts each kind was measured with, before the search step's larger cap and a side's one rewrite changed both fingerprints (Dec 17). */
const MEASURED = { wording_draft: "wording-draft-300c03d7ced0821b", argument_draft: "argument-draft-bded194f173d4d65" } as const;
const textOf = (kind: (typeof KINDS)[number]) => readFileSync(join(import.meta.dirname, "..", "evals", "results", `${MEASURED[kind]}-live.json`), "utf8");
/** What the guard says of a kind's file: only that it lists the earlier fingerprint. */
const problemsOf = (kind: (typeof KINDS)[number]) => [`evals/results/${draftResultFileName(kind)} doesn't list the fingerprint ${draftFingerprint(kind)} for ${DRAFTS[kind].model}, so it comes from another prompt or model.`];
/** The one-sided tolerance factor for a 95th percentile with 95% confidence over 8, the number of different steelmen. */
const FACTOR = 3.187;

test("K-03, K-04: each kind's result file keeps the second run apart from the first, and still passes the guard", () => {
  for (const kind of KINDS) {
    expect(draftEvalResultProblems(kind, DRAFTS[kind].model, textOf(kind)), kind).toEqual(problemsOf(kind));
    const { live, liveRepeat } = (JSON.parse(textOf(kind)) as { models: { live: Counts; liveRepeat: Counts }[] }).models[0]!;
    expect([live.drafts, live.posted, liveRepeat.drafts, liveRepeat.posted], kind).toEqual(kind === "wording_draft" ? [8, 8, 4, 4] : [8, 4, 4, 1]);
    for (const run of [live, liveRepeat]) expect(run.meanSearchFeeUsd, kind).toBe(0.007);
  }
});

test("K-04: each kind's mean and cautious 95th percentile cover the 12 drafts of both runs, and its share not charged for comes from the first run alone", () => {
  for (const kind of KINDS) {
    const { live, liveRepeat } = (JSON.parse(textOf(kind)) as { models: { live: Counts; liveRepeat: Counts }[] }).models[0]!;
    const costs = [...live.costsUsd, ...liveRepeat.costsUsd];
    const mean = costs.reduce((sum, cost) => sum + cost, 0) / costs.length;
    const deviation = Math.sqrt(costs.reduce((sum, cost) => sum + (cost - mean) ** 2, 0) / (costs.length - 1));
    const measured = PRICE_LIST.kinds[kind].measured;
    expect(measured.meanUsd, kind).toBeGreaterThanOrEqual(mean);
    expect(measured.meanUsd, kind).toBeLessThan(mean + 0.0005);
    expect(measured.p95Usd, kind).toBeGreaterThanOrEqual(mean + FACTOR * deviation);
    expect(measured.p95Usd, kind).toBeLessThan(mean + FACTOR * deviation + 0.001);
    expect(measured.notChargedShare, kind).toBeGreaterThanOrEqual(1 - live.posted / live.drafts);
  }
});
