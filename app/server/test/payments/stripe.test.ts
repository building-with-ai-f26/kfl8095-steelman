// The one module that calls Stripe (K-04, M4d-3; plans/ai-buildout.md §7).
// The real version is given a stand-in for fetch here, so the test reads the
// exact request the library would send and nothing leaves the process. The
// fake that the API tests use records what it was asked and fails on demand.
// The key is made up, and built from pieces so the secret scan never sees a
// whole key-shaped string.

import { describe, expect, test } from "vitest";
import { STRIPE_CLIENT_SETTINGS, fakePayments, stripePayments } from "../../src/payments/stripe.ts";

const KEY = `${"sk_" + "test_"}${"x".repeat(24)}`;
const PURCHASE = "AbCdEfGhIjKlMnOpQrSt";
const REQUEST = { purchase: PURCHASE, cents: 1000, credits: 90, successUrl: `https://steelman.test/account?purchase=${PURCHASE}`, cancelUrl: "https://steelman.test/account" };

interface Sent {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: Record<string, string>;
}

/** A stand-in for fetch that records each request and answers with `status` and `body`. */
function fakeFetch(status: number, body: unknown) {
  const sent: Sent[] = [];
  const fetchFn = async (url: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const headers: Record<string, string> = {};
    new Headers(init?.headers).forEach((value, name) => (headers[name] = value));
    sent.push({ url: String(url), method: init?.method ?? "GET", headers, body: Object.fromEntries(new URLSearchParams(String(init?.body ?? ""))) });
    return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "request-id": "req_fake" } });
  };
  return { sent, fetchFn: fetchFn as typeof fetch };
}

describe("the real Stripe module, with a stand-in for the network", () => {
  test("M4d-3, K-04: the library is pinned to an API version, sends no telemetry, waits at most 20 seconds, and retries at most twice", () => {
    expect(STRIPE_CLIENT_SETTINGS).toEqual({ apiVersion: "2026-11-18.endive", telemetry: false, timeout: 20_000, maxNetworkRetries: 2 });
  });

  test("M4d-3, K-04: a Checkout session is asked for once, for one payment, with the price written in and only the purchase's ID about the buyer", async () => {
    const network = fakeFetch(200, { id: "cs_test_made_up", object: "checkout.session", url: "https://checkout.stripe.com/c/pay/cs_test_made_up" });

    const answer = await stripePayments(KEY, { fetch: network.fetchFn }).createCheckout(REQUEST);

    expect(answer).toEqual({ status: "created", session: "cs_test_made_up", url: "https://checkout.stripe.com/c/pay/cs_test_made_up" });
    expect(network.sent).toHaveLength(1);
    const [sent] = network.sent;
    expect(sent!.url).toBe("https://api.stripe.com/v1/checkout/sessions");
    expect(sent!.method).toBe("POST");
    expect(sent!.headers["idempotency-key"]).toBe(PURCHASE);
    expect(sent!.headers["stripe-version"]).toBe("2026-11-18.endive");
    expect(sent!.headers.authorization).toBe(`Bearer ${KEY}`);
    expect(Object.keys(sent!.headers).filter((name) => name.includes("telemetry"))).toEqual([]);
    expect(sent!.body).toEqual({
      mode: "payment",
      "line_items[0][price_data][currency]": "usd",
      "line_items[0][price_data][unit_amount]": "1000",
      "line_items[0][price_data][product_data][name]": "90 Steelman AI credits",
      "line_items[0][quantity]": "1",
      success_url: REQUEST.successUrl,
      cancel_url: REQUEST.cancelUrl,
      client_reference_id: PURCHASE,
    });
  });

  test("M4d-3, K-04: Stripe refusing answers failed with the error's type, and never throws", async () => {
    const network = fakeFetch(401, { error: { type: "invalid_request_error", message: "Invalid API Key provided." } });

    expect(await stripePayments(KEY, { fetch: network.fetchFn }).createCheckout(REQUEST)).toEqual({ status: "failed", reason: "invalid_request_error" });
  });

  test("M4d-3, K-04: a session that comes back with no address answers failed", async () => {
    const network = fakeFetch(200, { id: "cs_test_no_url", object: "checkout.session", url: null });

    expect(await stripePayments(KEY, { fetch: network.fetchFn }).createCheckout(REQUEST)).toEqual({ status: "failed", reason: "no_url" });
  });
});

describe("the fake Stripe", () => {
  test("M4d-3, K-04: it records each request and answers a made-up session and address, or fails when told to", async () => {
    const fake = fakePayments();

    const first = await fake.createCheckout(REQUEST);
    fake.failWith("api_error");
    const second = await fake.createCheckout({ ...REQUEST, purchase: "another" });
    fake.failWith(null);
    const third = await fake.createCheckout({ ...REQUEST, purchase: "third" });

    expect(first).toEqual({ status: "created", session: "cs_fake_1", url: "https://checkout.stripe.test/pay/cs_fake_1" });
    expect(second).toEqual({ status: "failed", reason: "api_error" });
    expect(third).toEqual({ status: "created", session: "cs_fake_3", url: "https://checkout.stripe.test/pay/cs_fake_3" });
    expect(fake.requests).toEqual([REQUEST, { ...REQUEST, purchase: "another" }, { ...REQUEST, purchase: "third" }]);
  });
});
