import { afterEach, expect, test, vi } from "vitest";
import type { CreditRow, PurchaseView } from "@steelman/shared";
import { buyPack, refundMyPurchase } from "../src/api.ts";
import { creditSentence } from "../src/credits.ts";
import { boughtLeft, buyRefusal, deletionLoss, dollars, packFace, purchaseDetail, purchaseState, refundCentsOf, refundOutcome, refundQuestion, refundWhat, returnSentence, stripeReturn } from "../src/purchases.ts";
import { refusalSentence, shortSentence } from "../src/jobs/words.ts";

// Buying credits, purchases, and Refund on the account page (K-04, M4d-7):
// every sentence a person reads is whole (rule 13), with one credit singular,
// and the dollars are written as GOV.UK writes money: no cents when there are
// none ("$10"), and both digits when there are ("$6.66").

const sentence = /^[A-Z“][^]*[.]$/;

afterEach(() => {
  vi.unstubAllGlobals();
});

/** The service answers every request with this status and body. */
const answering = (status: number, body: unknown) =>
  vi.stubGlobal("fetch", vi.fn(async () => new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { "content-type": "application/json" } })));
const row = (reason: CreditRow["reason"], amount: number): CreditRow => ({ id: "1", reason, amount, at: "2026-12-10T12:00:00.000Z" });
const paid = (changes: Partial<PurchaseView> = {}): PurchaseView => ({
  purchase: "p1",
  pack: "pack10",
  credits: 90,
  cents: 1000,
  state: "paid",
  createdAt: "2026-11-16T12:00:00.000Z",
  paidAt: "2026-11-16T12:00:00.000Z",
  unused: 60,
  creditsExpireAt: "2027-11-16T12:00:00.000Z",
  refundable: true,
  ...changes,
});

test("M4d-7, K-04: the usage list says a purchase, a reversal, an expiry, and a correction in whole sentences, with one credit singular", () => {
  expect(creditSentence(row("purchase", 90))).toBe("You bought 90 credits.");
  expect(creditSentence(row("purchase", 1))).toBe("You bought 1 credit.");
  expect(creditSentence(row("reversal", -60))).toBe("Steelman took back 60 credits because money went back to your card.");
  expect(creditSentence(row("reversal", -1))).toBe("Steelman took back 1 credit because money went back to your card.");
  expect(creditSentence(row("expiry", -30))).toBe("30 credits you bought expired unused.");
  expect(creditSentence(row("expiry", -1))).toBe("1 credit you bought expired unused.");
  expect(creditSentence(row("adjustment", 60))).toBe("Steelman corrected your balance and gave back 60 credits.");
  expect(creditSentence(row("adjustment", 1))).toBe("Steelman corrected your balance and gave back 1 credit.");
  // A sentence may start with its number, as "30 credits you bought expired unused." does.
  for (const reason of ["purchase", "reversal", "expiry", "adjustment"] as const) expect(creditSentence(row(reason, reason === "reversal" || reason === "expiry" ? -2 : 2))).toMatch(/^[A-Z0-9][^]*\.$/);
});

test("M4d-7, K-04: dollars have no cents when there are none, and two digits when there are", () => {
  expect(dollars(1000)).toBe("$10");
  expect(dollars(2500)).toBe("$25");
  expect(dollars(666)).toBe("$6.66");
  expect(dollars(5)).toBe("$0.05");
  expect(dollars(50)).toBe("$0.50");
  expect(dollars(123456)).toBe("$1,234.56");
});

test("M4d-7, K-04: a pack's face gives its dollars and its credits", () => {
  expect(packFace({ id: "pack10", cents: 1000, credits: 90 })).toBe("$10 · 90 credits");
  expect(packFace({ id: "one", cents: 11, credits: 1 })).toBe("$0.11 · 1 credit");
});

test("M4d-7, K-04: a refund's dollars are the unused share of what was paid, rounded down, less what earlier refunds sent", () => {
  expect(refundCentsOf(paid())).toBe(666);
  expect(refundCentsOf(paid({ unused: 90 }))).toBe(1000);
  expect(refundCentsOf(paid({ unused: 1 }))).toBe(11);
  expect(refundCentsOf(paid({ unused: 60, refunded: { credits: 40, cents: 444 } }))).toBe(556);
  expect(refundCentsOf(paid({ unused: 0 }))).toBe(0);
});

