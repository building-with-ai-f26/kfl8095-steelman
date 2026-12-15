import { renderToString } from "react-dom/server";
import { expect, test } from "vitest";
import type { AccountPurchases, CreditRow, PackView, PurchaseView } from "@steelman/shared";
import { CreditList } from "../src/Credits.tsx";
import { creditLabel, creditSentence, historyEntries } from "../src/credits.ts";
import { historyDate } from "../src/when.ts";
import { bonusName, historyOpens, packBonus, packBuyName } from "../src/purchases.ts";

// The account page's AI card (K-04, K-01, M-07, M4d-10): the Buy credits
// dialog's rows and badges, and the folded History, whose entries each show a
// label of one to three words and keep the full sentence for screen readers
// and for the hover title (AGENTS.md rule 13).

const PACKS: PackView[] = [
  { id: "pack10", cents: 1000, credits: 90 },
  { id: "pack25", cents: 2500, credits: 235 },
  { id: "pack50", cents: 5000, credits: 495 },
];
const AT = "2026-12-10T12:00:00.000Z";
const row = (reason: CreditRow["reason"], amount: number, more: Partial<CreditRow> = {}): CreditRow => ({ id: `${reason}${amount}`, reason, amount, at: AT, ...more });
const purchase = (changes: Partial<PurchaseView> = {}): PurchaseView => ({ purchase: "p1", pack: "pack10", credits: 90, cents: 1000, state: "paid", createdAt: AT, paidAt: AT, unused: 90, refundable: false, ...changes });
const list = (purchases: PurchaseView[], canBuy = true): AccountPurchases => ({ canBuy, packs: PACKS, purchases });

test("M4d-10, K-04: a pack's badge is how many more credits each dollar buys than in the cheapest pack, to the nearest whole percent", () => {
  expect(packBonus(PACKS[0]!, PACKS)).toBe(0);
  // 235 / 25 = 9.4 credits a dollar against 9: 4.4% more.
  expect(packBonus(PACKS[1]!, PACKS)).toBe(4);
  // 495 / 50 = 9.9 against 9: 10% more.
  expect(packBonus(PACKS[2]!, PACKS)).toBe(10);
  expect(packBonus({ id: "a", cents: 1000, credits: 105 }, [{ id: "b", cents: 1000, credits: 100 }, { id: "a", cents: 1000, credits: 105 }])).toBe(5);
  // A pack that gives fewer credits a dollar has no badge.
  expect(packBonus({ id: "c", cents: 2000, credits: 170 }, [...PACKS, { id: "c", cents: 2000, credits: 170 }])).toBe(0);
});

test("M4d-10, K-04: a badge's accessible name and a price button's name are whole sentences", () => {
  expect(bonusName(5)).toBe("This pack gives 5% more credits for each dollar.");
  expect(bonusName(10)).toBe("This pack gives 10% more credits for each dollar.");
  expect(packBuyName(PACKS[0]!)).toBe("Buy 90 credits for $10.");
  expect(packBuyName({ id: "one", cents: 11, credits: 1 })).toBe("Buy 1 credit for $0.11.");
});

test("M4d-10, K-04: each kind of ledger row has a short label and an icon", () => {
  const labels = (["purchase", "reversal", "spend", "refund", "grant", "expiry", "adjustment", "write_off"] as const).map((reason) => creditLabel(row(reason, 1)).label);
  // Since M4d-13 a grant is a "Gift".
  expect(labels).toEqual(["Bought", "Refund", "Spent", "Returned", "Gift", "Expired", "Corrected", "Written off"]);
  for (const label of labels) expect(label.split(" ").length).toBeLessThanOrEqual(3);
  expect(creditLabel({ ...row("grant", 1), reason: "something_new" as CreditRow["reason"] }).label).toBe("Changed");
});

