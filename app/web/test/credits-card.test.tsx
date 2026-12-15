import { renderToString } from "react-dom/server";
import { expect, test } from "vitest";
import type { AccountPurchases, CreditRow, PackView, PurchaseView } from "@steelman/shared";
import { CreditList } from "../src/Credits.tsx";
import { creditLabel, creditSentence } from "../src/credits.ts";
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
  expect(labels).toEqual(["Bought", "Refund", "Spent", "Returned", "From the builder", "Expired", "Corrected", "Written off"]);
  for (const label of labels) expect(label.split(" ").length).toBeLessThanOrEqual(3);
  expect(creditLabel({ ...row("grant", 1), reason: "something_new" as CreditRow["reason"] }).label).toBe("Changed");
});

test("M4d-10, K-04: History shows each entry's label, and keeps its full sentence for screen readers and as its title", () => {
  const html = renderToString(<CreditList rows={[row("reversal", -90), row("purchase", 90), row("spend", -1), row("grant", 50)]} more={false} busy={false} onMore={() => {}} />);
  for (const label of ["Refund", "Bought", "Spent", "From the builder"]) expect(html).toContain(`>${label}</span>`);
  const reversal = creditSentence(row("reversal", -90));
  expect(reversal).toBe("Steelman took back 90 credits because money went back to your card.");
  expect(html).toContain(`<span class="sm-sr">${reversal}</span>`);
  // The label is for the eye, with the sentence as its hover title; a screen reader hears the sentence once, from the
  // hidden span, so the entry itself carries no title. The date keeps its own title, the full date, as before M4d-10.
  expect(html).toContain(`<span aria-hidden="true" title="${reversal}">Refund</span>`);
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
