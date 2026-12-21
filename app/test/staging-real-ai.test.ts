import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { CHECK } from "../server/src/runner/check-model.ts";
import { DRAFTS, type DraftKind } from "../server/src/runner/draft-model.ts";
import { draftRoutes } from "../server/src/runner/openrouter-drafts.ts";
import { MODELS } from "../server/src/ai/model.ts";
import { priceOf } from "../server/src/runner/prices.ts";

// Real AI on staging (K-02, K-03, K-04; infra/README.md, "The fetcher and the OpenRouter key"). Staging's root turns
// ai_model_on on, and so does production's since December 21, with payments off there. Read from the Terraform as written: nothing here proves what Google
// holds, which the builder checks after the apply.

const root = (name: string) => readFileSync(join(import.meta.dirname, "..", "..", "infra", name, "main.tf"), "utf8");

describe("real AI on staging", () => {
  test("K-02, K-04: staging and production turn ai_model_on on, and production leaves payments off", () => {
    expect(root("staging").match(/^\s*ai_model_on\s*=.*$/gm)).toEqual([expect.stringMatching(/=\s*true\b/)]);
    expect(root("production").match(/^\s*ai_model_on\s*=.*$/gm)).toEqual([expect.stringMatching(/=\s*true\b/)]);
    expect(root("production")).toMatch(/^\s*payments_on\s*=\s*false\b/m);
  });

  test("K-02, K-03, K-04: every AI action names a priced model and has a measured cost, so the gateway sends each of them", () => {
    expect(MODELS.map((model) => model.id)).toContain(CHECK.model);
    expect(priceOf("check").measured?.estimate).toBe(false);
    const routes = draftRoutes(MODELS);
    for (const kind of Object.keys(DRAFTS) as DraftKind[]) {
      expect(routes[kind]?.model, kind).toBe(DRAFTS[kind].model);
      expect(priceOf(kind).measured?.estimate, kind).toBe(false);
    }
  });
});
