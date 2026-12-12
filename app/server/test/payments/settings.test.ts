// Stripe's two settings at startup (K-04, M4d-3; plans/ai-buildout.md §4,
// "Keys that were never set stop the start"). Each case of the pure check runs
// here with no process; payments-process.test.ts runs the service's entry file
// for the refusals. Each refusal is one plain sentence that never holds any
// part of a key. The keys here are made up, and each is built from pieces so
// that the secret scan never sees a whole key-shaped string.

import { describe, expect, test } from "vitest";
import { readPaymentSettings } from "../../src/payments/settings.ts";

const made = (prefix: string) => `${prefix}${"x".repeat(24)}`;
const TEST_KEY = made("sk_" + "test_");
const RESTRICTED_TEST_KEY = made("rk_" + "test_");
const LIVE_KEY = made("sk_" + "live_");
const RESTRICTED_LIVE_KEY = made("rk_" + "live_");
const WEBHOOK = made("whsec_");

const SENTENCES = {
  oneOnly: (name: string) => `STRIPE_SECRET_KEY and STRIPE_WEBHOOK_SECRET must both be set or both be unset, but only ${name} is set, so the service doesn't start.`,
  placeholder: (name: string) => `${name} still holds the placeholder that Terraform writes, so the service doesn't start.`,
  keyShape: "STRIPE_SECRET_KEY doesn't look like a Stripe secret key, which starts with sk_test_, rk_test_, sk_live_, or rk_live_, so the service doesn't start.",
  webhookShape: "STRIPE_WEBHOOK_SECRET doesn't look like a Stripe webhook secret, which starts with whsec_, so the service doesn't start.",
  noEnvironment: "APP_ENVIRONMENT isn't set, and a deployed service with Stripe's settings needs it to say whether it runs in staging or production, so the service doesn't start.",
  liveOutside: "STRIPE_SECRET_KEY is a live key, and only production takes live payments, so the service doesn't start.",
  testInProduction: "STRIPE_SECRET_KEY is a test key, and production takes only live payments, so the service doesn't start.",
};

function refusal(settings: { STRIPE_SECRET_KEY?: string; STRIPE_WEBHOOK_SECRET?: string }, environment: "local" | "staging" | "production" | undefined): string {
  const answer = readPaymentSettings(settings, environment);
  if (answer.ok) throw new Error("It was taken");
  for (const value of Object.values(settings)) if (value && value.length > 12) expect(answer.sentence).not.toContain(value.slice(-12));
  return answer.sentence;
}

describe("Stripe's settings", () => {
  test("M4d-3, K-04: neither set, or both empty, means buying is off and the service starts", () => {
    for (const environment of ["local", "staging", "production", undefined] as const) {
      expect(readPaymentSettings({}, environment)).toEqual({ ok: true, value: undefined });
      expect(readPaymentSettings({ STRIPE_SECRET_KEY: "", STRIPE_WEBHOOK_SECRET: " " }, environment)).toEqual({ ok: true, value: undefined });
    }
  });

  test("M4d-3, K-04: one without the other is refused, naming the one that is set", () => {
    expect(refusal({ STRIPE_SECRET_KEY: TEST_KEY }, "staging")).toBe(SENTENCES.oneOnly("STRIPE_SECRET_KEY"));
    expect(refusal({ STRIPE_WEBHOOK_SECRET: WEBHOOK }, "staging")).toBe(SENTENCES.oneOnly("STRIPE_WEBHOOK_SECRET"));
  });

  test("M4d-3, K-04: Terraform's placeholder is refused in either setting", () => {
    expect(refusal({ STRIPE_SECRET_KEY: "not-set-yet", STRIPE_WEBHOOK_SECRET: WEBHOOK }, "staging")).toBe(SENTENCES.placeholder("STRIPE_SECRET_KEY"));
    expect(refusal({ STRIPE_SECRET_KEY: TEST_KEY, STRIPE_WEBHOOK_SECRET: "not-set-yet" }, "staging")).toBe(SENTENCES.placeholder("STRIPE_WEBHOOK_SECRET"));
  });

  test("M4d-3, K-04: a key or a webhook secret of the wrong shape is refused, and the sentence holds no part of it", () => {
    for (const key of [made("pk_" + "test_"), made("sk_" + "org_test_"), made("sk-" + "test-"), "sk_" + "test_", made("whsec_"), "a-secret-value-of-the-wrong-shape"]) {
      expect(refusal({ STRIPE_SECRET_KEY: key, STRIPE_WEBHOOK_SECRET: WEBHOOK }, "staging"), key).toBe(SENTENCES.keyShape);
    }
    for (const secret of [TEST_KEY, "whsec_", "a-webhook-secret-of-the-wrong-shape"]) {
      expect(refusal({ STRIPE_SECRET_KEY: TEST_KEY, STRIPE_WEBHOOK_SECRET: secret }, "staging"), secret).toBe(SENTENCES.webhookShape);
    }
  });

  test("M4d-3, K-04: a deployed service with both settings and no APP_ENVIRONMENT is refused", () => {
    expect(refusal({ STRIPE_SECRET_KEY: TEST_KEY, STRIPE_WEBHOOK_SECRET: WEBHOOK }, undefined)).toBe(SENTENCES.noEnvironment);
  });

  test("M4d-3, K-04: a live key is refused outside production, and a test key in production", () => {
    for (const environment of ["local", "staging"] as const) {
      for (const key of [LIVE_KEY, RESTRICTED_LIVE_KEY]) expect(refusal({ STRIPE_SECRET_KEY: key, STRIPE_WEBHOOK_SECRET: WEBHOOK }, environment)).toBe(SENTENCES.liveOutside);
    }
    for (const key of [TEST_KEY, RESTRICTED_TEST_KEY]) expect(refusal({ STRIPE_SECRET_KEY: key, STRIPE_WEBHOOK_SECRET: WEBHOOK }, "production")).toBe(SENTENCES.testInProduction);
  });

  test("M4d-3, K-04: a test key outside production and a live key in production are taken, trimmed, with their mode", () => {
    expect(readPaymentSettings({ STRIPE_SECRET_KEY: ` ${RESTRICTED_TEST_KEY}\n`, STRIPE_WEBHOOK_SECRET: `${WEBHOOK}\n` }, "staging")).toEqual({
      ok: true,
      value: { secretKey: RESTRICTED_TEST_KEY, webhookSecret: WEBHOOK, mode: "test" },
    });
    expect(readPaymentSettings({ STRIPE_SECRET_KEY: TEST_KEY, STRIPE_WEBHOOK_SECRET: WEBHOOK }, "local")).toEqual({ ok: true, value: { secretKey: TEST_KEY, webhookSecret: WEBHOOK, mode: "test" } });
    expect(readPaymentSettings({ STRIPE_SECRET_KEY: LIVE_KEY, STRIPE_WEBHOOK_SECRET: WEBHOOK }, "production")).toEqual({ ok: true, value: { secretKey: LIVE_KEY, webhookSecret: WEBHOOK, mode: "live" } });
  });
});
