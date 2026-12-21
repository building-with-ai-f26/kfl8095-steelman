import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { CHECK } from "../server/src/runner/check-model.ts";
import { priceOf } from "../server/src/runner/prices.ts";
import { PLACEHOLDER, readGateway } from "../server/src/runner/settings.ts";

// Real AI in production (K-02, K-03, K-04; the builder on December 21: "Okay let's deploy the AI material to prod.";
// plans/production-release.md). Production's root turns ai_model_on on and leaves live payments off, which
// infra/README.md turns on only once a check has finished there. The runner's own start checks are what stop a release
// on a fake gateway or a key that isn't one. Read from the Terraform as written: nothing here proves what Google holds.

const ROOT = join(import.meta.dirname, "..", "..");
const PRODUCTION = readFileSync(join(ROOT, "infra/production/main.tf"), "utf8");
const MODULE = readFileSync(join(ROOT, "infra/modules/steelman/main.tf"), "utf8");

describe("real AI in production", () => {
  test("K-02, K-04: production turns ai_model_on on once, and leaves live payments off", () => {
    expect(PRODUCTION.match(/^\s*ai_model_on\s*=.*$/gm)).toEqual([expect.stringMatching(/=\s*true\b/)]);
    expect(PRODUCTION.match(/^\s*payments_on\s*=.*$/gm)).toEqual([expect.stringMatching(/=\s*false\b/)]);
  });

  test("K-02: production's runner refuses the fake gateway, a missing key, the placeholder, and a key of another shape", () => {
    const start = (settings: { AI_GATEWAY?: string; OPENROUTER_API_KEY?: string }) => readGateway(settings, "production", CHECK.model, priceOf("check").measured?.estimate === true);

    expect(start({ AI_GATEWAY: "fake" }).ok).toBe(false);
    expect(start({ AI_GATEWAY: "openrouter" }).ok).toBe(false);
    expect(start({ AI_GATEWAY: "openrouter", OPENROUTER_API_KEY: PLACEHOLDER }).ok).toBe(false);
    expect(start({ AI_GATEWAY: "openrouter", OPENROUTER_API_KEY: "not-an-openrouter-key-at-all" }).ok).toBe(false);
    expect(start({ AI_GATEWAY: "openrouter", OPENROUTER_API_KEY: `sk-or-v1-${"0123456789abcdef".repeat(4)}` })).toEqual({ ok: true, value: "openrouter" });
  });

  test("K-02: Terraform leaves the runner's and the fetcher's image and start command to the deploys, so the release must set them", () => {
    for (const name of ["runner", "fetcher"]) {
      const block = new RegExp(`resource "google_cloud_run_v2_service" "${name}" \\{[\\s\\S]*?\\n\\}`).exec(MODULE)?.[0] ?? expect.fail(`No ${name}`);
      expect(block, name).toMatch(/ignore_changes = \[template\[0\]\.containers\[0\]\.image, template\[0\]\.containers\[0\]\.command, template\[0\]\.containers\[0\]\.args,/);
    }
  });
});
