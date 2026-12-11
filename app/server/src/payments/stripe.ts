// Stripe (K-04, M4d-3; plans/ai-buildout.md §7, decision record 008). This
// is the one module that imports Stripe's library. It is one interface with
// two versions, as the model gateway is (runner/gateway.ts): the real one,
// built from the secret key, and a fake for tests that records what it was
// asked and never reads the network.
//
// What Stripe is told about a purchase: its cents, how many credits it buys
// (in the product's name on Stripe's page), the two addresses to come back
// to, and the purchase's own random ID, as the session's
// client_reference_id and as the request's idempotency key. Never a
// username, an email, or an account ID: Stripe's page asks for the email its
// receipt goes to.
//
// createCheckout answers and never throws, so the caller can leave the
// purchase started and say Stripe failed in one place.
//
// The webhook (M4d-4, payments/webhook.ts) checks each event here, with the
// library's constructEvent on the body's exact bytes, the webhook's secret,
// Stripe's default tolerance of 300 seconds (a tolerance of 0 would turn the
// age check off, so none is ever passed), and the app's clock as the time it
// arrived. The real version and the fake check signatures the same way, so a
// test that signs a body with the library's helper goes through the real
// check.

import Stripe from "stripe";

/** What the app asks Stripe for: a Checkout page for one purchase. */
export interface CheckoutRequest {
  /** The purchase's ID, the only thing about it that Stripe keeps. */
  purchase: string;
  cents: number;
  credits: number;
  /** Where Stripe's page sends the person after paying, and when they go back without paying. */
  successUrl: string;
  cancelUrl: string;
}

/** The session and its page's address, or a failure with a short reason, such as Stripe's error type. */
export type CheckoutAnswer = { status: "created"; session: string; url: string } | { status: "failed"; reason: string };

/** One of Stripe's events after its signature checked out: its ID, its type, whether it is live, and its object. */
export interface StripeEvent {
  id: string;
  type: string;
  livemode: boolean;
  object: Record<string, unknown>;
}

/**
 * An event whose signature checked out, or a refusal with the reason: no_secret, no_signature, signature_mismatch,
 * timestamp_outside_tolerance, or invalid_payload (signed, but not an event).
 */
export type CheckedEvent = { status: "verified"; event: StripeEvent } | { status: "refused"; reason: string };

/** The payment a charge belongs to, which may be none, or a failure with a short reason. */
export type ChargeAnswer = { status: "found"; payment: string | null } | { status: "failed"; reason: string };

export interface Payments {
  /** Whether the key takes test payments or live ones; an event of the other mode is refused. */
  readonly mode: "test" | "live";
  createCheckout(request: CheckoutRequest): Promise<CheckoutAnswer>;
  /** Checks a webhook delivery's signature on the body's exact bytes. `receivedAt` is the app's clock, in milliseconds. */
  verifyEvent(body: Uint8Array, signature: string | undefined, receivedAt: number): CheckedEvent;
  /** The payment (PaymentIntent) a charge belongs to, for a dispute that names only its charge. */
  paymentOfCharge(charge: string): Promise<ChargeAnswer>;
}

/** The library's message when a signature is older than the tolerance, which is how its error tells the two failures apart. */
const TOO_OLD = "Timestamp outside the tolerance zone";

/** Checks an event's signature with the library, and reads the event, or says why not. Never throws. */
function verifyWith(secret: string | undefined, body: Uint8Array, signature: string | undefined, receivedAt: number): CheckedEvent {
  if (!secret) return { status: "refused", reason: "no_secret" };
  if (!signature) return { status: "refused", reason: "no_signature" };
  let event: unknown;
  try {
    // The tolerance is left out, so the library's 300 seconds apply. The crypto provider is the library's default.
    event = Stripe.webhooks.constructEvent(body, signature, secret, undefined, undefined, receivedAt);
  } catch (error) {
    if (error instanceof Stripe.errors.StripeSignatureVerificationError) {
      return { status: "refused", reason: error.message.startsWith(TOO_OLD) ? "timestamp_outside_tolerance" : "signature_mismatch" };
    }
    return { status: "refused", reason: "invalid_payload" };
  }
  return readEvent(event);
}

/** The few fields the app reads from a checked event, or a refusal when it doesn't have the shape of one. */
function readEvent(value: unknown): CheckedEvent {
  if (typeof value !== "object" || value === null) return { status: "refused", reason: "invalid_payload" };
  const event = value as { id?: unknown; type?: unknown; livemode?: unknown; data?: { object?: unknown } };
  const object = event.data?.object;
  if (typeof event.id !== "string" || typeof event.type !== "string" || typeof object !== "object" || object === null) return { status: "refused", reason: "invalid_payload" };
  const fields = object as Record<string, unknown>;
  // The object's own mode, which Stripe's object pages document, and the event's when the object has none.
  const livemode = typeof fields.livemode === "boolean" ? fields.livemode : event.livemode === true;
  return { status: "verified", event: { id: event.id, type: event.type, livemode, object: fields } };
}

