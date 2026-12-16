import { renderToString } from "react-dom/server";
import { expect, test } from "vitest";
import type { AccountPurchases, CreditRow, PurchaseView } from "@steelman/shared";
import { CreditList } from "../src/Credits.tsx";
import { HISTORY_FIRST } from "../src/credits.ts";
import { historyOpens, purchaseDetail } from "../src/purchases.ts";

// History on the account page's AI card (K-04, Dec 16): it stays shut unless
// Stripe hasn't answered a refund yet, and a disputed purchase whose credits
// the dispute took back says so, instead of saying the person used them.

const AT = "2026-12-10T12:00:00.000Z";
const purchase = (changes: Partial<PurchaseView> = {}): PurchaseView => ({ purchase: "p1", pack: "pack25", credits: 235, cents: 2500, state: "paid", createdAt: AT, paidAt: AT, unused: 235, refundable: false, ...changes });
const list = (purchases: PurchaseView[], canBuy = true): AccountPurchases => ({ canBuy, packs: [], purchases });

test("K-04: History opens by itself only while Stripe hasn't answered a refund", () => {
  expect(historyOpens(list([purchase({ refundable: true })]))).toBe(false);
  expect(historyOpens(list([purchase({ disputed: true, unused: 0, takenByDispute: 235 })]))).toBe(false);
  expect(historyOpens(list([purchase({ refunded: { credits: 235, cents: 2500 }, unused: 0 })]))).toBe(false);
  expect(historyOpens(list([purchase({ refundable: true }), purchase({ purchase: "p2", refunded: { credits: 90, cents: 1000, unanswered: true } })]))).toBe(true);
});

test("K-04: a disputed purchase whose credits the dispute took back says Steelman took them back, not that the person used them", () => {
  expect(purchaseDetail(purchase({ disputed: true, unused: 0, takenByDispute: 235 }))).toEqual(["This payment is disputed with your bank.", "Steelman took back 235 credits."]);
  expect(purchaseDetail(purchase({ disputed: true, unused: 0, takenByDispute: 1 }))).toEqual(["This payment is disputed with your bank.", "Steelman took back 1 credit."]);
  // With every credit used before the dispute, there was nothing to take back, and the person did use them.
  expect(purchaseDetail(purchase({ disputed: true, unused: 0 }))).toEqual(["This payment is disputed with your bank.", "You used all of these credits."]);
});

// History shows its five newest lines first (K-04, Dec 16): collapsed, the
// list holds 5 lines and no Show more; expanded, every loaded line, and Show
// more while the service has more.

const rows = (n: number): CreditRow[] => Array.from({ length: n }, (_, i) => ({ id: String(n - i), reason: "grant", amount: i + 1, at: new Date(Date.parse(AT) - i * 60_000).toISOString() }));
const lines = (html: string) => html.split("<li ").length - 1;

test("K-04: collapsed, History shows its 5 newest lines and no Show more, and expanded it shows every line and Show more", () => {
  const collapsed = renderToString(<CreditList rows={rows(8)} more busy={false} onMore={() => {}} collapsed />);
  expect(lines(collapsed)).toBe(5);
  expect(collapsed).toContain('data-row="8"');
  expect(collapsed).not.toContain('data-row="3"');
  expect(collapsed).not.toContain("Show more");
  const expanded = renderToString(<CreditList rows={rows(8)} more busy={false} onMore={() => {}} />);
  expect(lines(expanded)).toBe(8);
  expect(expanded).toContain("Show more");
});

test("K-04: History expands by itself only while a refund Stripe hasn't answered is on a line that isn't shown", () => {
  const waiting = purchase({ purchase: "p9", refunded: { credits: 90, cents: 1000, unanswered: true } });
  expect(historyOpens(list([waiting]), new Set(["p9"]))).toBe(false);
  expect(historyOpens(list([waiting]), new Set(["p1"]))).toBe(true);
  expect(HISTORY_FIRST).toBe(5);
});
