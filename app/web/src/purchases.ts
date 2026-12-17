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

import type { AccountPurchases, PackView, PurchaseView, RefundPurchaseAnswer, StartPurchaseAnswer } from "@steelman/shared";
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

/**
 * How many more credits each dollar buys in this pack than in the cheapest pack, in whole percent (M4d-10), or 0 when
 * it buys no more: the Buy credits dialog's badge.
 */
export function packBonus(pack: PackView, packs: PackView[]): number {
  const cheapest = packs.reduce((low, each) => (each.cents < low.cents ? each : low), packs[0] ?? pack);
  const more = Math.round(((pack.credits / pack.cents) * 100) / (cheapest.credits / cheapest.cents) - 100);
  return Math.max(0, more);
}

/** A badge's accessible name: "This pack gives 5% more credits for each dollar." */
export function bonusName(percent: number): string {
  return `This pack gives ${percent}% more credits for each dollar.`;
}

/** A price button's accessible name: "Buy 90 credits for $10." */
export function packBuyName(pack: PackView): string {
  return `Buy ${credits(pack.credits)} for ${dollars(pack.cents)}.`;
}

/**
 * Whether the account page's History expands by itself (M4d-10): only while Stripe hasn't answered one of a purchase's
 * refunds and that purchase's line isn't among the lines `shown` collapsed (Dec 16), so the person sees where it
 * stands. Otherwise History starts collapsed, even with a purchase that can still be refunded.
 */
export function historyOpens(list: AccountPurchases | null, shown: ReadonlySet<string> = new Set()): boolean {
  return list !== null && list.purchases.some((p) => p.refunded?.unanswered === true && !shown.has(p.purchase));
}

/** The dollars a refund of a purchase's unused credits sends back, as the service works them out. */
export function refundCentsOf(purchase: PurchaseView): number {
  const unused = purchase.unused ?? 0;
  return Math.max(0, Math.min(Math.floor((unused * purchase.cents) / purchase.credits), purchase.cents - (purchase.refunded?.cents ?? 0)));
}

/**
 * The bought credits a deletion loses (M4d-6): the unused credits of each paid purchase, as the service counts them,
 * since the deletion's write-off takes whatever is still in the balance, and whether any can still be refunded here.
 */
export function boughtLeft(list: AccountPurchases): { credits: number; canRefund: boolean } {
  const live = list.purchases.filter((p) => p.state === "paid" && (p.unused ?? 0) > 0);
  return { credits: live.reduce((sum, p) => sum + (p.unused ?? 0), 0), canRefund: list.canBuy && live.some((p) => p.refundable === true) };
}

/** The delete dialog's sentence about them, or nothing when there are none: "Your 60 bought credits are lost." */
export function deletionLoss(n: number): string {
  if (n <= 0) return "";
  return n === 1 ? "Your 1 bought credit is lost." : `Your ${n} bought credits are lost.`;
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
  // Stripe hasn't answered one of its refunds yet, so it isn't called done.
  if (purchase.refunded?.unanswered) return "Refunding";
  if (purchase.refunded) return "Refunded";
  return "Paid";
}

/** What a purchase's row says under its credits, each line a sentence. */
export function purchaseDetail(purchase: PurchaseView): string[] {
  if (purchase.state === "started") return ["Stripe hasn’t confirmed this payment."];
  if (purchase.state === "expired") return ["The payment wasn’t finished, so nothing was charged."];
  const lines: string[] = [];
  if (purchase.disputed) lines.push("This payment is disputed with your bank.");
  // A refund is sent when Stripe accepts it, and the money can still take days to reach the card, so it is "returning"
  // whether or not Stripe has answered yet.
  if (purchase.refunded) lines.push(`Stripe is returning ${dollars(purchase.refunded.cents)} to your card for ${credits(purchase.refunded.credits)}.`);
  const unused = purchase.unused ?? 0;
  if (unused > 0) {
    lines.push(`${unused} of these ${purchase.credits} credits ${unused === 1 ? "is" : "are"} unused.`);
    if (purchase.creditsExpireAt) lines.push(`They expire on ${shortDate(purchase.creditsExpireAt)}.`);
  } else if (purchase.takenByDispute) {
    // A dispute took back what was left, so the person didn't use those credits (K-04, Dec 16).
    lines.push(`Steelman took back ${credits(purchase.takenByDispute)}.`);
  } else if (!purchase.refunded) {
    lines.push("You used all of these credits.");
  }
  return lines;
}

