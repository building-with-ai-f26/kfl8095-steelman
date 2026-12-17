import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import { KEY_ALERT_MESSAGES } from "../server/src/runner/openrouter-failures.ts";

// The builder's email when OpenRouter's key fails (K-02, K-04; infra/README.md). Read from the Terraform as written:
// nothing here proves what Google sends.

const MODULE = readFileSync(join(import.meta.dirname, "..", "..", "infra", "modules", "steelman", "main.tf"), "utf8");

test("K-02, K-04: each line about the key has an alert, which emails at most once a day, and every other alert keeps its 5 minutes", () => {
  const alerts = /ai_log_alerts = \{([\s\S]*?)\n {2}\}/.exec(MODULE)?.[1] ?? expect.fail("No ai_log_alerts");
  const periods = /ai_log_periods = \{([\s\S]*?)\n {2}\}/.exec(MODULE)?.[1] ?? expect.fail("No ai_log_periods");
  const events = Object.keys(KEY_ALERT_MESSAGES);

  expect(events).toEqual(["ai_key_refused", "ai_key_out_of_money"]);
  for (const event of events) {
    expect(alerts).toMatch(new RegExp(`^\\s*${event}\\s*=\\s*"`, "m"));
    expect(periods).toMatch(new RegExp(`^\\s*${event}\\s*=\\s*"86400s"`, "m"));
  }
  expect(periods.match(/=/g)).toHaveLength(events.length);
  expect(MODULE).toMatch(/period\s*=\s*lookup\(local\.ai_log_periods, each\.key, "300s"\)/);
});
