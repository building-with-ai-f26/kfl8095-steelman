// Which credits are left of a purchase (K-04, M4d-5; plans/ai-buildout.md §7,
// "Expiry and refunds" and "Granted credits are spent first"; plans/build-plan.md,
// M4d, "Which credits are spent first").
//
// The ledger keeps one balance per person, but a refund, an expiry, and the
// margin report each need to know whose credits are left: a grant's, or which
// purchase's. creditLots works that out by reading a person's ledger rows in
// ID order. It is plain data in and plain data out, with no database, so a
// test can check it over any ledger and every caller gets the same answer.
//
// The rules:
//   * Credits arrive in lots. Every grant goes into one pool of granted
//     credits, and each purchase is its own lot.
//   * A spend takes from the granted pool first, then from the oldest purchase
//     that has credits left, and remembers where it took them. So a bought
//     balance stays whole for the 14 days it can be refunded, and the credits
//     that expire soonest go first.
//   * A refund of a spend (its refund_of names the spend) puts the credits
//     back where that spend took them.
//   * A reversal and an expiry take from their own purchase's lot (the row
//     names it). When one takes more than its lot has left, the rest is taken
//     from the other lots in spending order, and whatever still remains is a
//     debt.
//   * A debt is paid first by the next credits to arrive, whatever they are.
//   * An adjustment that names a purchase puts its credits back into that
//     purchase's lot (a dispute the builder won). A positive adjustment
//     without one joins the granted pool, and a negative one is taken as a
//     spend is.
//   * A write-off empties every lot and clears any debt.
//
// Invariant: granted left + each purchase's left − debt = the balance (the
// sum of the amounts), for every ledger the app writes. A write-off is always
// written for the whole balance (credits.ts), which is what keeps it true
// there.

/** One ledger row as creditLots reads it. `refundOf` is the spend a refund gives back; `purchase` is the purchase a row is for. */
export interface LedgerRow {
  id: string;
  amount: number;
  reason: string;
  refundOf: string | null;
  purchase: string | null;
}

/** What is left of one purchase's credits. */
export interface PurchaseLot {
  purchase: string;
  left: number;
}

/**
 * Where one spend's credits came from: how many were granted and how many from each purchase. A refunded spend gave
 * its credits back, so it says so and lists none. A spend that took more than was left also put the rest into debt,
 * which no lot paid, so its sources can add up to less than its price.
 */
export interface SpendSource {
  spend: string;
  granted: number;
  purchases: { purchase: string; credits: number }[];
  refunded: boolean;
}

/** A person's credits by lot: the granted pool, each purchase's lot oldest first, any debt, and each spend's sources in order. */
export interface Lots {
  granted: number;
  purchases: PurchaseLot[];
  debt: number;
  spends: SpendSource[];
}

/** Works out which credits are left from a person's ledger rows, which must be in ID order. */
export function creditLots(rows: readonly LedgerRow[]): Lots {
  let granted = 0;
  let debt = 0;
  // Each purchase's lot, in the order its credits arrived, which is oldest first.
  const lots = new Map<string, PurchaseLot>();
  const spends = new Map<string, SpendSource>();

  const lotOf = (purchase: string): PurchaseLot => {
    let lot = lots.get(purchase);
    if (!lot) {
      lot = { purchase, left: 0 };
      lots.set(purchase, lot);
    }
    return lot;
  };

  /** Credits that arrive pay any debt first. Answers how many are left over for a lot. */
  const arrive = (credits: number): number => {
    const paid = Math.min(debt, credits);
    debt -= paid;
    return credits - paid;
  };

  /**
   * Takes credits from `first` (a purchase's own lot, if any), then the granted pool, then each purchase oldest first,
   * and puts what no lot had into debt. Answers how many came from where. A negative adjustment that names a purchase
   * takes from that purchase first, as a reversal does.
   */
  const take = (credits: number, first: PurchaseLot | null): Pick<SpendSource, "granted" | "purchases"> => {
    let wanted = credits;
    const from: { purchase: string; credits: number }[] = [];
    const fromLot = (lot: PurchaseLot) => {
      const taken = Math.min(lot.left, wanted);
      if (taken === 0) return;
      lot.left -= taken;
      wanted -= taken;
      const already = from.find((entry) => entry.purchase === lot.purchase);
      if (already) already.credits += taken;
      else from.push({ purchase: lot.purchase, credits: taken });
    };
    if (first) fromLot(first);
    const fromGranted = Math.min(granted, wanted);
    granted -= fromGranted;
    wanted -= fromGranted;
    for (const lot of lots.values()) fromLot(lot);
    debt += wanted;
    return { granted: fromGranted, purchases: from };
  };

  for (const row of rows) {
    switch (row.reason) {
      case "grant":
        granted += arrive(row.amount);
        break;
      case "purchase":
        lotOf(need(row, "purchase")).left += arrive(row.amount);
        break;
      case "spend": {
        const from = take(-row.amount, null);
        spends.set(row.id, { spend: row.id, ...from, refunded: false });
        break;
      }
      case "refund": {
        const source = spends.get(need(row, "refundOf"));
        if (!source) throw new Error(`Ledger row ${row.id} refunds row ${row.refundOf}, which is no spend read before it`);
        // The refund pays any debt first, out of the granted share and then each purchase's, in spending order.
        let back = arrive(row.amount);
        const toGranted = Math.min(source.granted, back);
        granted += toGranted;
        back -= toGranted;
        for (const from of source.purchases) {
          const toLot = Math.min(from.credits, back);
          lotOf(from.purchase).left += toLot;
          back -= toLot;
        }
        // What the spend put into debt, if a write-off has since cleared it, has nowhere of its own to go back to.
        granted += back;
        Object.assign(source, { granted: 0, purchases: [], refunded: true });
        break;
      }
      case "reversal":
      case "expiry":
        take(-row.amount, lotOf(need(row, "purchase")));
        break;
      case "adjustment":
        if (row.amount > 0) {
          const arrived = arrive(row.amount);
          if (row.purchase !== null) lotOf(row.purchase).left += arrived;
          else granted += arrived;
        } else take(-row.amount, row.purchase !== null ? lotOf(row.purchase) : null);
        break;
      case "write_off":
        granted = 0;
        debt = 0;
        for (const lot of lots.values()) lot.left = 0;
        break;
      default:
        throw new Error(`Ledger row ${row.id} has the reason ${row.reason}, which creditLots doesn't know`);
    }
  }

  return { granted, purchases: [...lots.values()].map((lot) => ({ ...lot })), debt, spends: [...spends.values()] };
}

/** The row's purchase or refunded spend, which its reason needs. */
function need(row: LedgerRow, field: "purchase" | "refundOf"): string {
  const value = row[field];
  if (value === null) throw new Error(`Ledger row ${row.id} (${row.reason}) names no ${field === "purchase" ? "purchase" : "spend"}`);
  return value;
}