test("M4d-7, K-04: the refund question names the unused credits, and its sentence says what is taken and what returns to the card", () => {
  expect(refundQuestion(paid())).toBe("Refund 60 unused credits?");
  expect(refundQuestion(paid({ unused: 1 }))).toBe("Refund 1 unused credit?");
  expect(refundWhat(paid())).toBe("Steelman takes back 60 unused credits, and Stripe returns $6.66 to the card you paid with.");
  expect(refundWhat(paid({ unused: 1 }))).toBe("Steelman takes back 1 unused credit, and Stripe returns $0.11 to the card you paid with.");
  expect(refundWhat(paid())).toMatch(sentence);
});

test("M4d-7, K-04: a purchase's state is a short word, and a paid one says what is unused and when it expires in sentences", () => {
  expect(purchaseState(paid())).toBe("Paid");
  expect(purchaseState(paid({ refunded: { credits: 60, cents: 666 }, unused: 0, refundable: false }))).toBe("Refunded");
  expect(purchaseState(paid({ disputed: true, refundable: false }))).toBe("Disputed");
  expect(purchaseState({ ...paid(), state: "started", paidAt: null })).toBe("Not finished");
  expect(purchaseState({ ...paid(), state: "expired", paidAt: null })).toBe("Not paid");

  // The date is the reader's own; noon UTC is the same day in every US zone.
  expect(purchaseDetail(paid())).toEqual(["60 of these 90 credits are unused.", "They expire on Nov 16, 2027."]);
  expect(purchaseDetail(paid({ unused: 1 }))).toEqual(["1 of these 90 credits is unused.", "They expire on Nov 16, 2027."]);
  expect(purchaseDetail(paid({ unused: 0, refundable: false }))).toEqual(["You used all of these credits."]);
  expect(purchaseDetail(paid({ unused: 0, refundable: false, refunded: { credits: 60, cents: 666 } }))).toEqual(["Stripe is returning $6.66 to your card for 60 credits."]);
  expect(purchaseDetail({ ...paid(), state: "started", paidAt: null })).toEqual(["Stripe hasn’t confirmed this payment."]);
  expect(purchaseDetail({ ...paid(), state: "expired", paidAt: null })).toEqual(["The payment wasn’t finished, so nothing was charged."]);
  expect(purchaseDetail(paid({ disputed: true, refundable: false }))).toEqual(["This payment is disputed with your bank.", "60 of these 90 credits are unused.", "They expire on Nov 16, 2027."]);
  for (const line of [...purchaseDetail(paid()), ...purchaseDetail(paid({ unused: 0 }))]) expect(line).toMatch(/^[A-Z0-9][^]*\.$/);
});

test("M4d-7, K-04: each refund answer has its own sentence", () => {
  const lines = [
    refundOutcome({ status: "refunded", credits: 60, cents: 666 }),
    refundOutcome({ status: "refused", reason: "not_paid" }),
    refundOutcome({ status: "refused", reason: "disputed" }),
    refundOutcome({ status: "refused", reason: "too_late" }),
    refundOutcome({ status: "refused", reason: "nothing_unused" }),
    refundOutcome({ status: "refused", reason: "hourly_limit", limit: 10 }),
    refundOutcome({ status: "failed", reason: "stripe_failed", credits: 60 }),
    refundOutcome({ status: "failed", reason: "stripe_unanswered", credits: 60 }),
    refundOutcome("not_found"),
    refundOutcome("signed_out"),
    refundOutcome("unreachable"),
  ];
  expect(lines[0]).toBe("Steelman took back 60 credits, and Stripe is returning $6.66 to your card.");
  expect(lines[1]).toBe("This purchase isn’t paid, so there is nothing to refund.");
  expect(lines[2]).toBe("This payment is disputed with your bank, so Steelman can’t refund it.");
  expect(lines[3]).toBe("A purchase can be refunded only in the 14 days after you paid.");
  expect(lines[4]).toBe("All of this purchase’s credits are used, so there is nothing to refund.");
  expect(lines[5]).toBe("You’ve asked for 10 refunds in the last hour. Try again later.");
  expect(lines[6]).toBe("Stripe couldn’t make the refund, so your 60 credits are back. Try again later.");
  expect(lines[7]).toBe("Stripe hasn’t answered yet, and Steelman is finishing the refund. If Stripe makes the refund, the money returns to your card. If Stripe can’t, your 60 credits come back.");
  expect(new Set(lines).size).toBe(lines.length);
  for (const line of lines) expect(line).toMatch(sentence);
});

