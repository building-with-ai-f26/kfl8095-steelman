import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { MAX_CHECK_SOURCES } from "@steelman/shared";
import type { Summary } from "../server/src/ai/summary.ts";
import { PACK_LIST } from "../server/src/payments/packs.ts";
import { checkPriceList } from "../server/src/payments/pricing.ts";
import { CHECK, capProblems, checkFingerprint, evalResultProblems, resultFileName } from "../server/src/runner/check-model.ts";
import { PRICE_LIST, priceOf } from "../server/src/runner/prices.ts";
import { readGateway } from "../server/src/runner/settings.ts";

// The builder's decision of December 16, 2026: "Use Haiku for checks." (K-02,
// M4a-3, record 007). The evidence check, and the check that AI drafts run on
// the sources they cite, name Claude Haiku 5.5. The evaluation of that day is
// committed as its result file, and the check's measured cost comes from it,
// for a check that reads the most sources one credit covers. Naming the model
// sends nothing by itself: the service always uses the fake model, a runner
// uses OpenRouter only when AI_GATEWAY says so, which staging's ai_model_on
// does since December 17 and production's since December 21.

const APP = join(import.meta.dirname, "..");
const ROOT = join(APP, "..");
const HAIKU = "anthropic/claude-haiku-5.5";
/** The fingerprint summary.md named for Haiku in the run of December 16 (reports/ai-slice/2026-12-17T02-34-23-736Z). */
const RUN_FINGERPRINT = "check-e6c5b014f7161a0d";
const RESULT = join(APP, "evals", "results", `${RUN_FINGERPRINT}.json`);

const KEY = `sk-or-v1-${"0123456789abcdef".repeat(4)}`;

/** The committed result file, read as the summary it is. */
function result(): Summary & { fingerprints: Record<string, string>; context: { sentToModel: number; withContext: number } } {
  return JSON.parse(readFileSync(RESULT, "utf8"));
}

describe("the evidence check runs on Claude Haiku 5.5", () => {
  test("K-02, M4a-3: the check names Claude Haiku 5.5, and its result file is committed under the fingerprint the code computes", () => {
    expect(CHECK.model).toBe(HAIKU);
    expect(checkFingerprint(HAIKU)).toBe(RUN_FINGERPRINT);
    expect(resultFileName(CHECK.model)).toBe(`${RUN_FINGERPRINT}.json`);
    expect(CHECK.promptVersion).toBe(RUN_FINGERPRINT);
    expect(existsSync(RESULT)).toBe(true);
    expect(evalResultProblems(CHECK.model, readFileSync(RESULT, "utf8"))).toEqual([]);
    expect(capProblems(CHECK.model, PRICE_LIST.kinds.check.costCapUsd)).toEqual([]);
    // Every check the run sent carried a question and a side, and the result names Haiku's fingerprint.
    const file = result();
    expect(file.context.withContext).toBe(file.context.sentToModel);
    expect(file.fingerprints[HAIKU]).toBe(RUN_FINGERPRINT);
  });

  test("K-02, K-04: the check's measured cost comes from the result file, for a check of 10 sources on real pages, and is no longer an estimate", () => {
    const measured = PRICE_LIST.kinds.check.measured;
    expect(measured.source).toBe(`evals/results/${RUN_FINGERPRINT}.json`);
    expect(measured.estimate).toBe(false);

    // The run measured one source on each request. A check reads up to 10 for its 1 credit, so the list takes 10 of them,
    // from the real pages, which cost more than the invented hard pages.
    expect(MAX_CHECK_SOURCES).toBe(10);
    const real = result().sets.find((set) => set.set === "real")!;
    const haiku = real.models.find((one) => one.model === HAIKU)!;
    expect(haiku.cost.n).toBe(25);
    expect(haiku.cost.unknown).toBe(0);
    expect(measured.meanUsd).toBeGreaterThanOrEqual(MAX_CHECK_SOURCES * haiku.cost.meanUsd!);
    expect(measured.p95Usd).toBeGreaterThanOrEqual(MAX_CHECK_SOURCES * haiku.cost.p95Usd!);
    // A check that reads none of its sources is given back, so its share is at least the share of real sources not read.
    expect(measured.notChargedShare).toBeGreaterThanOrEqual(1 - real.read.read / real.read.sources);

    // The price and the cost cap stay as decided, and the guard accepts the measured figures.
    expect(PRICE_LIST.kinds.check).toMatchObject({ credits: 1, costCapUsd: 0.095, timeCapMinutes: 10 });
    expect(checkPriceList(PACK_LIST.packs, PRICE_LIST)).toEqual([]);
  });

  test("K-02: naming the model sends nothing by itself: locally and with AI_GATEWAY=fake the runner keeps the fake model, and staging's and production's Terraform turn ai_model_on on", () => {
    const estimate = priceOf("check").measured?.estimate === true;
    expect(readGateway({}, "local", CHECK.model, estimate)).toEqual({ ok: true, value: "fake" });
    expect(readGateway({ AI_GATEWAY: "fake" }, "staging", CHECK.model, estimate)).toEqual({ ok: true, value: "fake" });
    // A runner that is told to use OpenRouter with a key of the right shape now starts, which is what ai_model_on turns on.
    expect(readGateway({ AI_GATEWAY: "openrouter", OPENROUTER_API_KEY: KEY }, "staging", CHECK.model, estimate)).toEqual({ ok: true, value: "openrouter" });
    // The service runs jobs on the fake model only, whatever the check names.
    const service = readFileSync(join(APP, "server", "src", "main.ts"), "utf8");
    expect(service).toContain("fakeGateway()");
    expect(service).not.toContain("openrouter");
    for (const [root, on] of [["staging", "true"], ["production", "true"]] as const) {
      expect(readFileSync(join(ROOT, "infra", root, "main.tf"), "utf8"), root).toMatch(new RegExp(`^\\s*ai_model_on\\s*=\\s*${on}\\b`, "m"));
    }
  });
});
