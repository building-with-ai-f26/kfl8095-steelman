// A refund the person asks for, as plain rules and as requests to Stripe
// (K-04, M4d-6; plans/ai-buildout.md §7, "Expiry and refunds", and decision
// record 008). The cents of a refund are the unused share of what was paid,
// rounded down, and never more than is still unrefunded. The real Stripe
// module is given a stand-in for fetch, so the test reads the exact request
// the library would send and nothing leaves the process. The key is made up,
// and built from pieces so the secret scan never sees a whole key-shaped
// string.

import { describe, expect, test } from "vitest";
import { refundCents } from "../../src/payments/refunds.ts";
import { canStillRefund, creditsExpireAt } from "../../src/payments/expiry.ts";
import { fakePayments, stripePayments } from "../../src/payments/stripe.ts";
import { twelveMonthsAfter } from "../../src/payments/webhook.ts";

const KEY = `${"sk_" + "test_"}${"x".repeat(24)}`;
const ROW = "RfNdRoWiDaBcDeFgHiJk";
const PAYMENT = "pi_test_made_up";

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

describe("a refund's cents", () => {
  test("M4d-6, K-04: 60 unused credits of a pack of 90 bought for 1000 cents give back 666 cents, rounded down", () => {
    expect(refundCents({ credits: 90, cents: 1000 }, 60, 0)).toBe(666);
    expect(refundCents({ credits: 90, cents: 1000 }, 90, 0)).toBe(1000);
    expect(refundCents({ credits: 495, cents: 5000 }, 1, 0)).toBe(10);
  });

  test("M4d-6, K-04: a refund is never more than the purchase's cents less what earlier refunds already sent", () => {
    // A dashboard refund of 400 cents took 36 credits, rounded up, so 54 are unused: 600 cents is their share.
    expect(refundCents({ credits: 90, cents: 1000 }, 54, 400)).toBe(600);
    // Had it taken fewer credits than its share, the cap still holds.
    expect(refundCents({ credits: 90, cents: 1000 }, 60, 500)).toBe(500);
    expect(refundCents({ credits: 90, cents: 1000 }, 60, 1000)).toBe(0);
  });
});

describe("whether a purchase can still be refunded", () => {
  const paidAt = new Date("2026-11-16T12:00:00Z");
  const base = { paidAt, unused: 10, creditsExpireAt: creditsExpireAt(paidAt), disputedAt: null };

  test("M4d-6, K-04: a disputed purchase can't be refunded, and an undisputed one within 14 days can", () => {
    const now = new Date("2026-11-20T12:00:00Z");
    expect(canStillRefund(base, now)).toBe(true);
    expect(canStillRefund({ ...base, disputedAt: new Date("2026-11-18T12:00:00Z") }, now)).toBe(false);
  });

  test("M4d-6, K-04: one function gives the date 12 months after a payment, for the webhook and for expiry", () => {
    expect(twelveMonthsAfter).toBe(creditsExpireAt);
    expect(creditsExpireAt(new Date("2028-02-29T08:00:00Z"))).toEqual(new Date("2029-02-28T08:00:00Z"));
  });
});

