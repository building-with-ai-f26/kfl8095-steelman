// History under Credits on the account page (K-04, M4b-4;
// plans/ai-buildout.md §5, "Afterwards"): each ledger row said in one plain
// sentence (rule 13), and its amount signed as a statement signs it, "+50"
// or "−1" with a real minus sign. A screen reader hears the amount as a
// sentence instead. Since Dec 16 the service sends no AI use (no spend and
// no spend given back), so the words for those rows below go unused.

import type { AccountPurchases, CreditRow, PurchaseView } from "@steelman/shared";
import type { IconName } from "./icons.tsx";
import { refundNote } from "./jobs/words.ts";
import { dollars, purchaseDetail, purchaseState } from "./purchases.ts";

export const NO_CREDITS_YET = "You haven’t used any credits yet.";

/** How many of History's newest lines show while it is collapsed (K-04, the builder's decision of Dec 16). */
export const HISTORY_FIRST = 5;

const credits = (n: number) => `${n} ${n === 1 ? "credit" : "credits"}`;

/** What happened, as a sentence: "The builder gave you 50 credits.", "You spent 1 credit.", "Steelman gave 1 credit back." */
export function creditSentence(row: Pick<CreditRow, "reason" | "amount" | "start">): string {
  const size = credits(Math.abs(row.amount));
  switch (row.reason) {
    case "grant":
      return row.start ? `Steelman gave you ${Math.abs(row.amount)} free credits to start with.` : `The builder gave you ${size}.`;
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

/** An AI job's word and the icon the app uses for that kind of count (M4d-13): a check, a wording, an argument, the test job. */
const JOB_LABELS: Record<string, { label: string; icon: IconName }> = {
  check: { label: "Check", icon: "file-check" },
  wording_draft: { label: "Wording", icon: "arrow-left-right" },
  argument_draft: { label: "Argument", icon: "arrow-up-down" },
  // A draft without sources (M4g-7) is the same kind of help as its researched kind, so it has the same word and icon.
  wording_sketch: { label: "Wording", icon: "arrow-left-right" },
  argument_sketch: { label: "Argument", icon: "arrow-up-down" },
  test: { label: "Test", icon: "bot" },
};

/**
 * A history entry's short label and icon (M4d-10, M4d-13), for the eye: its sentence stays its accessible text and its
 * tooltip. An AI job's spend says which job, and credits back after one keep "Returned" with the job's icon. With its
 * purchase, a purchase's entry gives the price. A reversal is "Refund" with its credits and no money. "Corrected",
 * "Written off", and "Changed" name the kinds the design didn't list.
 */
export function creditLabel(row: Pick<CreditRow, "reason" | "amount" | "kind">, purchase?: PurchaseView | null): { label: string; icon: IconName } {
  const job = row.kind !== undefined && Object.hasOwn(JOB_LABELS, row.kind) ? JOB_LABELS[row.kind] : undefined;
  switch (row.reason) {
    case "purchase":
      return { label: purchase ? `Bought · ${dollars(purchase.cents)}` : "Bought", icon: "credit-card" };
    // A reversal shows no money: what went back is the purchase's own figure, on its Bought line's tag.
    case "reversal":
      return { label: "Refund", icon: "rotate-ccw" };
    case "spend":
      return job ?? { label: "Spent", icon: "bot" };
    case "refund":
      return { label: "Returned", icon: job?.icon ?? "undo-2" };
    case "grant":
      return { label: "Gift", icon: "gift" };
    case "expiry":
      return { label: "Expired", icon: "hourglass" };
    case "adjustment":
      return { label: "Corrected", icon: "undo-2" };
    case "write_off":
      return { label: "Written off", icon: "trash-2" };
    default:
      return { label: "Changed", icon: "circle-dashed" };
  }
}

/** One line of History (M4d-13). */
export interface HistoryEntry {
  key: string;
  at: string;
  label: string;
  icon: IconName;
  /** The whole sentence: what a screen reader hears, and the label's tooltip. */
  said: string;
  /** Signed, or null for a purchase that added no credits. */
  amount: number | null;
  /** A purchase's state that no other entry shows, as a short word, or null. */
  tag: string | null;
  /** The purchase this line holds, with its Refund button, or null. */
  purchase: PurchaseView | null;
  /** The ledger row's number, or null for a purchase's own line. */
  row: string | null;
}

/**
 * The tag a purchase's line shows (M4d-13): where its payment stands, from the purchase's own states and exact figures,
 * as the old Purchases list said them. None while simply paid; "Refunded · $10" with the total refunded so far.
 */
function purchaseTag(purchase: PurchaseView): string | null {
  const state = purchaseState(purchase);
  if (state === "Paid") return null;
  if (state === "Refunded" && purchase.refunded) return `Refunded · ${dollars(purchase.refunded.cents)}`;
  return state;
}

/**
 * History as one list (M4d-13): the ledger rows, newest first, with each purchase joined to its "Bought" row, and a
 * purchase with no row among them (not paid yet, never paid, or on a page not read yet) on its own line at its date.
 */
export function historyEntries(rows: CreditRow[], list: AccountPurchases | null): HistoryEntry[] {
  const byId = new Map((list?.purchases ?? []).map((p) => [p.purchase, p]));
  const joined = new Set<string>();
  const entries: HistoryEntry[] = rows.map((row) => {
    const purchase = row.purchase !== undefined ? (byId.get(row.purchase) ?? null) : null;
    const holds = row.reason === "purchase" && purchase !== null && !joined.has(purchase.purchase);
    if (holds) joined.add(purchase.purchase);
    const note = row.note ? refundNote(row.note, row.kind) : creditNote(row);
    const opening = holds ? `You bought ${credits(purchase.credits)} for ${dollars(purchase.cents)}.` : creditSentence(row);
    const lines = [opening, ...(note ? [note] : []), ...(holds ? purchaseDetail(purchase) : [])];
    return { key: row.id, at: row.at, ...creditLabel(row, purchase), said: lines.join(" "), amount: row.amount, tag: holds ? purchaseTag(purchase) : null, purchase: holds ? purchase : null, row: row.id };
  });
  for (const purchase of list?.purchases ?? []) {
    if (joined.has(purchase.purchase)) continue;
    const paid = purchase.state === "paid";
    const opening = paid ? `You bought ${credits(purchase.credits)} for ${dollars(purchase.cents)}.` : `You started buying ${credits(purchase.credits)} for ${dollars(purchase.cents)}.`;
    const entry: HistoryEntry = {
      key: `purchase-${purchase.purchase}`,
      at: purchase.createdAt,
      label: `${paid ? "Bought" : "Purchase"} · ${dollars(purchase.cents)}`,
      icon: "credit-card",
      said: [opening, ...purchaseDetail(purchase)].join(" "),
      amount: paid ? purchase.credits : null,
      tag: purchaseTag(purchase),
      purchase,
      row: null,
    };
    entries.push(entry);
  }
  // Newest first by date; the sort is stable, so entries at the same moment keep the ledger's order.
  return entries.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
}

/** The amount with its sign: "+50", or "−1" with a real minus sign. */
export function signedAmount(amount: number): string {
  return amount > 0 ? `+${amount}` : `−${Math.abs(amount)}`;
}

/** The amount as a screen reader says it, in a sentence. */
export function spokenAmount(amount: number): string {
  return amount > 0 ? `Your balance went up by ${credits(amount)}.` : `Your balance went down by ${credits(Math.abs(amount))}.`;
}

/** What each draft kind's spend was for (M4f-4, M4g-8): both wording drafts, and both argument drafts. */
const SPENT_FOR: Readonly<Record<string, string>> = {
  wording_draft: "You asked AI for a clearer wording.",
  wording_sketch: "You asked AI for a clearer wording.",
  argument_draft: "You asked AI for a new argument.",
  argument_sketch: "You asked AI for a new argument.",
};

/** What a spend was for, under its sentence, when the service names a kind this page says (M4f-4, M4g-8), or null. */
export function creditNote(row: Pick<CreditRow, "reason" | "kind">): string | null {
  return row.reason === "spend" && row.kind !== undefined && Object.hasOwn(SPENT_FOR, row.kind) ? SPENT_FOR[row.kind]! : null;
}
