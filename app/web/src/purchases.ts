// What a person reads about buying credits, their purchases, and Refund on
// the account page (K-04, M4d-7; plans/ai-buildout.md §5 and §7). The service
// sends states and reason words; each is turned into a short label or a whole
// plain sentence here (AGENTS.md rule 13), so no prose is stored.
//
// Money is written as GOV.UK's style guide writes it: no decimals unless
// there are cents ("$10", "$6.66"). A refund's dollars are worked out the way
// the service works them out (refundCents in server/src/payments/refunds.ts):
// the unused share of what was paid, rounded down to a cent, and never more
// than what earlier refunds left.

import type { PackView, PurchaseView, RefundPurchaseAnswer, StartPurchaseAnswer } from "@steelman/shared";
import { shortDate } from "./when.ts";

const credits = (n: number) => `${n} ${n === 1 ? "credit" : "credits"}`;

/** Cents as dollars: "$10", "$6.66", "$1,234.56". */
export function dollars(cents: number): string {
  const whole = cents % 100 === 0;
  return (cents / 100).toLocaleString("en-US", { style: "currency", currency: "USD", minimumFractionDigits: whole ? 0 : 2, maximumFractionDigits: whole ? 0 : 2 });
}

/** A pack's face, as a choice: "$10 · 90 credits". */
export function packFace(pack: PackView): string {
  return `${dollars(pack.cents)} · ${credits(pack.credits)}`;
}

/** The dollars a refund of a purchase's unused credits sends back, as the service works them out. */
export function refundCentsOf(purchase: PurchaseView): number {
  const unused = purchase.unused ?? 0;
  return Math.max(0, Math.min(Math.floor((unused * purchase.cents) / purchase.credits), purchase.cents - (purchase.refunded?.cents ?? 0)));
}

/** The refund question's title: "Refund 60 unused credits?" */
export function refundQuestion(purchase: PurchaseView): string {
  return `Refund ${purchase.unused ?? 0} unused ${(purchase.unused ?? 0) === 1 ? "credit" : "credits"}?`;
}

/** What the refund does, in one sentence. */
export function refundWhat(purchase: PurchaseView): string {
  const unused = purchase.unused ?? 0;
  return `Steelman takes back ${unused} unused ${unused === 1 ? "credit" : "credits"}, and Stripe returns ${dollars(refundCentsOf(purchase))} to the card you paid with.`;
}

/** A purchase's state as a short label. */
export function purchaseState(purchase: PurchaseView): string {
  if (purchase.state === "started") return "Not finished";
  if (purchase.state === "expired") return "Not paid";
  if (purchase.disputed) return "Disputed";
  if (purchase.refunded) return "Refunded";
  return "Paid";
}

/** What a purchase's row says under its credits, each line a sentence. */
export function purchaseDetail(purchase: PurchaseView): string[] {
  if (purchase.state === "started") return ["Stripe hasn’t confirmed this payment."];
  if (purchase.state === "expired") return ["The payment wasn’t finished, so nothing was charged."];
  const lines: string[] = [];
  if (purchase.disputed) lines.push("This payment is disputed with your bank.");
  if (purchase.refunded) lines.push(`Stripe returned ${dollars(purchase.refunded.cents)} to your card for ${credits(purchase.refunded.credits)}.`);
  const unused = purchase.unused ?? 0;
  if (unused > 0) {
    lines.push(`${unused} of these ${purchase.credits} credits ${unused === 1 ? "is" : "are"} unused.`);
    if (purchase.creditsExpireAt) lines.push(`They expire on ${shortDate(purchase.creditsExpireAt)}.`);
  } else if (!purchase.refunded) {
    lines.push("You used all of these credits.");
  }
  return lines;
}

/** What the page says after Refund, in one sentence. */
export function refundOutcome(answer: RefundPurchaseAnswer | "not_found" | "signed_out" | "unreachable"): string {
  if (answer === "not_found") return "Steelman couldn’t find this purchase. Reload the page to see your purchases.";
  if (answer === "signed_out") return "You’re signed out. Sign in to try again.";
  if (answer === "unreachable") return "Steelman couldn’t be reached. Try again.";
  if (answer.status === "refunded") return `Steelman took back ${credits(answer.credits)}, and Stripe is returning ${dollars(answer.cents)} to your card.`;
  if (answer.status === "failed") {
    const one = answer.credits === 1;
    return answer.reason === "stripe_failed"
      ? `Stripe couldn’t make the refund, so your ${credits(answer.credits)} ${one ? "is" : "are"} back. Try again later.`
      : `Stripe hasn’t answered yet. Steelman is finishing the refund, and the ${credits(answer.credits)} ${one ? "stays" : "stay"} taken until it does.`;
  }
  switch (answer.reason) {
    case "not_paid":
      return "This purchase isn’t paid, so there is nothing to refund.";
    case "disputed":
      return "This payment is disputed with your bank, so Steelman can’t refund it.";
    case "too_late":
      return "A purchase can be refunded only in the 14 days after you paid.";
    case "nothing_unused":
      return "All of this purchase’s credits are used, so there is nothing to refund.";
    case "hourly_limit":
      return `You’ve asked for ${answer.limit} refunds in the last hour. Try again later.`;
  }
}

/** Why a purchase didn't start, in one sentence, under Buy credits. */
export function buyRefusal(answer: Exclude<StartPurchaseAnswer, { status: "started" }> | "off" | "signed_out" | "unreachable"): string {
  if (answer === "off") return "Buying credits is off right now.";
  if (answer === "signed_out") return "You’re signed out. Sign in to try again.";
  if (answer === "unreachable") return "Steelman couldn’t be reached. Try again.";
  if (answer.status === "failed") return "Stripe couldn’t be reached, so nothing was charged. Try again.";
  if (answer.reason === "hourly_limit") return `You’ve started ${answer.limit} purchases in the last hour. Try again later.`;
  return "Steelman doesn’t sell that pack now. Reload the page to see the packs.";
}

/** Where a person stands after Stripe's page. */
export type Return = { kind: "confirming" } | { kind: "added"; credits: number } | { kind: "later" } | { kind: "cancelled" };

/** What the page says after Stripe's page sends the person back. */
export function returnSentence(back: Return): string {
  switch (back.kind) {
    case "confirming":
      return "Stripe is confirming your payment.";
    case "added":
      return `Steelman added ${credits(back.credits)}.`;
    case "later":
      return "Your credits will appear here when Stripe confirms the payment.";
    case "cancelled":
      return "You left Stripe’s page, so nothing was charged.";
  }
}