test("M4d-10, K-04: History shows each entry's label, and keeps its full sentence for screen readers and as its title", () => {
  const html = renderToString(<CreditList rows={[row("reversal", -90), row("purchase", 90), row("spend", -1), row("grant", 50)]} more={false} busy={false} onMore={() => {}} />);
  for (const label of ["Refund", "Bought", "Spent", "Gift"]) expect(html).toContain(`>${label}</span>`);
  const reversal = creditSentence(row("reversal", -90));
  expect(reversal).toBe("Steelman took back 90 credits because money went back to your card.");
  expect(html).toContain(`<span class="sm-sr">${reversal}</span>`);
  // The label is for the eye, with the sentence as its tooltip (since M4d-13 the app's own, which a tap shows too); a
  // screen reader hears the sentence once, from the hidden span, so the entry itself carries no title. The date keeps
  // its own title, the full date, as before M4d-10.
  expect(html).toContain(`<span aria-hidden="true" data-tooltip="${reversal}">Refund</span>`);
  expect(html.split(reversal)).toHaveLength(3);
  expect(html).not.toMatch(/<li[^>]*title=/);
  expect(html).toMatch(/<time[^>]*title="[^"]*2026[^"]*"/);
});

test("M4d-10, K-04: History opens by itself while a purchase can be refunded, or a refund or a dispute is under way", () => {
  expect(historyOpens(null)).toBe(false);
  expect(historyOpens(list([]))).toBe(false);
  expect(historyOpens(list([purchase()]))).toBe(false);
  expect(historyOpens(list([purchase({ refundable: true })]))).toBe(true);
  // Where buying is off there is no Refund button to show.
  expect(historyOpens(list([purchase({ refundable: true })], false))).toBe(false);
  expect(historyOpens(list([purchase({ refunded: { credits: 90, cents: 1000, unanswered: true } })]))).toBe(true);
  expect(historyOpens(list([purchase({ disputed: true })]))).toBe(true);
  expect(historyOpens(list([purchase({ refunded: { credits: 90, cents: 1000 } })]))).toBe(false);
});

// History is one list (K-04, M4d-13): each purchase lives on its "Bought"
// entry's line, with its price, a tag for a state no other entry shows, and
// its sentences in the entry's full sentence; a purchase with no credit entry
// yet gets its own line at its date.

const entriesOf = (rows: CreditRow[], purchases: PurchaseView[], canBuy = true) => historyEntries(rows, list(purchases, canBuy));
const bought = (id: string, at = AT): CreditRow => ({ id: `b${id}`, reason: "purchase", amount: 235, at, purchase: id });

test("M4d-13, K-04: a date shows its year only when it isn't this year", () => {
  const now = new Date("2026-12-15T12:00:00.000Z");
  expect(historyDate("2026-11-16T12:00:00.000Z", now)).toBe("Nov 16");
  expect(historyDate("2025-06-01T12:00:00.000Z", now)).toBe("Jun 1, 2025");
});

test("M4d-13, K-04: an AI job's entry names the job with its icon, a credit back keeps Returned with the job's icon, and a grant is a Gift", () => {
  const kinds = { check: ["Check", "file-check"], wording_draft: ["Wording", "arrow-left-right"], argument_draft: ["Argument", "arrow-up-down"], test: ["Test", "bot"] };
  for (const [kind, [label, icon]] of Object.entries(kinds)) {
    expect(creditLabel({ ...row("spend", -1), kind })).toEqual({ label, icon });
    expect(creditLabel({ ...row("refund", 1), kind })).toEqual({ label: "Returned", icon });
  }
  expect(creditLabel(row("spend", -1))).toEqual({ label: "Spent", icon: "bot" });
  expect(creditLabel(row("refund", 1))).toEqual({ label: "Returned", icon: "undo-2" });
  expect(creditLabel(row("grant", 5))).toEqual({ label: "Gift", icon: "gift" });
});

test("M4d-13, K-04: a paid purchase's Bought line has its price and its sentences in its full sentence, and no tag", () => {
  const p = purchase({ purchase: "p1", credits: 235, cents: 2500, unused: 233, creditsExpireAt: "2027-11-16T12:00:00.000Z", refundable: true });
  const [entry] = entriesOf([bought("p1")], [p]);
  expect(entry!.label).toBe("Bought · $25");
  expect(entry!.tag).toBeNull();
  expect(entry!.purchase).toEqual(p);
  expect(entry!.said).toBe("You bought 235 credits. 233 of these 235 credits are unused. They expire on Nov 16, 2027.");
});

