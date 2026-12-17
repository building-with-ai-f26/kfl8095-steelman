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
// A refund (M4d-6, payments/refunds.ts) names the purchase's payment and
// the cents, and carries the app's refund row's ID as the request's
// idempotency key and as the refund's own metadata at Stripe, so the webhook
// and a later look can match it. Nothing about the person. Stripe refuses a
// refund larger than what is still unrefunded on the payment, so a refund is
// never more than was paid. A refund Stripe answered with a refusal (a 4xx
// other than 409 or 429) made nothing, and its credits can come back. Any
// other failure (no answer, a timeout, 409, 429, or 5xx) leaves it unknown
// whether Stripe made it, so it is answered "unanswered" and the caller
// looks again later before giving anything back.
//
// The webhook (M4d-4, payments/webhook.ts) checks each event here, with the
// library's constructEvent on the body's exact bytes, the webhook's secret,
// Stripe's default tolerance of 300 seconds (a tolerance of 0 would turn the
// age check off, so none is ever passed), and the app's clock as the time it
// arrived. The real version and the fake check signatures the same way, so a
// test that signs a body with the library's helper goes through the real
// check.

import Stripe from "stripe";
import { REFUND_METADATA_KEY } from "./webhook.ts";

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

/**
 * One of Stripe's events after its signature checked out: its ID, its type, whether it is live, when Stripe made it
 * (in seconds, as Stripe's `created` gives it, or null when the event has none), and its object.
 */
export interface StripeEvent {
  id: string;
  type: string;
  livemode: boolean;
  created: number | null;
  object: Record<string, unknown>;
}

/**
 * An event whose signature checked out, or a refusal with the reason: no_secret, no_signature, signature_mismatch,
 * timestamp_outside_tolerance, or invalid_payload (signed, but not an event).
 */
export type CheckedEvent = { status: "verified"; event: StripeEvent } | { status: "refused"; reason: string };

/** The payment a charge belongs to, which may be none, or a failure with a short reason. */
export type ChargeAnswer = { status: "found"; payment: string | null } | { status: "failed"; reason: string };

/** A refund of a purchase's payment: the app's refund row, the payment (PaymentIntent), and the cents. */
export interface RefundRequest {
  refund: string;
  payment: string;
  cents: number;
}

/**
 * The refund Stripe made; or Stripe's refusal, after which no refund exists for the row; or no answer that can be
 * trusted, after which one may exist.
 */
export type RefundAnswer = { status: "sent"; stripeRefund: string } | { status: "failed"; reason: string } | { status: "unanswered"; reason: string };

/** The refund at Stripe whose metadata names the row, with its status at Stripe; none; or a failure to look. */
export type FoundRefund = { status: "found"; stripeRefund: string; state: string } | { status: "none" } | { status: "failed"; reason: string };

/** The charge that paid a session: when, the cents sent back so far, and whether its bank has disputed it. */
export interface FoundCharge {
  paidAt: Date;
  refundedCents: number;
  disputed: boolean;
}

/**
 * What Stripe holds for a Checkout session, in the fields its events carry, with its charge once it is paid; or a
 * failure with a short reason.
 */
export type FoundCheckout = { status: "found"; session: Record<string, unknown>; charge: FoundCharge | null } | { status: "failed"; reason: string };