/** A key's mode, from its prefix: payments/settings.ts has already refused any key that is neither. */
const modeOfKey = (secretKey: string): "test" | "live" => (/^(?:sk|rk)_live_/.test(secretKey) ? "live" : "test");

/**
 * How the library is set up. The API version is pinned, so a newer library can't change what a request means without
 * a change here; it is the version 23.3.0 was built for. Telemetry, which sends Stripe the time each request took, is
 * off. A request waits at most 20 seconds, where the library's default is 80, and is tried again at most twice.
 */
export const STRIPE_CLIENT_SETTINGS = { apiVersion: "2026-11-18.endive", telemetry: false, timeout: 20_000, maxNetworkRetries: 2 } as const;

/** The Checkout session's parameters: one payment, with the price written into the request. */
function sessionParams(request: CheckoutRequest): Stripe.Checkout.SessionCreateParams {
  return {
    mode: "payment",
    line_items: [{ price_data: { currency: "usd", unit_amount: request.cents, product_data: { name: `${request.credits} Steelman AI credits` } }, quantity: 1 }],
    success_url: request.successUrl,
    cancel_url: request.cancelUrl,
    client_reference_id: request.purchase,
  };
}

/**
 * The real Stripe, from the secret key. `fetch` is for tests only: given, the library sends its requests to it instead
 * of the network, so a test reads the exact request and nothing leaves the process.
 */
export function stripePayments(secretKey: string, { fetch, webhookSecret }: { fetch?: typeof globalThis.fetch; webhookSecret?: string } = {}): Payments {
  const stripe = new Stripe(secretKey, { ...STRIPE_CLIENT_SETTINGS, ...(fetch ? { httpClient: Stripe.createFetchHttpClient(fetch) } : {}) });
  return {
    mode: modeOfKey(secretKey),
    verifyEvent: (body, signature, receivedAt) => verifyWith(webhookSecret, body, signature, receivedAt),
    async paymentOfCharge(charge) {
      try {
        const found = await stripe.v1.charges.retrieve(charge);
        const payment = found.payment_intent;
        return { status: "found", payment: typeof payment === "string" ? payment : (payment?.id ?? null) };
      } catch (error) {
        if (error instanceof Stripe.errors.StripeError) return { status: "failed", reason: error.rawType ?? error.type };
        return { status: "failed", reason: "unknown" };
      }
    },
    async createCheckout(request) {
      try {
        // The purchase's ID as the idempotency key: a request tried again makes one session, not two.
        const session = await stripe.v1.checkout.sessions.create(sessionParams(request), { idempotencyKey: request.purchase });
        if (!session.url) return { status: "failed", reason: "no_url" };
        return { status: "created", session: session.id, url: session.url };
      } catch (error) {
        // Only the error's type, never its message, which may quote what was sent.
        if (error instanceof Stripe.errors.StripeError) return { status: "failed", reason: error.rawType ?? error.type };
        return { status: "failed", reason: "unknown" };
      }
    },
  };
}

/** The fake, with every request it was asked, in order, and a switch that makes the next ones fail. */
export interface FakePayments extends Payments {
  readonly requests: CheckoutRequest[];
  /** The payment each charge belongs to, which a test fills in. A charge not here is one Stripe doesn't know. */
  readonly charges: Map<string, string>;
  /** Makes every request fail with this reason until it is called with null. */
  failWith(reason: string | null): void;
}

/**
 * A Stripe for tests and local runs: it answers a made-up session and address, numbered in order, and reads no network.
 * Given a webhook secret, it checks events signed with it exactly as the real one does; without one, it refuses them all.
 */
export function fakePayments({ webhookSecret, mode = "test" }: { webhookSecret?: string; mode?: "test" | "live" } = {}): FakePayments {
  const requests: CheckoutRequest[] = [];
  const charges = new Map<string, string>();
  let failing: string | null = null;
  return {
    mode,
    requests,
    charges,
    verifyEvent: (body, signature, receivedAt) => verifyWith(webhookSecret, body, signature, receivedAt),
    async paymentOfCharge(charge) {
      if (failing !== null) return { status: "failed", reason: failing };
      const payment = charges.get(charge);
      return payment === undefined ? { status: "failed", reason: "resource_missing" } : { status: "found", payment };
    },
    failWith(reason) {
      failing = reason;
    },
    async createCheckout(request) {
      requests.push({ ...request });
      if (failing !== null) return { status: "failed", reason: failing };
      const session = `cs_fake_${requests.length}`;
      return { status: "created", session, url: `https://checkout.stripe.test/pay/${session}` };
    },
  };
}