test("M4d-13, K-04: a refund's entry shows the money, a dispute's says Dispute, and the Bought line says what is under way", () => {
  const refunded = purchase({ purchase: "p1", unused: 0, refunded: { credits: 90, cents: 1000 } });
  const reversal: CreditRow = { id: "r1", reason: "reversal", amount: -90, at: AT, purchase: "p1" };
  const [back, line] = entriesOf([reversal, { ...bought("p1"), amount: 90 }], [refunded]);
  expect(back!.label).toBe("Refund · $10");
  expect(back!.said).toBe("Steelman took back 90 credits because money went back to your card.");
  expect(line!.tag).toBeNull();
  expect(line!.said).toContain("Stripe is returning $10 to your card for 90 credits.");
  // A partial refund's money is the share of the price, as the service works it out.
  expect(entriesOf([{ ...reversal, amount: -60 }], [purchase({ purchase: "p1", unused: 30, refunded: { credits: 50, cents: 555 } })])[0]!.label).toBe("Refund · $6.66");

  expect(entriesOf([bought("p1")], [purchase({ purchase: "p1", refunded: { credits: 90, cents: 1000, unanswered: true } })])[0]!.tag).toBe("Refunding");
  const disputed = purchase({ purchase: "p1", disputed: true, unused: 0 });
  const [dispute, disputedLine] = entriesOf([reversal, bought("p1")], [disputed]);
  expect(dispute!.label).toBe("Dispute · $10");
  expect(disputedLine!.tag).toBe("Disputed");
  expect(disputedLine!.said).toContain("This payment is disputed with your bank.");
});

test("M4d-13, K-04: a purchase with no credit entry yet gets its own line at its date, saying where it stands", () => {
  const started = purchase({ purchase: "p2", state: "started", paidAt: null, unused: undefined, createdAt: "2026-12-11T12:00:00.000Z" });
  const expired = purchase({ purchase: "p3", state: "expired", paidAt: null, unused: undefined, createdAt: "2026-12-09T12:00:00.000Z" });
  const entries = entriesOf([row("grant", 5)], [started, expired]);
  expect(entries.map((e) => e.label)).toEqual(["Purchase · $10", "Gift", "Purchase · $10"]);
  expect(entries[0]!.tag).toBe("Not finished");
  expect(entries[0]!.amount).toBeNull();
  expect(entries[0]!.said).toBe("You started buying 90 credits for $10. Stripe hasn’t confirmed this payment.");
  expect(entries[2]!.tag).toBe("Not paid");
  expect(entries[2]!.said).toBe("You started buying 90 credits for $10. The payment wasn’t finished, so nothing was charged.");
});

test("M4d-13, K-04: History's entries print none of a purchase's sentences, and hear each once", () => {
  const p = purchase({ purchase: "p1", credits: 235, cents: 2500, unused: 233, creditsExpireAt: "2027-11-16T12:00:00.000Z", refundable: true });
  const html = renderToString(<CreditList rows={[bought("p1")]} purchases={list([p])} more={false} busy={false} onMore={() => {}} />);
  expect(html).not.toContain("Purchases");
  expect(html.match(/<ul/g)).toHaveLength(1);
  for (const sentence of ["233 of these 235 credits are unused.", "They expire on Nov 16, 2027."]) {
    // Once in the hidden span and once in the label's tooltip, never as text of its own.
    expect(html.split(sentence)).toHaveLength(3);
    expect(html).not.toMatch(new RegExp(`<small>${sentence}`));
  }
  expect(html).toContain(">Bought · $25</span>");
  expect(html).toMatch(/<button[^>]*class="sm-button sm-refund[^"]*"[^>]*aria-label="Refund 233 credits from Dec 10, 2026"/);
});