export interface Payments {
  /** Whether the key takes test payments or live ones; an event of the other mode is refused. */
  readonly mode: "test" | "live";
  createCheckout(request: CheckoutRequest): Promise<CheckoutAnswer>;
  /**
   * Reads a Checkout session as it stands now, for a purchase whose webhook hasn't come (recover.ts). Never throws. One
   * that can't look leaves it out, and its purchases wait for the webhook alone.
   */
  findCheckout?(session: string): Promise<FoundCheckout>;
  /** Checks a webhook delivery's signature on the body's exact bytes. `receivedAt` is the app's clock, in milliseconds. */
  verifyEvent(body: Uint8Array, signature: string | undefined, receivedAt: number): CheckedEvent;
  /** The payment (PaymentIntent) a charge belongs to, for a dispute that names only its charge. */
  paymentOfCharge(charge: string): Promise<ChargeAnswer>;
  /** Refunds part of a payment (M4d-6). Never throws. */
  createRefund(request: RefundRequest): Promise<RefundAnswer>;
  /** Looks among the payment's refunds for the one the row asked for (M4d-6). Never throws. */
  findRefund(request: { refund: string; payment: string }): Promise<FoundRefund>;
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
  const event = value as { id?: unknown; type?: unknown; livemode?: unknown; created?: unknown; data?: { object?: unknown } };
  const object = event.data?.object;
  if (typeof event.id !== "string" || typeof event.type !== "string" || typeof object !== "object" || object === null) return { status: "refused", reason: "invalid_payload" };
  const fields = object as Record<string, unknown>;
  // The object's own mode, which Stripe's object pages document, and the event's when the object has none.
  const livemode = typeof fields.livemode === "boolean" ? fields.livemode : event.livemode === true;
  // When Stripe made the event, which is inside the signed body (M4d-4: when a payment counts from).
  const created = typeof event.created === "number" && Number.isInteger(event.created) && event.created > 0 ? event.created : null;
  return { status: "verified", event: { id: event.id, type: event.type, livemode, created, object: fields } };
}

/** An error's short reason: its type, never its message, which may quote what was sent. */
function reasonOf(error: unknown): string {
  if (error instanceof Stripe.errors.StripeError) return error.rawType ?? error.type;
  return "unknown";
}

/** Whether Stripe answered a request with a refusal, so it made nothing: a 4xx other than a key in use (409) or too many requests (429). */
function refusedByStripe(error: unknown): boolean {
  if (!(error instanceof Stripe.errors.StripeError)) return false;
  const status = error.statusCode;
  return status !== undefined && status >= 400 && status < 500 && status !== 409 && status !== 429;
}

/** A key's mode, from its prefix: payments/settings.ts has already refused any key that is neither. */
const modeOfKey = (secretKey: string): "test" | "live" => (/^(?:sk|rk)_live_/.test(secretKey) ? "live" : "test");

/**
 * How the library is set up. The API version is pinned, so a newer library can't change what a request means without
 * a change here; it is the version 23.3.0 was built for. Telemetry, which sends Stripe the time each request took, is
 * off. A request waits at most 20 seconds, where the library's default is 80, and is tried again at most twice.
 */
export const STRIPE_CLIENT_SETTINGS = { apiVersion: "2026-11-18.endive", telemetry: false, timeout: 20_000, maxNetworkRetries: 2 } as const;

