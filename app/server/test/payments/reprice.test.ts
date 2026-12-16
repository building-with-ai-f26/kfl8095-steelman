import { afterEach, describe, expect, test } from "vitest";
import { createFakeClock, createSeededIds } from "@steelman/shared/testing";
import { grantCredits, refundSpend, spendCredits } from "../../src/credits.ts";
import { createDatabase } from "../../src/db/database.ts";
import type { Db } from "../../src/db/database.ts";
import { dailyRun } from "../../src/jobs/daily.ts";
import { parseOperatorArgs, runOperator } from "../../src/jobs/operator.ts";
import { currentPrice } from "../../src/payments/current-price.ts";
import { PACK_LIST } from "../../src/payments/packs.ts";
import { OPENROUTER_SHARE, cheapestCreditNetValueUsd } from "../../src/payments/pricing.ts";
import { LIST_NOT_USED, reprice } from "../../src/payments/reprice.ts";
import { buildMarginEmail } from "../../src/payments/report-email.ts";
import type { Trx } from "../../src/write-path.ts";
import { addAccount, seedBoard } from "../support/board.ts";
import { createTestDatabase } from "../support/database.ts";

// The weekly reprice (K-04, M4j-6; plans/build-plan.md, M4j; ai-buildout.md
// §7, "Prices that follow costs"). For each kind with a band it takes the
// higher of the mean measured cost of the last 30 days' jobs (with at least
// 20) and those jobs' counts priced at OpenRouter's list on the day, works out
// the multiple at today's price, and writes one ai_price row: a raise by one
// step 30 days ahead under 3 times, a fall by one step at once after two runs
// over 4.5 times, and otherwise a hold. Every list here is recorded; nothing
// reaches OpenRouter.

const MONDAY = new Date("2026-12-21T06:00:00Z");
const DAY = 86_400_000;
const later = (days: number, from = MONDAY) => new Date(from.getTime() + days * DAY);
const NET = cheapestCreditNetValueUsd(PACK_LIST.packs);
/** The mean cost per job at which `credits` bring in `multiple` times the loaded cost, with every job charged. */
const costFor = (multiple: number, credits: number) => (credits * NET) / (multiple * (1 + OPENROUTER_SHARE));

const MODEL = "example/listed-model";
const list = (prompt = "0.000001") => ({ data: [{ id: MODEL, name: "Example: Listed", pricing: { prompt, completion: "0.000004", web_search: "0.01" } }] });
const listFetch =
  (body: unknown = list()) =>
  async (): Promise<Response> =>
    new Response(JSON.stringify(body), { status: 200 });
const brokenFetch = async (): Promise<Response> => new Response("down", { status: 500 });

type World = { db: Db; owner: Awaited<ReturnType<typeof createTestDatabase>>; board: string; person: string; ids: ReturnType<typeof createSeededIds> };
const open: World[] = [];
afterEach(async () => {
  for (const world of open.splice(0)) {
    await world.db.destroy();
    await world.owner.drop();
  }
});

/** A database of its own, with a board and a person who has plenty of credits. */
async function world(seed: number): Promise<World> {
  const owner = await createTestDatabase("reprice");
  const { migrate } = await import("../../src/db/migrate.ts");
  await migrate(owner.url);
  const url = new URL(owner.url);
  url.searchParams.set("options", "-c role=steelman_app");
  const db = createDatabase(url.href);
  const ids = createSeededIds(seed);
  const seeded = await seedBoard(owner.client, ids);
  const person = await addAccount(owner.client, ids, `payer${seed}`, { confirmed: true });
  await db.transaction().execute((trx) => grantCredits(trx, { account: person, amount: 10_000, causedBy: null, at: later(-60) }));
  const made = { db, owner, board: seeded.board, person, ids };
  open.push(made);
  return made;
}

