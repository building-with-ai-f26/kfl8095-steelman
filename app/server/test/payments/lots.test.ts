// Which credits are left of a purchase (K-04, M4d-5; plans/ai-buildout.md §7,
// "Granted credits are spent first"). creditLots reads a person's ledger rows
// in order and says how many granted credits are left, how many of each
// purchase's, any debt, and where each spend's credits came from. Each test
// below is one rule over a small ledger a person can check by eye; the last
// two check the rules' invariant over a few hundred generated ledgers.

import { describe, expect, test } from "vitest";
import { creditLots, type LedgerRow, type Lots } from "../../src/payments/lots.ts";

/** A ledger written by hand: each row gets the next ID. */
function ledger(...rows: Omit<LedgerRow, "id">[]): LedgerRow[] {
  return rows.map((row, index) => ({ id: String(index + 1), ...row }));
}
const grant = (amount: number): Omit<LedgerRow, "id"> => ({ amount, reason: "grant", refundOf: null, purchase: null });
const purchase = (purchase: string, amount: number): Omit<LedgerRow, "id"> => ({ amount, reason: "purchase", refundOf: null, purchase });
const spend = (price: number): Omit<LedgerRow, "id"> => ({ amount: -price, reason: "spend", refundOf: null, purchase: null });
const refund = (spendId: string, price: number): Omit<LedgerRow, "id"> => ({ amount: price, reason: "refund", refundOf: spendId, purchase: null });
const reversal = (purchase: string, credits: number): Omit<LedgerRow, "id"> => ({ amount: -credits, reason: "reversal", refundOf: null, purchase });
const expiry = (purchase: string, credits: number): Omit<LedgerRow, "id"> => ({ amount: -credits, reason: "expiry", refundOf: null, purchase });
const adjustment = (amount: number, purchase: string | null = null): Omit<LedgerRow, "id"> => ({ amount, reason: "adjustment", refundOf: null, purchase });
const writeOff = (amount: number): Omit<LedgerRow, "id"> => ({ amount, reason: "write_off", refundOf: null, purchase: null });

/** What is left, without the spends' sources. */
const left = (lots: Lots) => ({ granted: lots.granted, purchases: lots.purchases, debt: lots.debt });

