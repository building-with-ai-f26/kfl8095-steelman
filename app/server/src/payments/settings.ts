// Stripe's two settings at startup (K-04, M4d-3; plans/ai-buildout.md §4,
// "Keys that were never set stop the start"). main.ts calls this after it has
// read APP_ENVIRONMENT, as it does the runner's checks (runner/settings.ts).
// It is a pure function over the settings, and each refusal is one plain
// sentence that names the setting and never holds any part of a key, because
// the sentence goes to the deploy's logs.
//
//   STRIPE_SECRET_KEY      a secret key or a restricted key, test or live:
//                          sk_test_, rk_test_, sk_live_, or rk_live_. Stripe's
//                          sandboxes use the same _test_ prefixes, and the
//                          organization keys (sk_org_) aren't for one account,
//                          so they are refused.
//   STRIPE_WEBHOOK_SECRET  the webhook's signing secret, whsec_ (M4d-4 uses it).
//
// Both unset means buying is off, and the service starts as it did before
// M4d. A live key runs only in production, and production takes only a live
// key, so a staging that was handed the live key can't take real money and
// production can't sell credits for test payments.

import { PLACEHOLDER } from "../runner/settings.ts";
import type { Checked, Environment } from "../runner/settings.ts";

/** Stripe's settings when buying is on, trimmed, with whether the key is for test payments or live ones. */
export interface PaymentSettings {
  secretKey: string;
  webhookSecret: string;
  mode: "test" | "live";
}

/** The four kinds of key, and at least 10 more characters that can go in a request header. */
const SECRET_KEY = /^(?:sk|rk)_(test|live)_[\x21-\x7e]{10,}$/;
const WEBHOOK_SECRET = /^whsec_[\x21-\x7e]{10,}$/;

/** A setting with spaces trimmed, or undefined when it is missing or empty. */
function given(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

/**
 * Reads STRIPE_SECRET_KEY and STRIPE_WEBHOOK_SECRET for the service. `environment` is what readEnvironment answered:
 * undefined only for a deployed service that didn't name one.
 */
export function readPaymentSettings(
  settings: { STRIPE_SECRET_KEY?: string | undefined; STRIPE_WEBHOOK_SECRET?: string | undefined },
  environment: Environment | undefined,
): Checked<PaymentSettings | undefined> {
  const secretKey = given(settings.STRIPE_SECRET_KEY);
  const webhookSecret = given(settings.STRIPE_WEBHOOK_SECRET);
  if (secretKey === undefined && webhookSecret === undefined) return { ok: true, value: undefined };
  if (secretKey === undefined || webhookSecret === undefined) {
    const set = secretKey === undefined ? "STRIPE_WEBHOOK_SECRET" : "STRIPE_SECRET_KEY";
    return { ok: false, sentence: `STRIPE_SECRET_KEY and STRIPE_WEBHOOK_SECRET must both be set or both be unset, but only ${set} is set, so the service doesn't start.` };
  }
  if (environment === undefined) {
    return { ok: false, sentence: "APP_ENVIRONMENT isn't set, and a deployed service with Stripe's settings needs it to say whether it runs in staging or production, so the service doesn't start." };
  }
  if (secretKey === PLACEHOLDER) return { ok: false, sentence: "STRIPE_SECRET_KEY still holds the placeholder that Terraform writes, so the service doesn't start." };
  if (webhookSecret === PLACEHOLDER) return { ok: false, sentence: "STRIPE_WEBHOOK_SECRET still holds the placeholder that Terraform writes, so the service doesn't start." };
  const shape = SECRET_KEY.exec(secretKey);
  if (!shape) {
    return { ok: false, sentence: "STRIPE_SECRET_KEY doesn't look like a Stripe secret key, which starts with sk_test_, rk_test_, sk_live_, or rk_live_, so the service doesn't start." };
  }
  if (!WEBHOOK_SECRET.test(webhookSecret)) {
    return { ok: false, sentence: "STRIPE_WEBHOOK_SECRET doesn't look like a Stripe webhook secret, which starts with whsec_, so the service doesn't start." };
  }
  const mode = shape[1] as "test" | "live";
  if (mode === "live" && environment !== "production") {
    return { ok: false, sentence: "STRIPE_SECRET_KEY is a live key, and only production takes live payments, so the service doesn't start." };
  }
  if (mode === "test" && environment === "production") {
    return { ok: false, sentence: "STRIPE_SECRET_KEY is a test key, and production takes only live payments, so the service doesn't start." };
  }
  return { ok: true, value: { secretKey, webhookSecret, mode } };
}
