import { afterEach, describe, expect, test } from "vitest";
import { createFakeClock, createSeededIds } from "@steelman/shared/testing";
import { grantCredits, refundSpend, spendCredits } from "../../src/credits.ts";
import { createDatabase } from "../../src/db/database.ts";
import type { Db } from "../../src/db/database.ts";
import { dailySeverity } from "../../src/jobs/daily.ts";
import { runOperator } from "../../src/jobs/operator.ts";
import { capFor, currentPrice, waitingRaises } from "../../src/payments/current-price.ts";
import { PACK_LIST } from "../../src/payments/packs.ts";
import { OPENROUTER_SHARE, cheapestCreditNetValueUsd } from "../../src/payments/pricing.ts";
import { effectiveDayOfRaise, reprice } from "../../src/payments/reprice.ts";
import { buildMarginEmail } from "../../src/payments/report-email.ts";
import { startJob } from "../../src/runner/jobs.ts";
import type { Trx } from "../../src/write-path.ts";
import { addAccount, seedBoard } from "../support/board.ts";
import { createTestDatabase } from "../support/database.ts";

// The second reader's findings on the weekly reprice (K-04, M4j-5, M4j-6,
// M4j-8). A row the reprice wrote never outranks prices.ts's band or cap; a
// kind that gives back every job's credits still switches itself off; a rise
// begins at 12:00 UTC on the day the notice names; a price moves at most once
// in 6 days; and a failed reprice is logged as a warning. Every list here is
// recorded; nothing reaches OpenRouter.

const MONDAY = new Date("2026-12-21T06:00:00Z");
const DAY = 86_400_000;
const later = (days: number, from = MONDAY) => new Date(from.getTime() + days * DAY);
const NET = cheapestCreditNetValueUsd(PACK_LIST.packs);
const costFor = (multiple: number, credits: number) => (credits * NET) / (multiple * (1 + OPENROUTER_SHARE));
const listFetch = async (): Promise<Response> => new Response(JSON.stringify({ data: [] }), { status: 200 });

type World = { db: Db; owner: Awaited<ReturnType<typeof createTestDatabase>>; seeded: Awaited<ReturnType<typeof seedBoard>>; person: string; ids: ReturnType<typeof createSeededIds> };
const open: World[] = [];
afterEach(async () => {
  for (const world of open.splice(0)) {
    await world.db.destroy();
    await world.owner.drop();
  }
});

async function world(seed: number): Promise<World> {
  const owner = await createTestDatabase("reprice_second");
  const { migrate } = await import("../../src/db/migrate.ts");
  await migrate(owner.url);
  const url = new URL(owner.url);
  url.searchParams.set("options", "-c role=steelman_app");
  const db = createDatabase(url.href);
  const ids = createSeededIds(seed);
  const seeded = await seedBoard(owner.client, ids);
  const person = await addAccount(owner.client, ids, `payer${seed}`, { confirmed: true });
  await db.transaction().execute((trx) => grantCredits(trx, { account: person, amount: 10_000, causedBy: null, at: later(-60) }));
  const made = { db, owner, seeded, person, ids };
  open.push(made);
  return made;
}

async function addJobs(w: World, kind: string, n: number, { costUsd, credits = 10, refunded = 0 }: { costUsd: number; credits?: number; refunded?: number }) {
  const at = later(-3);
  for (let i = 0; i < n; i++) {
    const id = w.ids.itemId();
    await w.db.transaction().execute(async (trx: Trx) => {
      await trx.insertInto("ai_job").values({ id, kind, board_id: w.seeded.board, asked_by: w.person, price: credits, price_version: "second-reader", cost_cap_usd: 2, state: "queued", created_at: at }).execute();
      const spent = await spendCredits(trx, { account: w.person, price: credits, job: id, at });
      if (spent.status !== "spent") throw new Error("The test's spend came up short");
      await trx.updateTable("ai_job").set({ spend_entry: spent.entry }).where("id", "=", id).execute();
      await trx.updateTable("ai_job").set({ state: i < refunded ? "failed" : "done", cost_usd: costUsd, ended_at: at }).where("id", "=", id).execute();
      if (i < refunded) await refundSpend(trx, { spend: spent.entry, note: "failed", job: id, at });
    });
  }
}
async function addRow(w: World, kind: string, credits: number, costCapUsd: number, effective: Date, reason = "raise") {
  await w.owner.client.query("insert into ai_price (kind, credits, cost_cap_usd, effective_at, multiple, reason, paused, created_at) values ($1, $2, $3, $4, 2.9, $5, false, $4)", [kind, credits, costCapUsd, effective, reason]);
}
const rowCount = async (w: World) => (await w.owner.client.query("select count(*)::int as n from ai_price")).rows[0].n as number;