test("M4d-7, K-04: each refused or failed purchase start has its own sentence", () => {
  const lines = [
    buyRefusal({ status: "refused", reason: "hourly_limit", limit: 10 }),
    buyRefusal({ status: "failed", reason: "stripe_failed", purchase: "p" }),
    buyRefusal({ status: "refused", reason: "unknown_pack" }),
    buyRefusal("off"),
    buyRefusal("signed_out"),
    buyRefusal("unreachable"),
  ];
  expect(lines[0]).toBe("You’ve started 10 purchases in the last hour. Try again later.");
  expect(lines[1]).toBe("Stripe couldn’t start the payment, so nothing was charged. Try again.");
  expect(lines[2]).toBe("Steelman doesn’t sell that pack now. Reload the page to see the packs.");
  expect(new Set(lines).size).toBe(lines.length);
  for (const line of lines) expect(line).toMatch(sentence);
});

test("M4d-7, K-04: coming back from Stripe says it is confirming, then what was added, or that nothing was charged", () => {
  expect(returnSentence({ kind: "confirming" })).toBe("Stripe is confirming your payment.");
  expect(returnSentence({ kind: "added", credits: 90 })).toBe("Steelman added 90 credits.");
  expect(returnSentence({ kind: "added", credits: 1 })).toBe("Steelman added 1 credit.");
  expect(returnSentence({ kind: "later" })).toBe("Stripe hasn’t confirmed your payment yet. Reload this page later to see your credits.");
  expect(returnSentence({ kind: "cancelled" })).toBe("You left Stripe’s page, so nothing was charged.");
});

test("M4d-7, K-04: the short-credits hints end by saying where to buy more only where buying is on", () => {
  expect(shortSentence(1, 0, true)).toBe("You’re out of AI credits. You can buy more in your account.");
  expect(shortSentence(10, 5, true)).toBe("This costs 10 credits, and you have 5. You can buy more in your account.");
  expect(shortSentence(1, 0, false)).toBe("You’re out of AI credits.");
  expect(refusalSentence({ status: "refused", reason: "short", price: 1, balance: 0 }, true)).toBe("You’re out of AI credits. You can buy more in your account.");
  expect(refusalSentence({ status: "refused", reason: "short", price: 1, balance: 0 }, false)).toBe("You’re out of AI credits.");
});

test("M4d-7, K-04: a refund the service answers in an unknown way says Steelman doesn't know whether it went through", async () => {
  for (const [status, body] of [
    [500, { message: "Internal Server Error" }],
    [403, { reason: "wrong_origin" }],
    [403, { reason: "needs_username" }],
    [429, { retryAfter: 30 }],
    [502, { status: "failed", reason: "something_new", credits: 60 }],
    [200, { status: "something_new" }],
  ] as const) {
    answering(status, body);
    const answer = await refundMyPurchase("p1");
    expect(answer, `${status} ${JSON.stringify(body)}`).toBe("failed");
    expect(refundOutcome(answer)).toBe("Steelman doesn’t know whether the refund went through. Your history below shows where it stands.");
  }
  answering(409, { status: "refused", reason: "too_late" });
  expect(await refundMyPurchase("p1")).toEqual({ status: "refused", reason: "too_late" });
  answering(429, { status: "refused", reason: "hourly_limit", limit: 10 });
  expect(await refundMyPurchase("p1")).toEqual({ status: "refused", reason: "hourly_limit", limit: 10 });
  answering(502, { status: "failed", reason: "stripe_unanswered", credits: 60 });
  expect(await refundMyPurchase("p1")).toEqual({ status: "failed", reason: "stripe_unanswered", credits: 60 });
  answering(200, { status: "refunded", credits: 60, cents: 666 });
  expect(await refundMyPurchase("p1")).toEqual({ status: "refunded", credits: 60, cents: 666 });
  expect(refundOutcome("failed")).toMatch(sentence);
});

test("M4d-7, K-04: a purchase start the service answers in an unknown way says the purchase didn't start", async () => {
  for (const [status, body] of [
    [500, { message: "Internal Server Error" }],
    [403, { reason: "wrong_origin" }],
    [403, { reason: "needs_username" }],
    [429, { retryAfter: 30 }],
    [200, { status: "something_new" }],
  ] as const) {
    answering(status, body);
    const answer = await buyPack("pack10");
    expect(answer, `${status} ${JSON.stringify(body)}`).toBe("failed");
    expect(buyRefusal("failed")).toBe("Steelman couldn’t start the purchase, so nothing was charged. Try again.");
  }
  answering(400, { reason: "invalid" });
  expect(await buyPack("pack10")).toEqual({ status: "refused", reason: "unknown_pack" });
  answering(429, { status: "refused", reason: "hourly_limit", limit: 10 });
  expect(await buyPack("pack10")).toEqual({ status: "refused", reason: "hourly_limit", limit: 10 });
  answering(502, { status: "failed", reason: "stripe_failed", purchase: "p" });
  expect(await buyPack("pack10")).toEqual({ status: "failed", reason: "stripe_failed", purchase: "p" });
  answering(200, { status: "started", purchase: "p", url: "https://checkout.stripe.test/p" });
  expect(await buyPack("pack10")).toEqual({ status: "started", purchase: "p", url: "https://checkout.stripe.test/p" });
  expect(buyRefusal("failed")).toMatch(sentence);
});

