import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";

// The order production's AI and payments turn on in (K-02, K-04; the audit of December 16; infra/README.md). The
// service used to get the queue's settings from the first apply, whatever the switches said. In production that would
// have let a person start a job that no runner runs, and, with payments_on on, buy credits with nothing to spend them
// on. Read from the Terraform as written: nothing here proves what Google holds.

const ROOT = join(import.meta.dirname, "..", "..");
const MODULE = readFileSync(join(ROOT, "infra/modules/steelman/main.tf"), "utf8");
const VARIABLES = readFileSync(join(ROOT, "infra/modules/steelman/variables.tf"), "utf8");
const QUEUE_SETTINGS = ["AI_QUEUE", "AI_RUNNER_URL", "AI_TASKS_ACCOUNT"];

describe("production's AI and payments switches", () => {
  test("K-02: production's service gets the AI queue's three settings only when ai_model_on is on, and staging's always does", () => {
    const start = MODULE.search(/^\s*queue_env\s*=\s*var\.environment != "production" \|\| var\.ai_model_on \? \{$/m);
    const end = MODULE.indexOf("} : {}", start);
    expect(start, "No queue_env switch").toBeGreaterThan(0);

    for (const name of QUEUE_SETTINGS) {
      const places = [...MODULE.matchAll(new RegExp(`^\\s*${name}\\s*=`, "gm"))].map((match) => match.index);
      expect(places, name).toHaveLength(1);
      expect(places[0], name).toBeGreaterThan(start);
      expect(places[0], name).toBeLessThan(end);
    }
    expect(MODULE).toMatch(/^\s*local\.queue_env,$/m);
  });

  test("K-04: Terraform refuses payments_on without ai_model_on in production, and says what to do", () => {
    const payments = /variable "payments_on" \{[\s\S]*?\n\}/.exec(VARIABLES)?.[0] ?? expect.fail("No payments_on");

    expect(payments).toMatch(/condition\s*=\s*!var\.payments_on \|\| var\.ai_model_on \|\| var\.environment != "production"$/m);
    expect(payments).toMatch(/error_message\s*=\s*"[^"]*ai_model_on[^"]*"/);
  });
});