describe("a row never outranks prices.ts", () => {
  test("M4j-5, K-04: a row above the band's ceiling is read at the ceiling, and one under the floor at the floor", async () => {
    const w = await world(9701);
    await addRow(w, "wording_draft", 30, 2.25, later(-1));
    await addRow(w, "argument_draft", 8, 0.6, later(-1));

    expect(await currentPrice(w.db, "wording_draft", MONDAY)).toMatchObject({ credits: 20, costCapUsd: capFor("wording_draft", 20) });
    expect(await currentPrice(w.db, "argument_draft", MONDAY)).toMatchObject({ credits: 10, costCapUsd: 0.75 });
  });

  test("M4j-5, K-04: the cap is the one prices.ts gives the price, never the row's stored cap, and a new start stores it while a started job keeps its own", async () => {
    const w = await world(9702);
    await w.owner.client.query("update board set ai_on = true where id = $1", [w.seeded.board]);
    await w.db.transaction().execute((trx) => grantCredits(trx, { account: w.seeded.ben, amount: 40, causedBy: null, at: later(-60) }));
    const services = { db: w.db, clock: createFakeClock(MONDAY), ids: w.ids };
    const before = await startJob(services, { kind: "wording_sketch", board: w.seeded.board, person: w.seeded.ben, argument: w.seeded.argument }, () => {});
    expect(before).toMatchObject({ status: "started" });
    // A row written with a cap that prices.ts no longer gives: 2 credits with a stored cap of 50¢.
    await addRow(w, "wording_sketch", 2, 0.5, MONDAY);

    expect(await currentPrice(w.db, "wording_sketch", MONDAY)).toMatchObject({ credits: 2, costCapUsd: 0.18 });
    const after = await startJob(services, { kind: "argument_sketch", board: w.seeded.board, person: w.seeded.ben, option: w.seeded.yes }, () => {});
    await addRow(w, "argument_sketch", 2, 0.5, MONDAY);
    const third = await startJob(services, { kind: "argument_sketch", board: w.seeded.board, person: w.seeded.ben, option: w.seeded.no }, () => {});
    expect(after).toMatchObject({ status: "started" });
    expect(third).toMatchObject({ status: "started" });
    const cap = async (job: string) => (await w.owner.client.query("select price, cost_cap_usd from ai_job where id = $1", [job])).rows[0];
    expect(await cap((third as { job: { job: string } }).job.job)).toEqual({ price: 2, cost_cap_usd: "0.18" });
    expect(await cap((before as { job: { job: string } }).job.job)).toEqual({ price: 1, cost_cap_usd: "0.09" });
  });

  test("M4j-7, K-04: a waiting raise above the ceiling is announced at the ceiling", async () => {
    const w = await world(9703);
    await addRow(w, "wording_draft", 30, 2.25, later(20));
    expect(await waitingRaises(w.db, MONDAY)).toEqual([{ kind: "wording_draft", credits: 20, from: later(20) }]);
  });
});

describe("a kind that gives back every credit", () => {
  test("M4j-8, K-04: 20 jobs with a cost and none charged switch the kind off", async () => {
    const w = await world(9704);
    await addJobs(w, "wording_draft", 20, { costUsd: 0.05, refunded: 20 });

    const result = await reprice(w.db, { now: MONDAY, fetch: listFetch, log: () => {} });

    expect(result.lines.find((line) => line.kind === "wording_draft")).toMatchObject({ reason: "pause", paused: true, charged: 0 });
    const email = await buildMarginEmail({ db: w.db, now: MONDAY, fetch: listFetch, named: ["example/none"], reprice: result });
    expect(email.decisions).toContain("The wording draft gave back the credits of all 20 of its jobs, which cost 5.0¢ each on average, so Steelman turned the wording draft off.");
  });

  test("M4j-8, K-04: no jobs, and 20 uncharged jobs that cost nothing, still hold", async () => {
    const w = await world(9705);
    await addJobs(w, "argument_draft", 20, { costUsd: 0, refunded: 20 });

    const result = await reprice(w.db, { now: MONDAY, fetch: listFetch, log: () => {} });

    expect(result.lines.find((line) => line.kind === "argument_draft")).toMatchObject({ reason: "hold", paused: false });
    expect(result.lines.find((line) => line.kind === "wording_draft")).toMatchObject({ reason: "hold", paused: false, jobs: 0 });
  });
});