test("M4d-7, K-04: a refund Stripe hasn't answered yet reads as returning, and its label says it is still refunding", () => {
  const waiting = paid({ unused: 0, refundable: false, refunded: { credits: 60, cents: 666, unanswered: true } });
  expect(purchaseState(waiting)).toBe("Refunding");
  expect(purchaseDetail(waiting)).toEqual(["Stripe is returning $6.66 to your card for 60 credits."]);
  // Sent means Stripe accepted it, not that the bank has finished, so it still reads as returning.
  expect(purchaseDetail(paid({ unused: 0, refundable: false, refunded: { credits: 60, cents: 666 } }))).toEqual(["Stripe is returning $6.66 to your card for 60 credits."]);
  expect(purchaseDetail(paid({ unused: 0, refundable: false, refunded: { credits: 1, cents: 11 } }))).toEqual(["Stripe is returning $0.11 to your card for 1 credit."]);
});

test("M4d-7, K-04: coming back from Stripe acts only on a purchase in the person's own list", () => {
  const list = { canBuy: true, packs: [], purchases: [paid(), { ...paid(), purchase: "p2", state: "started" as const, paidAt: null }, { ...paid(), purchase: "p3", state: "expired" as const, paidAt: null }] };
  const at = (returned: string | null, sent: string | null, backForward = false) => stripeReturn({ list, returned, sent, backForward });
  // On the success address.
  expect(at("p1", null)).toEqual({ kind: "added", credits: 90 });
  expect(at("p2", null)).toEqual({ kind: "confirming" });
  expect(at("someone-elses", null)).toBeNull();
  expect(at("p3", null)).toBeNull();
  // Back on the cancel address in the tab that went to Stripe.
  expect(at(null, "p2")).toEqual({ kind: "cancelled" });
  expect(at(null, "p1")).toEqual({ kind: "added", credits: 90 });
  expect(at(null, "someone-elses")).toBeNull();
  expect(at(null, "p3")).toBeNull();
  expect(at(null, null)).toBeNull();
  // The browser's Back from Stripe's page says nothing.
  expect(at(null, "p2", true)).toBeNull();
});

test("M4d-6, K-04: the delete dialog counts the bought credits that are lost, and says so in one sentence only when there are some", () => {
  const list = (purchases: PurchaseView[], canBuy = true) => ({ canBuy, packs: [], purchases });
  // Paid purchases' unused credits count, as the service counts them; a started one and one used up don't.
  const all = list([
    paid({ purchase: "a", unused: 60 }),
    paid({ purchase: "b", unused: 30, refundable: false }),
    paid({ purchase: "c", unused: 0, refundable: false }),
    paid({ purchase: "e", state: "started", paidAt: null, unused: undefined, refundable: undefined }),
  ]);
  expect(boughtLeft(all)).toEqual({ credits: 90, canRefund: true });
  expect(boughtLeft(list([paid({ unused: 30, refundable: false })]))).toEqual({ credits: 30, canRefund: false });
  // Where buying is off, Refund isn't on the page, so there is nothing to point to.
  expect(boughtLeft(list([paid()], false))).toEqual({ credits: 60, canRefund: false });
  expect(boughtLeft(list([]))).toEqual({ credits: 0, canRefund: false });

  expect(deletionLoss(90)).toBe("Your 90 bought credits are lost.");
  expect(deletionLoss(1)).toBe("Your 1 bought credit is lost.");
  expect(deletionLoss(0)).toBe("");
  expect(deletionLoss(90)).toMatch(sentence);
});

test("K-04: the fourth refund in 30 days is refused in one sentence that says what to do next", async () => {
  answering(429, { status: "refused", reason: "monthly_limit", limit: 3 });
  const answer = await refundMyPurchase("p1");
  expect(answer).toEqual({ status: "refused", reason: "monthly_limit", limit: 3 });
  expect(refundOutcome(answer)).toBe("You’ve had 3 refunds in the last 30 days. Ask the person who runs Steelman for another one.");
});
