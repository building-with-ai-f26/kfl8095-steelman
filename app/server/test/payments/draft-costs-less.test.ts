import { afterEach, describe, expect, test } from "vitest";
import { createSeededIds } from "@steelman/shared/testing";
import { chargeLess, grantCredits, refundSpend, spendCredits } from "../../src/credits.ts";
import { createDatabase } from "../../src/db/database.ts";
import type { Db } from "../../src/db/database.ts";
import { marginReport, reportText } from "../../src/payments/margin.ts";
import { PACK_LIST } from "../../src/payments/packs.ts";
import { OPENROUTER_SHARE, cheapestCreditNetValueUsd, notChargedShareOf } from "../../src/payments/pricing.ts";
import { reprice } from "../../src/payments/reprice.ts";
import { priceOf } from "../../src/runner/prices.ts";
import type { Trx } from "../../src/write-path.ts";
import { addAccount, seedBoard } from "../support/board.ts";
import { createTestDatabase } from "../support/database.ts";

// The margin report and the weekly reprice with drafts that cost less than
// their price (K-04, M4d-8, M4j-1, M4j-6; the builder's decision of December
// 21): a draft with Search on that was written without sources in the end
// earned 1 credit, and its whole cost counts. The hand counts are written out
// below. Nothing here reaches OpenRouter.

const NOW = new Date("2026-12-21T06:00:00Z");
const DAY = 86_400_000;
const AT = new Date(NOW.getTime() - 3 * DAY);
const PRICE = priceOf("argument_draft").credits;
const NET = cheapestCreditNetValueUsd(PACK_LIST.packs);
const noList = async (): Promise<Response> => new Response("down", { status: 500 });

type World = { db: Db; owner: Awaited<ReturnType<typeof createTestDatabase>>; board: string; person: string; ids: ReturnType<typeof createSeededIds> };
const open: World[] = [];
afterEach(async () => {
  for (const world of open.splice(0)) {
    await world.db.destroy();
    await world.owner.drop();
  }
});

async function world(seed: number): Promise<World> {
  const owner = await createTestDatabase("less");
  const { migrate } = await import("../../src/db/migrate.ts");
  await migrate(owner.url);
  const url = new URL(owner.url);
  url.searchParams.set("options", "-c role=steelman_app");
  const db = createDatabase(url.href);
  const ids = createSeededIds(seed);
  const seeded = await seedBoard(owner.client, ids);
  const person = await addAccount(owner.client, ids, `payer${seed}`, { confirmed: true });
  await db.transaction().execute((trx) => grantCredits(trx, { account: person, amount: 10_000, causedBy: null, at: new Date(NOW.getTime() - 60 * DAY) }));
  const made = { db, owner, board: seeded.board, person, ids };
  open.push(made);
  return made;
}

/** `n` argument drafts that cost `costUsd` each and ended this way: paid in full, for 1 credit, or given back whole. */
async function drafts(w: World, n: number, costUsd: number, end: "whole" | "less" | "back"): Promise<void> {
  for (let i = 0; i < n; i++) {
    const id = w.ids.itemId();
    await w.db.transaction().execute(async (trx: Trx) => {
      await trx.insertInto("ai_job").values({ id, kind: "argument_draft", board_id: w.board, asked_by: w.person, price: PRICE, price_version: "test", cost_cap_usd: 2, state: "queued", created_at: AT }).execute();
      const spent = await spendCredits(trx, { account: w.person, price: PRICE, job: id, at: AT });
      if (spent.status !== "spent") throw new Error("The test's spend came up short");
      await trx.updateTable("ai_job").set({ spend_entry: spent.entry }).where("id", "=", id).execute();
      await trx.updateTable("ai_job").set({ state: end === "back" ? "failed" : "done", cost_usd: costUsd, ended_at: AT }).where("id", "=", id).execute();
      if (end === "less") await chargeLess(trx, { spend: spent.entry, credits: 1, note: "without_sources", job: id, at: AT });
      if (end === "back") await refundSpend(trx, { spend: spent.entry, note: "failed", job: id, at: AT });
    });
  }
}
const loaded = (costUsd: number, paidJobs: number) => (costUsd * (1 + OPENROUTER_SHARE)) / paidJobs;

describe("a draft that cost 1 credit instead of its price", () => {
  test("K-04, M4d-8, M4j-1: the margin report counts the 1 credit it earned and its whole cost, and a sixth of a charged job in the credits its kind needs", async () => {
    const w = await world(9701);
    await drafts(w, 14, 0.06, "whole");
    await drafts(w, 6, 0.05, "less");
    await drafts(w, 2, 0.04, "back");
    const cost = 14 * 0.06 + 6 * 0.05 + 2 * 0.04;

    const report = await marginReport(w.db, { now: NOW });
    const week = report.week.find((line) => line.kind === "argument_draft")!;
    expect(week).toMatchObject({ jobs: 22, charged: 20, credits: 14 * PRICE + 6, grantedCredits: 14 * PRICE + 6, boughtCredits: 0 });
    expect(week.costUsd).toBeCloseTo(cost, 10);
    const need = report.needs.find((line) => line.kind === "argument_draft")!;
    expect(need).toMatchObject({ jobs: 22, charged: 20 });
    expect(need.loadedCostUsd).toBeCloseTo(loaded(cost, 14 + 6 / PRICE), 10);
    // The multiple is what the credits paid would bring in, over what every job cost.
    expect(need.multiple).toBeCloseTo(((14 * PRICE + 6) * NET) / (cost * (1 + OPENROUTER_SHARE)), 10);
    expect(reportText(report).join(" ")).toContain(`people spent ${14 * PRICE + 6} credits on 20 argument drafts`);
  });

  test("K-04, M4j-6: the weekly reprice judges the same multiple, and pauses a kind whose drafts all cost 1 credit and lose money", async () => {
    const w = await world(9702);
    await drafts(w, 14, 0.06, "whole");
    await drafts(w, 6, 0.05, "less");
    await drafts(w, 2, 0.04, "back");
    const need = (await marginReport(w.db, { now: NOW })).needs.find((line) => line.kind === "argument_draft")!;
    const line = (await reprice(w.db, { now: NOW, fetch: noList, log: () => {} })).lines.find((one) => one.kind === "argument_draft")!;
    expect(line).toMatchObject({ jobs: 22, charged: 20 });
    expect(line.multiple).toBeCloseTo(need.multiple!, 10);

    const losing = await world(9703);
    await drafts(losing, 20, 2 * NET, "less");
    expect((await reprice(losing.db, { now: NOW, fetch: noList, log: () => {} })).lines.find((one) => one.kind === "argument_draft")).toMatchObject({ jobs: 20, charged: 20, reason: "pause", paused: true });
  });

  test("K-04, M4j-1: with no such draft, the share not charged for is what it was", () => {
    expect(notChargedShareOf({ jobs: 34, whole: 30, lessCredits: 0, price: 6 })).toBe(1 - 30 / 34);
    expect(notChargedShareOf({ jobs: 6, whole: 0, lessCredits: 6, price: 6 })).toBeCloseTo(1 - 1 / 6, 12);
  });
});