/** A lookup the account page waits for: it waits 4 seconds and isn't tried again, since the page asks again next time. */
const LOOKUP_SETTINGS = { timeout: 4_000, maxNetworkRetries: 0 } as const;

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
    async createRefund({ refund, payment, cents }) {
      try {
        // The row's ID as the idempotency key: a request tried again, by the library or by the app, refunds once.
        const made = await stripe.v1.refunds.create({ payment_intent: payment, amount: cents, metadata: { [REFUND_METADATA_KEY]: refund } }, { idempotencyKey: refund });
        return { status: "sent", stripeRefund: made.id };
      } catch (error) {
        return { status: refusedByStripe(error) ? "failed" : "unanswered", reason: reasonOf(error) };
      }
    },
    async findRefund({ refund, payment }) {
      try {
        // A payment has few refunds, so one page of 100 holds them all.
        const page = await stripe.v1.refunds.list({ payment_intent: payment, limit: 100 });
        const found = page.data.find((made) => made.metadata?.[REFUND_METADATA_KEY] === refund);
        return found ? { status: "found", stripeRefund: found.id, state: found.status ?? "unknown" } : { status: "none" };
      } catch (error) {
        return { status: "failed", reason: reasonOf(error) };
      }
    },
    async findCheckout(session) {
      try {
        const found = await stripe.v1.checkout.sessions.retrieve(session, {}, LOOKUP_SETTINGS);
        const payment = typeof found.payment_intent === "string" ? found.payment_intent : found.payment_intent?.id;
        if (found.payment_status !== "paid" || !payment) return { status: "found", session: { ...found }, charge: null };
        // The charge and not the payment itself, because the key may already read charges (record 008). A card refused
        // before the one that paid leaves a failed charge beside it.
        const charges = await stripe.v1.charges.list({ payment_intent: payment, limit: 100 }, LOOKUP_SETTINGS);
        const paid = charges.data.find((charge) => charge.status === "succeeded");
        return { status: "found", session: { ...found }, charge: paid ? { paidAt: new Date(paid.created * 1000), refundedCents: paid.amount_refunded, disputed: paid.disputed } : null };
      } catch (error) {
        // A key that may not read sessions or charges fails every lookup until the builder changes it, so it is named.
        const denied = error instanceof Stripe.errors.StripeError && error.statusCode === 403;
        return { status: "failed", reason: denied ? "permission_denied" : reasonOf(error) };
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

/** A refund the fake holds, as Stripe would: its payment, its ID, and its status. */
export interface HeldRefund {
  payment: string;
  stripeRefund: string;
  state: string;
}

/** The fake, with every request it was asked, in order, and a switch that makes the next ones fail. */
export interface FakePayments extends Payments {
  readonly requests: CheckoutRequest[];
  /** Every refund it was asked for, in order, including those it refused. */
  readonly refundRequests: RefundRequest[];
  /** Makes every refund refused (or, with "unanswered", unanswered) with this reason until it is called with null. */
  failRefundsWith(reason: string | null, how?: "refused" | "unanswered"): void;
  /** Makes every look for a refund fail with this reason until it is called with null. */
  failFindsWith(reason: string | null): void;
  /** Holds a refund for the row as if Stripe had made it, or changes the one it holds (a refund that later failed). */
  holdRefund(refund: string, held: HeldRefund): void;
  /** The payment each charge belongs to, which a test fills in. A charge not here is one Stripe doesn't know. */
  readonly charges: Map<string, string>;
  /** What Stripe holds for each session, and its charge, which a test fills in. A session not here is still open and unpaid. */
  readonly sessions: Map<string, { session: Record<string, unknown>; charge: FoundCharge | null }>;
  /** Every session it was asked to look up, in order. */
  readonly lookups: string[];
  /** Makes every lookup of a session fail with this reason until it is called with null. */
  failLookupsWith(reason: string | null): void;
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
  const refundRequests: RefundRequest[] = [];
  // The refunds it made, by the row that asked, as Stripe keeps them by their metadata.
  const held = new Map<string, HeldRefund>();
  let refundsFailing: { reason: string; how: "refused" | "unanswered" } | null = null;
  let findsFailing: string | null = null;
  const sessions = new Map<string, { session: Record<string, unknown>; charge: FoundCharge | null }>();
  const lookups: string[] = [];
  let lookupsFailing: string | null = null;
  return {
    mode,
    requests,
    charges,
    refundRequests,
    sessions,
    lookups,
    failLookupsWith(reason) {
      lookupsFailing = reason;
    },
    async findCheckout(session) {
      lookups.push(session);
      if (lookupsFailing !== null) return { status: "failed", reason: lookupsFailing };
      return { status: "found", ...(sessions.get(session) ?? { session: { id: session, status: "open", payment_status: "unpaid" }, charge: null }) };
    },
    failRefundsWith(reason, how = "refused") {
      refundsFailing = reason === null ? null : { reason, how };
    },
    failFindsWith(reason) {
      findsFailing = reason;
    },
    holdRefund(refund, refundHeld) {
      held.set(refund, { ...refundHeld });
    },
    async createRefund(request) {
      refundRequests.push({ ...request });
      if (refundsFailing !== null) return { status: refundsFailing.how === "refused" ? "failed" : "unanswered", reason: refundsFailing.reason };
      // The same key answers the same refund, as Stripe's idempotency does.
      const already = held.get(request.refund);
      if (already) return { status: "sent", stripeRefund: already.stripeRefund };
      const stripeRefund = `re_fake_${refundRequests.length}`;
      held.set(request.refund, { payment: request.payment, stripeRefund, state: "succeeded" });
      return { status: "sent", stripeRefund };
    },
    async findRefund({ refund, payment }) {
      if (findsFailing !== null) return { status: "failed", reason: findsFailing };
      const found = held.get(refund);
      return found && found.payment === payment ? { status: "found", stripeRefund: found.stripeRefund, state: found.state } : { status: "none" };
    },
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