describe("which credits are left", () => {
  test("M4d-5, K-04: grants go into one pool and each purchase is its own lot", () => {
    const lots = creditLots(ledger(grant(5), purchase("p1", 90), grant(3), purchase("p2", 235)));

    expect(left(lots)).toEqual({ granted: 8, purchases: [{ purchase: "p1", left: 90 }, { purchase: "p2", left: 235 }], debt: 0 });
  });

  test("M4d-5, K-04: a spend takes granted credits first, then the oldest purchase's, and remembers where it took them", () => {
    const lots = creditLots(ledger(grant(5), purchase("p1", 10), purchase("p2", 10), spend(3), spend(8), spend(6)));

    // The 5 granted go first, then p1's 10, and the last spend takes 2 of p2's.
    expect(left(lots)).toEqual({ granted: 0, purchases: [{ purchase: "p1", left: 0 }, { purchase: "p2", left: 8 }], debt: 0 });
    expect(lots.spends).toEqual([
      { spend: "4", granted: 3, purchases: [], refunded: false },
      { spend: "5", granted: 2, purchases: [{ purchase: "p1", credits: 6 }], refunded: false },
      { spend: "6", granted: 0, purchases: [{ purchase: "p1", credits: 4 }, { purchase: "p2", credits: 2 }], refunded: false },
    ]);
  });

  test("M4d-5, K-04: a refund puts a spend's credits back where that spend took them", () => {
    const lots = creditLots(ledger(grant(2), purchase("p1", 10), spend(5), spend(4), refund("3", 5)));

    // The first spend took 2 granted and 3 of p1; the second took 4 of p1. The refund gives 2 and 3 back.
    expect(left(lots)).toEqual({ granted: 2, purchases: [{ purchase: "p1", left: 6 }], debt: 0 });
    expect(lots.spends).toEqual([
      { spend: "3", granted: 0, purchases: [], refunded: true },
      { spend: "4", granted: 0, purchases: [{ purchase: "p1", credits: 4 }], refunded: false },
    ]);
  });

  test("M4d-5, K-04: a reversal takes from its own purchase, and the rest comes from the other lots in spending order and then becomes debt", () => {
    // p1's 10 are spent down to 3, and 2 are granted later. Reversing all 10 takes p1's 3, then the 2 granted, then
    // p2's 4, and 1 is still owed.
    const lots = creditLots(ledger(purchase("p1", 10), purchase("p2", 4), spend(7), grant(2), reversal("p1", 10)));

    expect(left(lots)).toEqual({ granted: 0, purchases: [{ purchase: "p1", left: 0 }, { purchase: "p2", left: 0 }], debt: 1 });
  });

  test("M4d-5, K-04: a debt is paid first by the next credits to arrive", () => {
    const lots = creditLots(ledger(purchase("p1", 10), spend(6), reversal("p1", 10), grant(3), purchase("p2", 90)));

    // The reversal leaves 4 to take and 6 owed. The grant pays 3 of it and p2 pays the last 3.
    expect(left(lots)).toEqual({ granted: 0, purchases: [{ purchase: "p1", left: 0 }, { purchase: "p2", left: 87 }], debt: 0 });
  });

  test("M4d-5, K-04: an expiry takes only its own purchase's credits", () => {
    const lots = creditLots(ledger(grant(5), purchase("p1", 10), purchase("p2", 10), spend(7), expiry("p1", 8)));

    expect(left(lots)).toEqual({ granted: 0, purchases: [{ purchase: "p1", left: 0 }, { purchase: "p2", left: 10 }], debt: 0 });
  });

  test("M4d-5, K-04: an adjustment with a purchase puts credits back in that purchase's lot", () => {
    // A dispute takes back what is left of p1 (8), and winning it gives them back.
    const lots = creditLots(ledger(purchase("p1", 10), purchase("p2", 10), spend(2), reversal("p1", 8), adjustment(8, "p1")));

    expect(left(lots)).toEqual({ granted: 0, purchases: [{ purchase: "p1", left: 8 }, { purchase: "p2", left: 10 }], debt: 0 });
  });

  test("M4d-5, K-04: an adjustment without a purchase joins the granted pool when positive and is taken as a spend is when negative", () => {
    const lots = creditLots(ledger(grant(1), purchase("p1", 10), adjustment(4), adjustment(-7)));

    // +4 makes 5 granted; -7 takes those 5 and 2 of p1. It is no spend, so it has no source listed.
    expect(left(lots)).toEqual({ granted: 0, purchases: [{ purchase: "p1", left: 8 }], debt: 0 });
    expect(lots.spends).toEqual([]);
  });

  test("M4d-5, K-04: a write-off empties every lot and clears any debt", () => {
    expect(left(creditLots(ledger(grant(3), purchase("p1", 10), writeOff(-13))))).toEqual({ granted: 0, purchases: [{ purchase: "p1", left: 0 }], debt: 0 });
    expect(left(creditLots(ledger(purchase("p1", 10), spend(10), reversal("p1", 10), writeOff(10))))).toEqual({ granted: 0, purchases: [{ purchase: "p1", left: 0 }], debt: 0 });
  });

  test("M4d-5, K-04: a reason it doesn't know, or a refund of no spend it has read, is an error rather than a guess", () => {
    expect(() => creditLots(ledger({ amount: 3, reason: "gift", refundOf: null, purchase: null }))).toThrow(/gift/);
    expect(() => creditLots(ledger(grant(3), refund("9", 2)))).toThrow(/9/);
  });
});