/** `n` ended jobs of a kind, each charged its price and costing `costUsd`, started `daysAgo` before Monday. */
async function addJobs(w: World, kind: string, n: number, { costUsd, credits = 10, daysAgo = 3, counts = null as null | { input: number; output: number; searches: number }, refunded = 0 }: { costUsd: number; credits?: number; daysAgo?: number; counts?: null | { input: number; output: number; searches: number }; refunded?: number }) {
  const at = later(-daysAgo);
  for (let i = 0; i < n; i++) {
    const id = w.ids.itemId();
    await w.db.transaction().execute(async (trx: Trx) => {
      await trx.insertInto("ai_job").values({ id, kind, board_id: w.board, asked_by: w.person, price: credits, price_version: "m4j-6-test", cost_cap_usd: 2, state: "queued", created_at: at }).execute();
      const spent = await spendCredits(trx, { account: w.person, price: credits, job: id, at });
      if (spent.status !== "spent") throw new Error("The test's spend came up short");
      await trx.updateTable("ai_job").set({ spend_entry: spent.entry }).where("id", "=", id).execute();
      await trx.updateTable("ai_job").set({ state: i < refunded ? "failed" : "done", cost_usd: costUsd, model: MODEL, ended_at: at }).where("id", "=", id).execute();
      if (counts) await trx.updateTable("ai_job").set({ input_tokens: counts.input, output_tokens: counts.output, searches: counts.searches }).where("id", "=", id).execute();
      if (i < refunded) await refundSpend(trx, { spend: spent.entry, note: "failed", job: id, at });
    });
  }
}
async function addRow(w: World, kind: string, credits: number, costCapUsd: number, effective: Date, { multiple = null as number | null, reason = "raise", written = effective } = {}) {
  await w.owner.client.query("insert into ai_price (kind, credits, cost_cap_usd, effective_at, multiple, reason, paused, created_at) values ($1, $2, $3, $4, $5, $6, false, $7)", [
    kind,
    credits,
    costCapUsd,
    effective,
    multiple,
    reason,
    written,
  ]);
}
const rowsOf = async (w: World, kind: string) =>
  (await w.owner.client.query("select credits, cost_cap_usd, effective_at, multiple, reason, paused from ai_price where kind = $1 order by id", [kind])).rows.map((row) => ({
    ...row,
    multiple: row.multiple === null ? null : Number(row.multiple),
    cost_cap_usd: Number(row.cost_cap_usd),
  }));