/** What the page says after Refund, in one sentence. */
export function refundOutcome(answer: RefundPurchaseAnswer | "not_found" | "signed_out" | "unreachable" | "failed"): string {
  if (answer === "not_found") return "Steelman couldn’t find this purchase. Reload the page to see your purchases.";
  if (answer === "signed_out") return "You’re signed out. Sign in to try again.";
  if (answer === "unreachable") return "Steelman couldn’t be reached. Try again.";
  // An answer the route never gives: the credits may already be taken, and the page reads the purchases again.
  if (answer === "failed") return "Steelman doesn’t know whether the refund went through. Your history below shows where it stands.";
  if (answer.status === "refunded") return `Steelman took back ${credits(answer.credits)}, and Stripe is returning ${dollars(answer.cents)} to your card.`;
  if (answer.status === "failed") {
    const one = answer.credits === 1;
    return answer.reason === "stripe_failed"
      ? `Stripe couldn’t make the refund, so your ${credits(answer.credits)} ${one ? "is" : "are"} back. Try again later.`
      : `Stripe hasn’t answered yet, and Steelman is finishing the refund. If Stripe makes the refund, the money returns to your card. If Stripe can’t, your ${credits(answer.credits)} ${one ? "comes" : "come"} back.`;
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
    case "monthly_limit":
      return `You’ve had ${answer.limit} refunds in the last 30 days. Ask the person who runs Steelman for another one.`;
  }
}

/** Why a purchase didn't start, in one sentence, under Buy credits. */
export function buyRefusal(answer: Exclude<StartPurchaseAnswer, { status: "started" }> | "off" | "signed_out" | "unreachable" | "failed"): string {
  if (answer === "off") return "Buying credits is off right now.";
  if (answer === "signed_out") return "You’re signed out. Sign in to try again.";
  if (answer === "unreachable") return "Steelman couldn’t be reached. Try again.";
  // An answer the route never gives. Nothing is charged until a person pays on Stripe's page.
  if (answer === "failed") return "Steelman couldn’t start the purchase, so nothing was charged. Try again.";
  if (answer.status === "failed") return "Stripe couldn’t start the payment, so nothing was charged. Try again.";
  if (answer.reason === "hourly_limit") return `You’ve started ${answer.limit} purchases in the last hour. Try again later.`;
  return "Steelman doesn’t sell that pack now. Reload the page to see the packs.";
}

/** Where a person stands after Stripe's page. */
export type Return = { kind: "confirming" } | { kind: "added"; credits: number } | { kind: "later" } | { kind: "cancelled" } | { kind: "signed_out" };

/**
 * Where a person stands on first reading their purchases after Stripe's page, or null to say nothing. `returned` is the
 * success address's `?purchase=`, `sent` the purchase this tab sent to Stripe, and `backForward` whether the browser's
 * Back or Forward brought the page. Either ID counts only when it names one of the person's own purchases: a paid one
 * was added; on the success address a started one is being confirmed; and back in the tab without it, a started one
 * was left on Stripe's page. The browser's Back from Stripe's page says nothing.
 */
export function stripeReturn({ list, returned, sent, backForward }: { list: AccountPurchases; returned: string | null; sent: string | null; backForward: boolean }): Return | null {
  if (!returned && backForward) return null;
  const watched = returned ?? sent;
  const mine = watched ? list.purchases.find((purchase) => purchase.purchase === watched) : undefined;
  if (!mine) return null;
  if (mine.state === "paid") return { kind: "added", credits: mine.credits };
  if (mine.state !== "started") return null;
  return returned ? { kind: "confirming" } : { kind: "cancelled" };
}

/** What the page says after Stripe's page sends the person back. */
export function returnSentence(back: Return): string {
  switch (back.kind) {
    case "confirming":
      return "Stripe is confirming your payment.";
    case "added":
      return `Steelman added ${credits(back.credits)}.`;
    case "later":
      return "Stripe hasn’t confirmed your payment yet. Reload this page later to see your credits.";
    case "cancelled":
      return "You left Stripe’s page, so nothing was charged.";
    case "signed_out":
      return "You’ve been signed out. Reload the page to sign in.";
  }
}

/** Where this tab remembers the purchase it sent to Stripe's page, so coming back to the cancel address can say so. */
export const SENT_TO_STRIPE = "steelman.sentToStripe";

/** Forgets the purchase this tab sent to Stripe's page: on signing out, so the next person on the tab isn't told about it. */
export function forgetSentToStripe(): void {
  try {
    sessionStorage.removeItem(SENT_TO_STRIPE);
  } catch {
    // Storage blocked: there's nothing to forget.
  }
}