/** mulberry32, the small seeded generator shared/src/testing.ts uses for IDs: numbers from 0 up to 1. */
function seeded(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * A ledger the app could write: spends only up to the balance, refunds of spends not yet refunded, reversals and
 * expiries of purchases already made (each purchase expires once), adjustments both ways, and a write-off of the whole
 * balance.
 */
function randomLedger(random: () => number): LedgerRow[] {
  const whole = (most: number) => 1 + Math.floor(random() * most);
  const rows: LedgerRow[] = [];
  const purchases: string[] = [];
  const expired = new Set<string>();
  const unrefunded: LedgerRow[] = [];
  let balance = 0;
  const add = (row: Omit<LedgerRow, "id">) => {
    rows.push({ id: String(rows.length + 1), ...row });
    balance += row.amount;
    return rows.at(-1)!;
  };
  const length = whole(30);
  for (let i = 0; i < length; i++) {
    const roll = random();
    const some = purchases.length > 0 ? purchases[Math.floor(random() * purchases.length)]! : null;
    if (roll < 0.15) add(grant(whole(20)));
    else if (roll < 0.3) {
      const id = `p${purchases.length + 1}`;
      purchases.push(id);
      add(purchase(id, whole(50)));
    } else if (roll < 0.55) {
      if (balance >= 1) unrefunded.push(add(spend(whole(balance))));
    } else if (roll < 0.65) {
      const spent = unrefunded.splice(Math.floor(random() * unrefunded.length), 1)[0];
      if (spent) add(refund(spent.id, -spent.amount));
    } else if (roll < 0.75) {
      if (some) add(reversal(some, whole(40)));
    } else if (roll < 0.82) {
      if (some && !expired.has(some)) {
        // An expiry is written for what is left of its own lot, as the daily job writes it.
        const leftOfIt = creditLots(rows).purchases.find((lot) => lot.purchase === some)!.left;
        if (leftOfIt > 0) {
          expired.add(some);
          add(expiry(some, leftOfIt));
        }
      }
    } else if (roll < 0.9) add(adjustment(random() < 0.5 ? whole(15) : -whole(15), random() < 0.5 ? some : null));
    else if (roll < 0.93) {
      if (balance !== 0) add(writeOff(-balance));
    } else add(grant(whole(5)));
  }
  return rows;
}

describe("the invariant over generated ledgers", () => {
  const ledgers = Array.from({ length: 400 }, (_, seed) => randomLedger(seeded(5000 + seed)));

  test("M4d-5, K-04: the generated set holds every reason, and some of its ledgers owe a debt", () => {
    const reasons = new Set(ledgers.flat().map((row) => row.reason));
    expect([...reasons].sort()).toEqual(["adjustment", "expiry", "grant", "purchase", "refund", "reversal", "spend", "write_off"]);
    expect(ledgers.filter((rows) => creditLots(rows).debt > 0).length).toBeGreaterThan(10);
  });

  test("M4d-5, K-04: granted left plus each purchase's left, less the debt, equals the balance, after every row", () => {
    for (const rows of ledgers) {
      for (let end = 1; end <= rows.length; end++) {
        const lots = creditLots(rows.slice(0, end));
        const balance = rows.slice(0, end).reduce((sum, row) => sum + row.amount, 0);
        const held = lots.granted + lots.purchases.reduce((sum, lot) => sum + lot.left, 0) - lots.debt;
        expect(held, `ledger ${JSON.stringify(rows.slice(0, end))}`).toBe(balance);
      }
    }
  });

  test("M4d-5, K-04: no lot and no debt is ever below zero, a debt is owed only when every lot is empty, and a spend's sources never add up to more than it took", () => {
    for (const rows of ledgers) {
      for (let end = 1; end <= rows.length; end++) {
        const lots = creditLots(rows.slice(0, end));
        expect(lots.granted).toBeGreaterThanOrEqual(0);
        expect(lots.debt).toBeGreaterThanOrEqual(0);
        for (const lot of lots.purchases) expect(lot.left).toBeGreaterThanOrEqual(0);
        if (lots.debt > 0) expect(lots.granted + lots.purchases.reduce((sum, lot) => sum + lot.left, 0)).toBe(0);
        for (const source of lots.spends) {
          const price = -rows.find((row) => row.id === source.spend)!.amount;
          expect(source.granted + source.purchases.reduce((sum, from) => sum + from.credits, 0)).toBeLessThanOrEqual(price);
        }
      }
    }
  });
});