describe("the weekly reprice", () => {
  test("M4j-6, K-04: a multiple of 2.9 raises a draft by one step, taking effect at 12:00 UTC 30 days later, and the old price holds until then", async () => {
    const w = await world(9601);
    await addJobs(w, "wording_draft", 20, { costUsd: costFor(2.9, 10) });

    const result = await reprice(w.db, { now: MONDAY, fetch: listFetch() });

    const line = result.lines.find((one) => one.kind === "wording_draft")!;
    // The run is at 06:00 UTC, so the rise begins at 12:00 UTC on the 30th day after it (effectiveDayOfRaise).
    const from = new Date("2027-01-20T12:00:00Z");
    expect(line).toMatchObject({ reason: "raise", from: 10, to: 12, effectiveAt: from });
    expect(line.multiple).toBeCloseTo(2.9, 3);
    const [row] = await rowsOf(w, "wording_draft");
    expect(row).toMatchObject({ credits: 12, cost_cap_usd: 0.9, effective_at: from, reason: "raise", paused: false });
    expect((await currentPrice(w.db, "wording_draft", later(30))).credits).toBe(10);
    expect((await currentPrice(w.db, "wording_draft", from)).credits).toBe(12);
  });

  test("M4j-6, K-04: 4.6 once holds, and 4.6 twice lowers by one step at once", async () => {
    const w = await world(9602);
    await addRow(w, "argument_draft", 14, 1.05, later(-40), { multiple: 2.8 });
    await addJobs(w, "argument_draft", 20, { costUsd: costFor(4.6, 14), credits: 14 });

    const first = await reprice(w.db, { now: MONDAY, fetch: listFetch() });
    expect(first.lines.find((one) => one.kind === "argument_draft")).toMatchObject({ reason: "hold", from: 14, to: 14 });

    const second = await reprice(w.db, { now: later(7), fetch: listFetch() });
    expect(second.lines.find((one) => one.kind === "argument_draft")).toMatchObject({ reason: "lower", from: 14, to: 12, effectiveAt: later(7) });
    expect((await currentPrice(w.db, "argument_draft", later(7))).credits).toBe(12);
    expect((await currentPrice(w.db, "argument_draft", later(7))).costCapUsd).toBe(0.9);
  });

  test("M4j-6, K-04: a price at its floor is never lowered", async () => {
    const w = await world(9603);
    await addJobs(w, "wording_draft", 20, { costUsd: costFor(8, 10) });

    await reprice(w.db, { now: MONDAY, fetch: listFetch() });
    await reprice(w.db, { now: later(7), fetch: listFetch() });

    expect((await rowsOf(w, "wording_draft")).map((row) => [row.reason, row.credits])).toEqual([
      ["hold", 10],
      ["hold", 10],
    ]);
  });

  test("M4j-6, K-04: a price at its ceiling holds, and the email asks for a decision", async () => {
    const w = await world(9604);
    await addRow(w, "wording_draft", 20, 1.5, later(-40));
    await addJobs(w, "wording_draft", 20, { costUsd: costFor(2.6, 20), credits: 20 });

    const result = await reprice(w.db, { now: MONDAY, fetch: listFetch() });
    expect(result.lines.find((one) => one.kind === "wording_draft")).toMatchObject({ reason: "hold", from: 20, to: 20 });

    const email = await buildMarginEmail({ db: w.db, now: MONDAY, fetch: listFetch(), named: [MODEL], reprice: result });
    expect(email.subject).toBe("Steelman's margin report needs a decision.");
    expect(email.decisions).toContain("The wording draft costs 20 credits, which is its ceiling, and it brings in only 2.6 times its loaded cost.");
  });

  test("M4j-6, K-04: the evidence check's price never moves, whatever its multiple", async () => {
    const w = await world(9605);
    await addJobs(w, "check", 20, { costUsd: costFor(2.9, 1), credits: 1 });

    const result = await reprice(w.db, { now: MONDAY, fetch: listFetch() });

    expect(result.lines.find((one) => one.kind === "check")).toMatchObject({ reason: "hold", from: 1, to: 1 });
    expect((await currentPrice(w.db, "check", later(31))).credits).toBe(1);
  });

  test("M4j-6, K-04: a raise already waiting isn't raised again before it takes effect", async () => {
    const w = await world(9606);
    await addJobs(w, "wording_draft", 20, { costUsd: costFor(2.9, 10) });

    await reprice(w.db, { now: MONDAY, fetch: listFetch() });
    const again = await reprice(w.db, { now: later(7), fetch: listFetch() });

    expect(again.lines.find((one) => one.kind === "wording_draft")).toMatchObject({ reason: "hold", from: 10, to: 10 });
    expect((await rowsOf(w, "wording_draft")).map((row) => [row.reason, row.credits])).toEqual([
      ["raise", 12],
      ["hold", 10],
    ]);
    expect((await currentPrice(w.db, "wording_draft", later(31))).credits).toBe(12);
  });

  test("M4j-6, K-04: 19 jobs hold, with an empty multiple", async () => {
    const w = await world(9607);
    await addJobs(w, "wording_draft", 19, { costUsd: costFor(1.5, 10) });

    const result = await reprice(w.db, { now: MONDAY, fetch: listFetch() });

    expect(result.lines.find((one) => one.kind === "wording_draft")).toMatchObject({ reason: "hold", jobs: 19, multiple: null });
    expect(await rowsOf(w, "wording_draft")).toEqual([expect.objectContaining({ reason: "hold", credits: 10, multiple: null })]);
  });

  test("M4j-6, K-04: jobs older than 30 days and refunded jobs count as the loaded cost counts them", async () => {
    const w = await world(9608);
    // 20 old jobs that lost money don't count; of the 20 recent ones, 4 were refunded, so the cost spreads over 16.
    await addJobs(w, "wording_draft", 20, { costUsd: 5, daysAgo: 31 });
    await addJobs(w, "wording_draft", 20, { costUsd: costFor(2.9, 10) * 0.8, refunded: 4 });

    const result = await reprice(w.db, { now: MONDAY, fetch: listFetch() });

    const line = result.lines.find((one) => one.kind === "wording_draft")!;
    expect(line.jobs).toBe(20);
    expect(line.multiple).toBeCloseTo(2.9, 3);
    expect(line.reason).toBe("raise");
  });

  test("M4j-6, K-04: the list's price is used when it gives the higher cost", async () => {
    const w = await world(9609);
    // Measured, the drafts bring in 5 times; priced at the day's list, their tokens cost enough to bring in only 2.9.
    const listedUsd = costFor(2.9, 10);
    await addJobs(w, "wording_draft", 20, { costUsd: costFor(5, 10), counts: { input: Math.round(listedUsd / 0.000001), output: 0, searches: 0 } });

    const result = await reprice(w.db, { now: MONDAY, fetch: listFetch() });

    expect(result.listRead).toBe(true);
    const line = result.lines.find((one) => one.kind === "wording_draft")!;
    expect(line.multiple).toBeCloseTo(2.9, 2);
    expect(line.reason).toBe("raise");
  });

  test("M4j-6, K-04: the measured cost is used when it is the higher, and a list that can't be read leaves the measured cost alone, which the email says", async () => {
    const w = await world(9610);
    await addJobs(w, "wording_draft", 20, { costUsd: costFor(5, 10), counts: { input: 1000, output: 0, searches: 0 } });

    const cheap = await reprice(w.db, { now: MONDAY, fetch: listFetch() });
    expect(cheap.lines.find((one) => one.kind === "wording_draft")!.multiple).toBeCloseTo(5, 3);

    const broken = await reprice(w.db, { now: later(7), fetch: brokenFetch });
    expect(broken.listRead).toBe(false);
    expect(broken.lines.find((one) => one.kind === "wording_draft")!.multiple).toBeCloseTo(5, 3);
    const email = await buildMarginEmail({ db: w.db, now: later(7), fetch: brokenFetch, named: [MODEL], reprice: broken });
    expect(email.lines).toContain(LIST_NOT_USED);
    expect(LIST_NOT_USED).toBe("Steelman couldn't read OpenRouter's list of models, so this week's reprice used the measured costs alone.");
  });

  test("M4j-6, K-04: a second run on the same Monday writes no second row and changes nothing", async () => {
    const w = await world(9611);
    await addJobs(w, "wording_draft", 20, { costUsd: costFor(2.9, 10) });

    const first = await reprice(w.db, { now: MONDAY, fetch: listFetch() });
    const rows = await rowsOf(w, "argument_draft").then(async (one) => [...one, ...(await rowsOf(w, "wording_draft"))]);
    const second = await reprice(w.db, { now: later(0.5), fetch: listFetch() });

    expect(second.lines).toEqual(first.lines.map((line) => ({ ...line, written: false })));
    expect([...(await rowsOf(w, "argument_draft")), ...(await rowsOf(w, "wording_draft"))]).toEqual(rows);
  });

  test("M4j-6, K-04: two runs at once write one row for each kind", async () => {
    const w = await world(9612);
    await addJobs(w, "wording_draft", 20, { costUsd: costFor(2.9, 10) });

    await Promise.all([reprice(w.db, { now: MONDAY, fetch: listFetch() }), reprice(w.db, { now: MONDAY, fetch: listFetch() })]);

    const counted = await w.owner.client.query("select kind, count(*)::int as n from ai_price group by kind order by kind");
    expect(counted.rows).toEqual(["argument_draft", "argument_sketch", "check", "wording_draft", "wording_sketch"].map((kind) => ({ kind, n: 1 })));
  });

  test("M4j-6, K-04: the email names each raise and fall in a whole sentence", async () => {
    const w = await world(9613);
    await addJobs(w, "wording_draft", 20, { costUsd: costFor(2.9, 10) });

    const result = await reprice(w.db, { now: MONDAY, fetch: listFetch() });
    const email = await buildMarginEmail({ db: w.db, now: MONDAY, fetch: listFetch(), named: [MODEL], reprice: result });

    expect(email.lines).toContain("Steelman raised the wording draft from 10 to 12 credits, which takes effect on January 20.");
  });
});