describe("when a rise begins", () => {
  test("M4j-6, K-04: a rise begins at 12:00 UTC on the first day at least 30 days after the run, for a run at 02:00 or at 23:00 UTC", () => {
    expect(effectiveDayOfRaise(new Date("2026-12-21T02:00:00Z"))).toEqual(new Date("2027-01-20T12:00:00Z"));
    expect(effectiveDayOfRaise(new Date("2026-12-21T23:00:00Z"))).toEqual(new Date("2027-01-21T12:00:00Z"));
    expect(effectiveDayOfRaise(new Date("2026-12-21T12:00:00Z"))).toEqual(new Date("2027-01-20T12:00:00Z"));
  });

  test("M4j-6, K-04: in every zone from UTC−12 to UTC+12 the rise never begins before the day the notice names", () => {
    for (const run of ["2026-12-21T02:00:00Z", "2026-12-21T23:00:00Z"]) {
      const from = effectiveDayOfRaise(new Date(run));
      const named = from.toISOString().slice(0, 10);
      for (let offset = -12; offset <= 12; offset++) {
        const local = new Date(from.getTime() + offset * 3_600_000).toISOString().slice(0, 10);
        // Local midnight at the start of the named day, in this zone, is at or before the rise.
        expect(local >= named, `UTC${offset}`).toBe(true);
        if (offset < 12) expect(local, `UTC${offset}`).toBe(named);
      }
    }
  });

  test("M4j-6, K-04: the reprice writes the raise at that time", async () => {
    const w = await world(9706);
    await addJobs(w, "wording_draft", 20, { costUsd: costFor(2.9, 10) });
    const result = await reprice(w.db, { now: new Date("2026-12-21T23:00:00Z"), fetch: listFetch, log: () => {} });
    expect(result.lines.find((line) => line.kind === "wording_draft")).toMatchObject({ reason: "raise", effectiveAt: new Date("2027-01-21T12:00:00Z") });
  });
});

describe("a price moves at most once in 6 days", () => {
  test("M4j-6, K-04: Monday's run and then a reprice on Tuesday writes nothing on Tuesday, and says so", async () => {
    const w = await world(9707);
    await addRow(w, "argument_draft", 14, 1.05, later(-40));
    await w.owner.client.query("update ai_price set multiple = 4.6 where kind = 'argument_draft'");
    await addJobs(w, "argument_draft", 20, { costUsd: costFor(4.6, 14), credits: 14 });

    const monday = await reprice(w.db, { now: MONDAY, fetch: listFetch, log: () => {} });
    expect(monday.lines.find((line) => line.kind === "argument_draft")).toMatchObject({ reason: "lower", to: 12, written: true });
    const rows = await rowCount(w);

    const tuesday = await runOperator(w.db, createFakeClock(later(1)), { command: "reprice" }, { reprice: { fetch: listFetch } });
    expect(tuesday.sentence.split("\n")).toContain("Steelman repriced less than 6 days ago, so it wrote no new price.");
    expect(await rowCount(w)).toBe(rows);
    expect((await currentPrice(w.db, "argument_draft", later(1))).credits).toBe(12);
  });

  test("M4j-8, K-04: a resume doesn't count as a reprice's row, and works at any time", async () => {
    const w = await world(9708);
    await addJobs(w, "check", 20, { costUsd: 0.1, credits: 1 });
    const paused = await reprice(w.db, { now: MONDAY, fetch: listFetch, log: () => {} });
    expect(paused.lines.find((line) => line.kind === "check")).toMatchObject({ reason: "pause" });

    const resumed = await runOperator(w.db, createFakeClock(later(1)), { command: "resume", kind: "check" });
    expect(resumed.ok).toBe(true);
    expect((await currentPrice(w.db, "check", later(1))).paused).toBe(false);
    // A week after Monday's run the resume doesn't stand in the way of the next one.
    const next = await reprice(w.db, { now: later(7), fetch: listFetch, log: () => {} });
    expect(next.lines.find((line) => line.kind === "check")).toMatchObject({ written: true });
  });
});

describe("the daily job's log line", () => {
  test("M4j-6, K-04: a failed reprice logs at WARNING, as a failed email does, and a good run at INFO", () => {
    expect(dailySeverity({ repriced: "failed", marginEmail: "sent" })).toBe("WARNING");
    expect(dailySeverity({ repriced: 5, marginEmail: "failed" })).toBe("WARNING");
    expect(dailySeverity({ repriced: 5, marginEmail: "sent" })).toBe("INFO");
    expect(dailySeverity({ repriced: "not_today", marginEmail: "not_today" })).toBe("INFO");
  });
});