describe("the real Stripe module's refunds, with a stand-in for the network", () => {
  test("M4d-6, K-04: a refund names the payment and the cents, carries the refund row's ID as its idempotency key and in its metadata, and nothing about the person", async () => {
    const network = fakeFetch(200, { id: "re_test_made_up", object: "refund", amount: 666, status: "succeeded", payment_intent: PAYMENT, metadata: { credit_refund: ROW } });

    const answer = await stripePayments(KEY, { fetch: network.fetchFn }).createRefund({ refund: ROW, payment: PAYMENT, cents: 666 });

    expect(answer).toEqual({ status: "sent", stripeRefund: "re_test_made_up" });
    expect(network.sent).toHaveLength(1);
    const [sent] = network.sent;
    expect(sent!.url).toBe("https://api.stripe.com/v1/refunds");
    expect(sent!.method).toBe("POST");
    expect(sent!.headers["idempotency-key"]).toBe(ROW);
    expect(sent!.body).toEqual({ payment_intent: PAYMENT, amount: "666", "metadata[credit_refund]": ROW });
  });

  test("M4d-6, K-04: Stripe refusing a refund answers failed with the error's type, and one that can't be reached answers unanswered", async () => {
    const refused = fakeFetch(400, { error: { type: "invalid_request_error", message: "Refund amount is greater than unrefunded amount." } });
    expect(await stripePayments(KEY, { fetch: refused.fetchFn }).createRefund({ refund: ROW, payment: PAYMENT, cents: 666 })).toEqual({ status: "failed", reason: "invalid_request_error" });

    const unreachable = async (): Promise<Response> => {
      throw new TypeError("fetch failed");
    };
    const answer = await stripePayments(KEY, { fetch: unreachable as typeof fetch }).createRefund({ refund: ROW, payment: PAYMENT, cents: 666 });
    expect(answer.status).toBe("unanswered");
  }, 30_000);

  test("M4d-6, K-04: finding a refund lists the payment's refunds and picks the one whose metadata names the row", async () => {
    const network = fakeFetch(200, {
      object: "list",
      has_more: false,
      data: [
        { id: "re_test_other", object: "refund", amount: 100, status: "succeeded", payment_intent: PAYMENT, metadata: {} },
        { id: "re_test_ours", object: "refund", amount: 666, status: "pending", payment_intent: PAYMENT, metadata: { credit_refund: ROW } },
      ],
    });

    const answer = await stripePayments(KEY, { fetch: network.fetchFn }).findRefund({ refund: ROW, payment: PAYMENT });

    expect(answer).toEqual({ status: "found", stripeRefund: "re_test_ours", state: "pending" });
    const [sent] = network.sent;
    expect(sent!.method).toBe("GET");
    expect(new URL(sent!.url).pathname).toBe("/v1/refunds");
    expect(Object.fromEntries(new URL(sent!.url).searchParams)).toEqual({ payment_intent: PAYMENT, limit: "100" });

    const none = fakeFetch(200, { object: "list", has_more: false, data: [] });
    expect(await stripePayments(KEY, { fetch: none.fetchFn }).findRefund({ refund: ROW, payment: PAYMENT })).toEqual({ status: "none" });
  });
});

describe("the fake Stripe's refunds", () => {
  test("M4d-6, K-04: it records each refund, answers the same refund for the same key, fails when told to, and can already hold one", async () => {
    const fake = fakePayments();

    const first = await fake.createRefund({ refund: "row1", payment: "pi_1", cents: 666 });
    const again = await fake.createRefund({ refund: "row1", payment: "pi_1", cents: 666 });
    fake.failRefundsWith("invalid_request_error");
    const refused = await fake.createRefund({ refund: "row2", payment: "pi_1", cents: 1 });
    fake.failRefundsWith("api_connection_error", "unanswered");
    const unanswered = await fake.createRefund({ refund: "row3", payment: "pi_1", cents: 1 });
    fake.failRefundsWith(null);
    fake.holdRefund("row4", { payment: "pi_2", stripeRefund: "re_held", state: "succeeded" });

    expect(first).toEqual({ status: "sent", stripeRefund: "re_fake_1" });
    expect(again).toEqual(first);
    expect(refused).toEqual({ status: "failed", reason: "invalid_request_error" });
    expect(unanswered).toEqual({ status: "unanswered", reason: "api_connection_error" });
    expect(fake.refundRequests).toHaveLength(4);
    expect(await fake.findRefund({ refund: "row1", payment: "pi_1" })).toEqual({ status: "found", stripeRefund: "re_fake_1", state: "succeeded" });
    expect(await fake.findRefund({ refund: "row4", payment: "pi_2" })).toEqual({ status: "found", stripeRefund: "re_held", state: "succeeded" });
    expect(await fake.findRefund({ refund: "row2", payment: "pi_1" })).toEqual({ status: "none" });
    // Accepted, and later failed at Stripe.
    fake.holdRefund("row1", { payment: "pi_1", stripeRefund: "re_fake_1", state: "failed" });
    expect(await fake.findRefund({ refund: "row1", payment: "pi_1" })).toEqual({ status: "found", stripeRefund: "re_fake_1", state: "failed" });
    fake.failFindsWith("api_error");
    expect(await fake.findRefund({ refund: "row1", payment: "pi_1" })).toEqual({ status: "failed", reason: "api_error" });
  });
});