describe("where the reprice runs", () => {
  test("M4j-6, K-04: the daily job reprices on a Monday when it is set up to, before the email, and not on a Tuesday", async () => {
    const w = await world(9614);
    await addJobs(w, "wording_draft", 20, { costUsd: costFor(2.9, 10) });
    const printed: string[] = [];
    const options = { marginEmail: { fetch: listFetch(), delivery: null, print: (line: string) => printed.push(line) }, reprice: { fetch: listFetch() } };

    const tuesday = await dailyRun(w.db, createFakeClock(later(1)), undefined, options);
    expect(tuesday.repriced).toBe("not_today");
    expect(await rowsOf(w, "wording_draft")).toEqual([]);

    const monday = await dailyRun(w.db, createFakeClock(later(7)), undefined, options);
    expect(monday.repriced).toBe(5);
    expect(await rowsOf(w, "wording_draft")).toEqual([expect.objectContaining({ reason: "raise", credits: 12 })]);
    expect(printed).toContain("Steelman raised the wording draft from 10 to 12 credits, which takes effect on January 27.");
  });

  test("M4j-6, K-04: the operator's reprice runs at once and prints what it did, and takes no other word", async () => {
    const w = await world(9615);
    await addJobs(w, "wording_draft", 20, { costUsd: costFor(2.9, 10) });
    expect(parseOperatorArgs(["reprice"])).toEqual({ command: "reprice" });
    expect(parseOperatorArgs(["reprice", "now"])).toHaveProperty("error");

    const ran = await runOperator(w.db, createFakeClock(later(2)), { command: "reprice" }, { reprice: { fetch: listFetch() } });

    expect(ran.ok).toBe(true);
    expect(ran.sentence.split("\n")).toContain("Steelman raised the wording draft from 10 to 12 credits, which takes effect on January 22.");
    for (const line of ran.sentence.split("\n")) expect(line).toMatch(/^[A-Z].*\.$/);
    const again = await runOperator(w.db, createFakeClock(later(2.2)), { command: "reprice" }, { reprice: { fetch: listFetch() } });
    expect(again.sentence.split("\n")).toContain("Steelman repriced less than 6 days ago, so it wrote no new price.");
  });
});
