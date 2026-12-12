import { afterEach, describe, expect, test, vi } from "vitest";
import { creditsForRefund, printWebhookAlert, twelveMonthsAfter } from "../../src/payments/webhook.ts";
import { fakePayments } from "../../src/payments/stripe.ts";
import { WEBHOOK_SECRET, signed, stripeEvent } from "../support/stripe-events.ts";

// The webhook's pure parts (K-04, M4d-4): when a purchase's credits expire,
// the share of credits a refund takes, the alert line, and the signature
// check, which uses the library on the exact bytes against the clock it is
// given.

afterEach(() => {
  vi.restoreAllMocks();
});

describe("a purchase's expiry", () => {
  test("M4d-4, K-04: credits expire 12 months after the payment, by the calendar", () => {
    expect(twelveMonthsAfter(new Date("2026-11-16T12:00:00Z"))).toEqual(new Date("2027-11-16T12:00:00Z"));
    expect(twelveMonthsAfter(new Date("2026-01-31T23:59:59.500Z"))).toEqual(new Date("2027-01-31T23:59:59.500Z"));
    // February 29 has no twin the next year, so the credits last until the last day of February.
    expect(twelveMonthsAfter(new Date("2028-02-29T08:00:00Z"))).toEqual(new Date("2029-02-28T08:00:00Z"));
  });
});

describe("a refund's share of the credits", () => {
  test("M4d-4, K-04: a refund takes the same share of the credits as of the cents, rounded up, and never more than is left", () => {
    expect(creditsForRefund({ credits: 90, cents: 1000 }, 1000, 90)).toBe(90);
    expect(creditsForRefund({ credits: 90, cents: 1000 }, 333, 90)).toBe(30);
    expect(creditsForRefund({ credits: 90, cents: 1000 }, 1, 90)).toBe(1);
    expect(creditsForRefund({ credits: 90, cents: 1000 }, 334, 30)).toBe(30);
    expect(creditsForRefund({ credits: 90, cents: 1000 }, 500, 0)).toBe(0);
    expect(creditsForRefund({ credits: 495, cents: 5000 }, 5000, 495)).toBe(495);
  });
});

describe("the alert line", () => {
  test("M4d-4, K-04: the alert is one JSON line with a severity, a whole sentence, the event's ID and type, and the reason, and nothing else", () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});

    printWebhookAlert({ event: "stripe_webhook_refused", stripeEvent: "evt_test_1", stripeType: "checkout.session.completed", reason: "wrong_amount" });

    expect(log).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(log.mock.calls[0]![0]))).toEqual({
      severity: "WARNING",
      message: "Steelman refused an event sent to Stripe's webhook.",
      event: "stripe_webhook_refused",
      stripeEvent: "evt_test_1",
      stripeType: "checkout.session.completed",
      reason: "wrong_amount",
    });
  });
});

describe("the signature check", () => {
  const at = new Date("2026-11-16T12:00:00Z");
  const body = stripeEvent("refund.created");
  const stripe = fakePayments({ webhookSecret: WEBHOOK_SECRET });

  test("M4d-4, K-04: a body signed with the secret within five minutes of the app's clock is accepted, and its event is read", () => {
    const checked = stripe.verifyEvent(Buffer.from(body), signed(body, at), at.getTime() + 300_000);

    expect(checked).toMatchObject({ status: "verified", event: { id: JSON.parse(body).id, type: "refund.created" } });
  });

  test("M4d-4, K-04: a signature one second past five minutes by the app's clock is refused, whatever the computer's clock says", () => {
    expect(stripe.verifyEvent(Buffer.from(body), signed(body, at), at.getTime() + 301_000)).toEqual({ status: "refused", reason: "timestamp_outside_tolerance" });
  });

  test("M4d-4, K-04: without a webhook secret every event is refused", () => {
    expect(fakePayments().verifyEvent(Buffer.from(body), signed(body, at), at.getTime())).toEqual({ status: "refused", reason: "no_secret" });
  });
});
