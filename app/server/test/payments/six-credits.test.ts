import { afterEach, describe, expect, test } from "vitest";
import { createFakeClock, createSeededIds } from "@steelman/shared/testing";
import { grantCredits } from "../../src/credits.ts";
import { createDatabase } from "../../src/db/database.ts";
import type { Db } from "../../src/db/database.ts";
import { migrate } from "../../src/db/migrate.ts";
import { breakEvenCapUsd, capFor, checkPriceBands, currentPrice, currentPrices, waitingRaises } from "../../src/payments/current-price.ts";
import { PACK_LIST } from "../../src/payments/packs.ts";
import { MULTIPLIER, checkPriceList, cheapestCreditNetValueUsd, loadedCostUsd } from "../../src/payments/pricing.ts";
import { reprice, repriceText } from "../../src/payments/reprice.ts";
import { startJob, stopJob } from "../../src/runner/jobs.ts";
import { PRICE_BANDS, PRICE_LIST } from "../../src/runner/prices.ts";
import { NOON, seedBoard } from "../support/board.ts";
import type { SeededBoard } from "../support/board.ts";
import { createTestDatabase } from "../support/database.ts";

// The builder's decision of December 17, 2026 (K-03, K-04): an AI draft with
// sources costs 6 credits, for a row and for a side, and 6 is the floor. The
// weekly reprice had already written its "hold" rows at the old price of 10,
// on staging, and 10 sits inside the new band. A hold keeps the price in
// effect and never sets one, so those rows don't keep the old price alive.

const KINDS = ["wording_draft", "argument_draft"] as const;
const DAY = 86_400_000;
const at = (days: number) => new Date(new Date(NOON).getTime() + days * DAY);
const noList = async () => new Response("down", { status: 500 });

type World = { db: Db; owner: Awaited<ReturnType<typeof createTestDatabase>>; board: SeededBoard; ids: ReturnType<typeof createSeededIds> };
const open: World[] = [];
afterEach(async () => {
  for (const world of open.splice(0)) {
    await world.db.destroy();
    await world.owner.drop();
  }
});
async function world(seed: number): Promise<World> {
  const owner = await createTestDatabase("six-credits");
  await migrate(owner.url);
  const url = new URL(owner.url);
  url.searchParams.set("options", "-c role=steelman_app");
  const db = createDatabase(url.href);
  const ids = createSeededIds(seed);
  const board = await seedBoard(owner.client, ids);
  await owner.client.query("update board set ai_on = true where id = $1", [board.board]);
  await db.transaction().execute((trx) => grantCredits(trx, { account: board.ben, amount: 30, causedBy: null, at: at(-1) }));
  const made = { db, owner, board, ids };
  open.push(made);
  return made;
}
/** A row as the table holds it, with the old price's cap. */
async function row(w: World, kind: string, credits: number, reason: string, written: Date, { effective = written, paused = false } = {}): Promise<void> {
  await w.owner.client.query("insert into ai_price (kind, credits, cost_cap_usd, effective_at, multiple, reason, paused, created_at) values ($1, $2, 0.75, $3, null, $4, $5, $6)", [kind, credits, effective, reason, paused, written]);
}

describe("the price and its guards", () => {
  test("K-03, K-04: both drafts with sources cost 6 credits, which is their floor, with a cap over the rewrite's worst case of 52¢ and under what 6 credits bring in", () => {
    for (const kind of KINDS) {
      const { credits, costCapUsd, timeCapMinutes, measured } = PRICE_LIST.kinds[kind];
      expect([credits, timeCapMinutes], kind).toEqual([6, 20]);
      expect(costCapUsd, kind).toBeGreaterThanOrEqual(0.52);
      expect(costCapUsd, kind).toBeLessThanOrEqual(breakEvenCapUsd(6));
      expect(6 * cheapestCreditNetValueUsd(PACK_LIST.packs), kind).toBeGreaterThan(MULTIPLIER * loadedCostUsd(measured));
    }
    expect(checkPriceList(PACK_LIST.packs, PRICE_LIST)).toEqual([]);
    expect(checkPriceBands(PACK_LIST.packs, PRICE_LIST)).toEqual([]);
  });

  test("K-04: the band still reaches 20 credits by 2, and no price in it has a cap past its break-even", () => {
    for (const kind of KINDS) {
      expect(PRICE_BANDS[kind]).toEqual({ ceiling: 20, step: 2 });
      for (let credits = 6; credits <= 20; credits += 2) expect(capFor(kind, credits), `${kind} at ${credits}`).toBeLessThanOrEqual(breakEvenCapUsd(credits));
    }
  });
});

