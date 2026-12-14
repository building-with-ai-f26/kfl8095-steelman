// The usage list under Credits on the account page (K-04, M4b-4;
// plans/ai-buildout.md §5, "Afterwards"): each ledger row said in one plain
// sentence (rule 13), and its amount signed as a statement signs it, "+50"
// or "−1" with a real minus sign, as the prototype's Recent usage writes a
// spend. A screen reader hears the amount as a sentence instead.

import type { CreditRow } from "@steelman/shared";

export const NO_CREDITS_YET = "You haven’t used any credits yet.";

const credits = (n: number) => `${n} ${n === 1 ? "credit" : "credits"}`;

/** What happened, as a sentence: "The builder gave you 50 credits.", "You spent 1 credit.", "Steelman gave 1 credit back." */
export function creditSentence(row: Pick<CreditRow, "reason" | "amount">): string {
  const size = credits(Math.abs(row.amount));
  switch (row.reason) {
    case "grant":
      return `The builder gave you ${size}.`;
    case "spend":
      return `You spent ${size}.`;
    case "refund":
      return `Steelman gave ${size} back.`;
    case "write_off":
      return `Steelman wrote off ${size} when the account was deleted.`;
    // Buying credits (M4d-7): a pack bought, credits taken back for money returned to the card (a refund or a
    // dispute), a purchase's unused credits expiring, and credits given back (a refund that failed, a dispute won).
    case "purchase":
      return `You bought ${size}.`;
    case "reversal":
      return `Steelman took back ${size} because money went back to your card.`;
    case "expiry":
      return `${Math.abs(row.amount)} ${Math.abs(row.amount) === 1 ? "credit" : "credits"} you bought expired unused.`;
    case "adjustment":
      return `Steelman corrected your balance and gave back ${size}.`;
    default:
      // A reason this page doesn't know yet, said plainly rather than not at all.
      return row.amount > 0 ? `Your balance went up by ${size}.` : `Your balance went down by ${size}.`;
  }
}

/** The amount with its sign: "+50", or "−1" with a real minus sign. */
export function signedAmount(amount: number): string {
  return amount > 0 ? `+${amount}` : `−${Math.abs(amount)}`;
}

/** The amount as a screen reader says it, in a sentence. */
export function spokenAmount(amount: number): string {
  return amount > 0 ? `Your balance went up by ${credits(amount)}.` : `Your balance went down by ${credits(Math.abs(amount))}.`;
}

/** What a spend was for, under its sentence, when the service names a kind this page says (M4f-4), or null. */
export function creditNote(row: Pick<CreditRow, "reason" | "kind">): string | null {
  return row.reason === "spend" && row.kind === "wording_draft" ? "You asked AI for a clearer wording." : null;
}
