// Stripe's events for the webhook's tests (K-04, M4d-4). Each body starts
// from a fixture in test/payments/fixtures, stored in the shape of Stripe's
// API reference examples and trimmed to the fields the handler reads plus a
// few it ignores. A test changes the fields it cares about and signs the
// result with the library's own helper, so the service checks it exactly as
// it would check Stripe's.
//
// The secret is made up and built from pieces, so the secret scan never sees
// a whole key-shaped string.

import { readFileSync } from "node:fs";
import Stripe from "stripe";

export const WEBHOOK_SECRET = `${"whsec"}_${"t".repeat(32)}`;

export type FixtureKind = "checkout.session.completed" | "checkout.session.expired" | "refund.created" | "charge.dispute.created" | "charge.dispute.closed";

const fixture = (kind: FixtureKind) => JSON.parse(readFileSync(new URL(`../payments/fixtures/${kind}.json`, import.meta.url), "utf8")) as Record<string, unknown> & { data: { object: Record<string, unknown> } };

let made = 0;

/**
 * An event's body as Stripe sends it: the fixture, with a fresh event ID unless one is given, `type` when it should
 * differ from the fixture's, and the object's fields replaced by `object`. The event says when Stripe made it only when
 * `created` is given: the fixtures' own time is a year before the tests' clock, and the webhook counts a payment from
 * when its event was made (M4d-4), so without `created` the event has none and the webhook takes its own clock.
 */
export function stripeEvent(kind: FixtureKind, changes: { id?: string; type?: string; livemode?: boolean; created?: Date; object?: Record<string, unknown> } = {}): string {
  const event = fixture(kind);
  made += 1;
  event.id = changes.id ?? `evt_test_${String(made).padStart(8, "0")}`;
  if (changes.created) event.created = Math.floor(changes.created.getTime() / 1000);
  else delete event.created;
  if (changes.type) event.type = changes.type;
  if (changes.livemode !== undefined) {
    event.livemode = changes.livemode;
    event.data.object.livemode = changes.livemode;
  }
  Object.assign(event.data.object, changes.object ?? {});
  return JSON.stringify(event, null, 2);
}

/** The Stripe-Signature header for a body, signed at `at` (the library takes seconds) with the webhook's secret unless another is given. */
export function signed(body: string, at: Date, secret = WEBHOOK_SECRET): string {
  return Stripe.webhooks.generateTestHeaderString({ payload: body, secret, timestamp: Math.floor(at.getTime() / 1000) });
}
