import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createDatabase } from "../../src/db/database.ts";
import type { Db } from "../../src/db/database.ts";
import { breakEvenCapUsd, capFor, currentPrice, currentPrices } from "../../src/payments/current-price.ts";
import { PRICE_BANDS, PRICE_LIST } from "../../src/runner/prices.ts";
import { NOON } from "../support/board.ts";
import { useTestDatabase } from "../support/database.ts";

// A kind's price at a time (K-04, M4j-5; plans/build-plan.md, M4j, "The
// bands" and "The cap above the floor"): the latest ai_price row in effect,
// or the floor in prices.ts when there is none, with its cost cap. At the
// floor a kind keeps its decided cap; above it the cap grows in proportion to
// the price and stops at the break-even cap, which is what the credits bring
// in after OpenRouter's fee.

const db = useTestDatabase({ migrated: true });
let appDb: Db;
beforeAll(() => {
  const url = new URL(db.url);
  url.searchParams.set("options", "-c role=steelman_app");
  appDb = createDatabase(url.href);
});
afterAll(async () => {
  await appDb.destroy();
});

const DAY = 86_400_000;
const at = (days: number) => new Date(new Date(NOON).getTime() + days * DAY);
async function addRow(kind: string, credits: number, costCapUsd: number, effective: Date, { reason = "raise", paused = false, written = effective } = {}): Promise<string> {
  const added = await db.client.query(
    "insert into ai_price (kind, credits, cost_cap_usd, effective_at, multiple, reason, paused, created_at) values ($1, $2, $3, $4, 2.9, $5, $6, $7) returning id",
    [kind, credits, costCapUsd, effective, reason, paused, written],
  );
  return String(added.rows[0].id);
}
const cents = (usd: number) => Math.round(usd * 10_000) / 100;

describe("the cap at each price", () => {
  test("M4j-5, K-04: at the floor each kind keeps its decided cap", () => {
    expect(capFor("wording_draft", 10)).toBe(0.75);
    expect(capFor("argument_draft", 10)).toBe(0.75);
    expect(capFor("check", 1)).toBe(0.095);
    expect(capFor("wording_sketch", 1)).toBe(0.09);
    expect(capFor("argument_sketch", 1)).toBe(0.09);
  });

  test("M4j-5, K-04: above the floor the cap grows in proportion: a draft at 12 credits has 90¢, and a draft without sources at 2 has 18¢", () => {
    expect(capFor("wording_draft", 12)).toBe(0.9);
    expect(capFor("argument_draft", 20)).toBe(1.5);
    expect(capFor("wording_sketch", 2)).toBe(0.18);
    expect(capFor("argument_sketch", 2)).toBe(0.18);
  });

  test("M4j-5, K-04: the break-even cap is the credits' net value after OpenRouter's fee: 108.6¢ at 12 credits, 18.1¢ at 2, and 9.05¢ at 1", () => {
    expect(cents(breakEvenCapUsd(12))).toBeCloseTo(108.57, 1);
    expect(cents(breakEvenCapUsd(2))).toBeCloseTo(18.1, 1);
    expect(cents(breakEvenCapUsd(1))).toBeCloseTo(9.05, 1);
  });

  test("M4j-5, K-04: the cap stops at the break-even cap when the proportion would pass it", () => {
    // A cap of 9.5¢ at 1 credit would be 19¢ at 2, past the 18.1¢ that 2 credits bring in, so it stops there.
    const capped = capFor("check", 2, { floor: 1, floorCapUsd: 0.095 });
    expect(capped).toBeLessThanOrEqual(breakEvenCapUsd(2));
    expect(capped).toBeCloseTo(breakEvenCapUsd(2), 3);
  });

  test("M4j-5, K-04: no kind's cap passes its break-even cap anywhere in its band above the floor", () => {
    for (const [kind, band] of Object.entries(PRICE_BANDS)) {
      const floor = PRICE_LIST.kinds[kind as keyof typeof PRICE_BANDS].credits;
      for (let credits = floor + band.step; credits <= band.ceiling; credits += band.step) {
        expect(capFor(kind as keyof typeof PRICE_BANDS, credits), `${kind} at ${credits}`).toBeLessThanOrEqual(breakEvenCapUsd(credits));
      }
    }
  });
});

describe("the price at a time", () => {
  test("M4j-5, K-04: with no rows the price is the floor, with the list's version", async () => {
    const price = await currentPrice(appDb, "argument_sketch", at(0));
    expect(price).toEqual({ kind: "argument_sketch", credits: 1, costCapUsd: 0.09, version: PRICE_LIST.version, row: null, paused: false });
  });

  test("M4j-5, K-04: a row in effect sets the price and the cap, and names itself in the version", async () => {
    const row = await addRow("wording_draft", 12, 0.9, at(1));

    const price = await currentPrice(appDb, "wording_draft", at(2));
    expect(price).toEqual({ kind: "wording_draft", credits: 12, costCapUsd: 0.9, version: `${PRICE_LIST.version}+ai_price-${row}`, row, paused: false });
  });

  test("M4j-5, K-04: a row whose time is still ahead doesn't apply until then", async () => {
    await addRow("argument_draft", 12, 0.9, at(30), { written: at(0) });

    expect((await currentPrice(appDb, "argument_draft", at(29))).credits).toBe(10);
    expect((await currentPrice(appDb, "argument_draft", at(30))).credits).toBe(12);
  });

  test("M4j-5, K-04: a hold written while a raise waits doesn't undo the raise once its date comes", async () => {
    await addRow("check", 1, 0.095, at(100), { reason: "hold", written: at(100) });
    // A raise for the test fixture's sake: the check's band doesn't move, but the table holds whatever was written.
    await addRow("check", 2, 0.18, at(130), { reason: "raise", written: at(100) });
    await addRow("check", 1, 0.095, at(107), { reason: "hold", written: at(107) });

    expect((await currentPrice(appDb, "check", at(120))).credits).toBe(1);
    expect((await currentPrice(appDb, "check", at(131))).credits).toBe(2);
  });

  test("M4j-5, K-04: every kind on the list but the test job has a price, read in one go", async () => {
    const prices = await currentPrices(appDb, at(0));
    expect(Object.keys(prices).sort()).toEqual(Object.keys(PRICE_LIST.kinds).sort());
    expect(prices.test).toMatchObject({ credits: PRICE_LIST.kinds.test.credits, row: null });
  });
});