describe("rows the reprice wrote at the old price", () => {
  test("K-04: holds at 10 credits don't keep the old price, one kind at a time or all at once", async () => {
    const w = await world(9801);
    for (const kind of KINDS) for (const day of [0, 7]) await row(w, kind, 10, "hold", at(day));
    for (const kind of KINDS) {
      expect(await currentPrice(w.db, kind, at(8))).toMatchObject({ credits: 6, costCapUsd: PRICE_LIST.kinds[kind].costCapUsd, version: PRICE_LIST.version, row: null, paused: false });
      expect((await currentPrices(w.db, at(8)))[kind].credits).toBe(6);
    }
  });

  test("K-04: a raise still sets the price through the holds after it, and a fall after that", async () => {
    const w = await world(9802);
    await row(w, "wording_draft", 12, "raise", at(0), { effective: at(30) });
    await row(w, "wording_draft", 6, "hold", at(7));
    expect((await currentPrice(w.db, "wording_draft", at(29))).credits).toBe(6);
    await row(w, "wording_draft", 12, "hold", at(37));
    expect((await currentPrice(w.db, "wording_draft", at(38))).credits).toBe(12);
    await row(w, "wording_draft", 10, "lower", at(44));
    await row(w, "wording_draft", 10, "hold", at(51));
    expect((await currentPrice(w.db, "wording_draft", at(52))).credits).toBe(10);
  });

  test("K-04: a pause and a resume at the old price still switch the kind off and on, and set no price", async () => {
    const w = await world(9803);
    await row(w, "argument_draft", 10, "pause", at(0), { paused: true });
    expect(await currentPrice(w.db, "argument_draft", at(1))).toMatchObject({ credits: 6, paused: true });
    await row(w, "argument_draft", 10, "resume", at(2));
    expect(await currentPrice(w.db, "argument_draft", at(3))).toMatchObject({ credits: 6, paused: false });
  });

  test("K-04: the next weekly reprice holds at 6, announces nothing, and no one is owed a notice", async () => {
    const w = await world(9804);
    for (const kind of KINDS) await row(w, kind, 10, "hold", at(0));
    const result = await reprice(w.db, { now: at(7), fetch: noList, log: () => {} });
    for (const kind of KINDS) expect(result.lines.find((line) => line.kind === kind)).toMatchObject({ reason: "hold", from: 6, to: 6 });
    expect(repriceText(result).filter((line) => /raised|lowered/.test(line))).toEqual([]);
    expect(await waitingRaises(w.db, at(7))).toEqual([]);
  });
});

describe("jobs around the change", () => {
  test("K-04: a draft started at 10 credits keeps its price and cap and gives back 10, and the next one costs 6", async () => {
    const w = await world(9805);
    const services = { db: w.db, clock: createFakeClock(at(8)), ids: w.ids };
    // The job as it started before the change: its own price, its own cap, and a spend of 10.
    await row(w, "wording_draft", 10, "raise", at(0));
    const before = await startJob(services, { kind: "wording_draft", board: w.board.board, person: w.board.ben, argument: w.board.argument }, () => {});
    expect(before).toMatchObject({ status: "started", job: { price: 10 } });
    const balance = async () => (await w.owner.client.query("select balance from credit_account where account_id = $1", [w.board.ben])).rows[0].balance as number;
    expect(await balance()).toBe(20);
    const after = await startJob(services, { kind: "argument_draft", board: w.board.board, person: w.board.ben, option: w.board.yes }, () => {});
    expect(after).toMatchObject({ status: "started", job: { price: 6 } });
    expect(await balance()).toBe(14);
    await stopJob(services, (before as { job: { job: string } }).job.job, w.board.ben);
    expect(await balance()).toBe(24);
  });

  test("K-04: a page that still shows 10 credits starts nothing and is told the price changed, so no one pays an amount they didn't see", async () => {
    const w = await world(9806);
    const services = { db: w.db, clock: createFakeClock(at(8)), ids: w.ids };
    const refused = await startJob(services, { kind: "wording_draft", board: w.board.board, person: w.board.ben, argument: w.board.argument, credits: 10 }, () => {});
    expect(refused).toMatchObject({ status: "refused", reason: "price_changed" });
  });
});
