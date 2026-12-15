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

test("M4d-13, K-04: a paid purchase's Bought line has its price, and its sentence says the price, the unused credits, and the expiry", () => {
  const p = purchase({ purchase: "p1", credits: 235, cents: 2500, unused: 233, creditsExpireAt: "2027-11-16T12:00:00.000Z", refundable: true });
  const [entry] = entriesOf([bought("p1")], [p]);
  expect(entry!.label).toBe("Bought · $25");
  expect(entry!.tag).toBeNull();
  expect(entry!.purchase).toEqual(p);
  expect(entry!.said).toBe("You bought 235 credits for $25. 233 of these 235 credits are unused. They expire on Nov 16, 2027.");
});

// The second reader's findings: a reversal line shows no money, and the Bought line's tag carries the purchase's money
// state from the purchase's own exact figures, as the old Purchases list did.
const reversal = (amount: number, id = "r1"): CreditRow => ({ id, reason: "reversal", amount, at: AT, purchase: "p1" });
const tagAndSaid = (p: PurchaseView, rows: CreditRow[] = [bought("p1")]) => {
  const entries = entriesOf(rows, [p]);
  for (const each of entries) if (each.row !== null && rows.find((r) => r.id === each.row)?.reason === "reversal") expect(each.label).toBe("Refund");
  const line = entries.find((each) => each.purchase !== null)!;
  return { tag: line.tag, said: line.said, entries };
};

test("M4d-13, K-04: a reversal's line says Refund with its credits and no money", () => {
  const { entries } = tagAndSaid(purchase({ refunded: { credits: 90, cents: 1000 }, unused: 0 }), [reversal(-90), { ...bought("p1"), amount: 90 }]);
  expect(entries[0]!.label).toBe("Refund");
  expect(entries[0]!.label).not.toMatch(/\$/);
  expect(entries[0]!.amount).toBe(-90);
  expect(entries[0]!.said).toBe("Steelman took back 90 credits because money went back to your card.");
});

test("M4d-13, K-04: the Bought line's tag says Refunding, Refunded with the exact total, or Disputed, and its sentence says the same", () => {
  // A whole refund.
  const whole = tagAndSaid(purchase({ refunded: { credits: 90, cents: 1000 }, unused: 0 }), [reversal(-90), bought("p1")]);
  expect(whole.tag).toBe("Refunded · $10");
  expect(whole.said.split("Stripe is returning $10 to your card for 90 credits.")).toHaveLength(2);
  // Two part refunds: the purchase's own total, never a share worked out here.
  const parts = tagAndSaid(purchase({ refunded: { credits: 50, cents: 555 }, unused: 40 }), [reversal(-20, "r2"), reversal(-30), bought("p1")]);
  expect(parts.tag).toBe("Refunded · $5.55");
  // A refund that took no credits still says what went back.
  expect(tagAndSaid(purchase({ refunded: { credits: 0, cents: 300 }, unused: 0 })).tag).toBe("Refunded · $3");
  // One still waiting on Stripe.
  expect(tagAndSaid(purchase({ refunded: { credits: 90, cents: 1000, unanswered: true }, unused: 0 })).tag).toBe("Refunding");
  // A dispute that took the 30 unused of 90 credits: the bank's money isn't worked out here, and the line says Disputed.
  const dispute = tagAndSaid(purchase({ disputed: true, unused: 0 }), [reversal(-30), bought("p1")]);
  expect(dispute.tag).toBe("Disputed");
  expect(dispute.said).toContain("This payment is disputed with your bank.");
  expect(dispute.entries.map((e) => e.label).join(" ")).not.toContain("$3.33");
  // A dispute after a refund, and a dispute won or lost: the old list said Disputed for each, since a purchase names no outcome.
  expect(tagAndSaid(purchase({ disputed: true, refunded: { credits: 40, cents: 444 }, unused: 0 }), [reversal(-50, "r2"), reversal(-40), bought("p1")]).tag).toBe("Disputed");
  expect(tagAndSaid(purchase({ disputed: true, unused: 30 }), [{ id: "a1", reason: "adjustment", amount: 30, at: AT, purchase: "p1" }, reversal(-30), bought("p1")]).tag).toBe("Disputed");
});

test("M4d-13, K-04: History is in date order, newest first, after Show more adds older rows", () => {
  const old = purchase({ purchase: "p9", state: "started", paidAt: null, unused: undefined, createdAt: "2026-12-05T12:00:00.000Z" });
  const rows = [row("grant", 5, { id: "3", at: "2026-12-10T12:00:00.000Z" }), row("spend", -1, { id: "2", at: "2026-12-08T12:00:00.000Z" }), row("grant", 7, { id: "1", at: "2026-12-01T12:00:00.000Z" })];
  expect(entriesOf(rows, [old]).map((e) => e.at)).toEqual(["2026-12-10T12:00:00.000Z", "2026-12-08T12:00:00.000Z", "2026-12-05T12:00:00.000Z", "2026-12-01T12:00:00.000Z"]);
  // Entries at the same moment keep the ledger's order.
  const same = [row("grant", 1, { id: "b" }), row("grant", 2, { id: "a" })];
  expect(entriesOf(same, []).map((e) => e.row)).toEqual(["b", "a"]);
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
  const html = renderToString(<CreditList rows={[bought("p1")]} purchases={list([p])} more={false} busy={false} onMore={() => {}} now={new Date("2026-12-15T12:00:00.000Z")} />);
  expect(html).toContain(">Dec 10</time>");
  expect(html).not.toContain("Purchases");
  expect(html.match(/<ul/g)).toHaveLength(1);
  for (const sentence of ["You bought 235 credits for $25.", "233 of these 235 credits are unused.", "They expire on Nov 16, 2027."]) {
    // Once in the hidden span and once in the label's tooltip, never as text of its own.
    expect(html.split(sentence)).toHaveLength(3);
    expect(html).not.toMatch(new RegExp(`<small>${sentence}`));
  }
  expect(html).toContain(">Bought · $25</span>");
  expect(html).toMatch(/<button[^>]*class="sm-button sm-refund[^"]*"[^>]*aria-label="Refund 233 credits from Dec 10, 2026"/);
});
