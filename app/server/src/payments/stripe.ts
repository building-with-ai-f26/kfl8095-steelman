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

export interface Payments {
  createCheckout(request: CheckoutRequest): Promise<CheckoutAnswer>;
}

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
export function stripePayments(secretKey: string, { fetch }: { fetch?: typeof globalThis.fetch } = {}): Payments {
  const stripe = new Stripe(secretKey, { ...STRIPE_CLIENT_SETTINGS, ...(fetch ? { httpClient: Stripe.createFetchHttpClient(fetch) } : {}) });
  return {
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
  /** Makes every request fail with this reason until it is called with null. */
  failWith(reason: string | null): void;
}

/** A Stripe for tests and local runs: it answers a made-up session and address, numbered in order, and reads no network. */
export function fakePayments(): FakePayments {
  const requests: CheckoutRequest[] = [];
  let failing: string | null = null;
  return {
    requests,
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
