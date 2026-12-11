import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createFakeClock, createSeededIds } from "@steelman/shared/testing";
import { grantCredits, lockCredits, movePurchaseCredits, refundSpend, spendCredits } from "../../src/credits.ts";
import { createDatabase } from "../../src/db/database.ts";
import type { Db } from "../../src/db/database.ts";
import { parseOperatorArgs, runOperator } from "../../src/jobs/operator.ts";
import { creditsExpireAt, expireCredits } from "../../src/payments/expiry.ts";
import { marginReport, reportText } from "../../src/payments/margin.ts";
import type { Trx } from "../../src/write-path.ts";
import { addAccount, seedBoard } from "../support/board.ts";
import { useTestDatabase } from "../support/database.ts";

// The weekly margin report (K-04, M4d-8; plans/ai-buildout.md §7, "What
// keeps it true after launch"; plans/build-plan.md, M4d-8). Over a ledger
// built here through the ledger's own functions, as the app's role, the
// report's numbers equal a hand count written out below. A granted credit
// brings in nothing, a refunded job's cost counts and its credit doesn't, and
// a week with nothing says so. The report names no person.
//
// Purchases, Stripe's refunds, and disputes are written as migrations 0025 and
// 0026 let the app's role write them, because the webhook and the Refund
// button that write them in the app are M4d-4's and M4d-6's. Jobs are written
// as migration 0024 lets the app's role write them, with their spends and
// refunds through credits.ts, so no AI switch has to be on.

const db = useTestDatabase({ migrated: true });
const ids = createSeededIds(4808);
const NOW = new Date("2026-12-11T12:00:00Z");
const IN_WEEK = new Date("2026-12-10T12:00:00Z");
const BEFORE_WEEK = new Date("2026-11-20T12:00:00Z");
const LONG_AGO = new Date("2025-11-01T12:00:00Z");
let appDb: Db;

beforeAll(() => {
  // Every connection in this pool is the app's own role, as the operator job's is in a deployment.
  const url = new URL(db.url);
  url.searchParams.set("options", "-c role=steelman_app");
  appDb = createDatabase(url.href);
});
afterAll(async () => {
  await appDb.destroy();
});

const asApp = <T>(work: (trx: Trx) => Promise<T>): Promise<T> => appDb.transaction().execute(work);
const grant = (account: string, amount: number, at: Date) => asApp((trx) => grantCredits(trx, { account, amount, causedBy: null, at }));

/** A purchase Stripe has said is paid at `at`, with its credits added by one purchase row. Answers its ID. */
async function paidPurchase(buyer: string, credits: number, cents: number, at: Date): Promise<string> {
  const id = ids.itemId();
  await asApp(async (trx) => {
    await trx.insertInto("credit_purchase").values({ id, buyer, pack: "pack10", credits, cents, price_version: "2026-12-11-placeholder", state: "started", created_at: at }).execute();
    await trx.updateTable("credit_purchase").set({ state: "paid", paid_at: at, credits_expire_at: creditsExpireAt(at) }).where("id", "=", id).execute();
    await lockCredits(trx, buyer, at);
    await movePurchaseCredits(trx, { account: buyer, purchase: id, reason: "purchase", credits, at });
  });
  return id;
}

/** A job of `kind` started at `at`, paid for with a spend of `price`, that cost `costUsd`. With `refunded`, it failed and its spend came back. */
async function job(board: string, person: string, at: Date, costUsd: number, { kind = "test", price = 1, refunded = false } = {}): Promise<string> {
  const id = ids.itemId();
  await asApp(async (trx) => {
    await trx
      .insertInto("ai_job")
      .values({ id, kind, board_id: board, asked_by: person, price, price_version: "2026-12-10-placeholder", cost_cap_usd: 0.1, state: "queued", created_at: at })
      .execute();
    const spent = await spendCredits(trx, { account: person, price, job: id, at });
    if (spent.status !== "spent") throw new Error(`The test's spend came up short for ${kind}`);
    await trx.updateTable("ai_job").set({ spend_entry: spent.entry }).where("id", "=", id).execute();
    await trx.updateTable("ai_job").set({ state: refunded ? "failed" : "done", cost_usd: costUsd, ended_at: at }).where("id", "=", id).execute();
    if (refunded) await refundSpend(trx, { spend: spent.entry, note: "failed", job: id, at });
  });
  return id;
}

/** Credits taken back from a purchase for money: a refund or a dispute, with its reversal row when it took any. */
async function takenBack(buyer: string, purchase: string, back: { credits: number; cents: number; startedBy: string; state: string; at: Date }): Promise<void> {
  await asApp(async (trx) => {
    await lockCredits(trx, buyer, back.at);
    const taken = back.credits > 0 ? await movePurchaseCredits(trx, { account: buyer, purchase, reason: "reversal", credits: back.credits, at: back.at }) : null;
    await trx
      .insertInto("credit_refund")
      .values({
        id: ids.itemId(),
        purchase_id: purchase,
        credits: back.credits,
        cents: back.cents,
        stripe_refund: back.startedBy === "dispute" ? null : `re_${ids.itemId()}`,
        stripe_dispute: back.startedBy === "dispute" ? `du_${ids.itemId()}` : null,
        started_by: back.startedBy,
        state: back.state,
        taken_by: taken,
        created_at: back.at,
        updated_at: back.at,
      })
      .execute();
  });
}

// Each purchase's credits after Stripe's estimated fee (2.9% and 30¢), in cents for one credit.
const P1_NET = (1000 - (29 + 30)) / 90; // $10 for 90 credits: 941¢ over 90.
const P2_NET = (5000 - (145 + 30)) / 495; // $50 for 495 credits: 4825¢ over 495.

let people: { ids: string[]; usernames: string[]; emails: string[] };

beforeAll(async () => {
  const seeded = await seedBoard(db.client, ids);
  const board = seeded.board;
  const ada = await addAccount(db.client, ids, "mr_ada", { confirmed: true });
  const ben = await addAccount(db.client, ids, "mr_ben", { confirmed: true });
  const cal = await addAccount(db.client, ids, "mr_cal", { confirmed: true });
  const dee = await addAccount(db.client, ids, "mr_dee", { confirmed: true });

  // Before the week, so only "all time" counts it: Ben is granted 5 credits, buys a $10 pack, and spends a granted
  // credit on a test job that cost 0.2¢.
  await grant(ben, 5, BEFORE_WEEK);
  const p0 = await paidPurchase(ben, 90, 1000, BEFORE_WEEK);
  await job(board, ben, BEFORE_WEEK, 0.002);
  // Long ago, Dee bought a $10 pack whose credits have passed their date by the week; the daily job expires them in it.
  await paidPurchase(dee, 90, 1000, LONG_AGO);

  // In the week. Ada is granted 2 credits and buys a $10 pack; Cal buys a $50 pack.
  await grant(ada, 2, IN_WEEK);
  const p1 = await paidPurchase(ada, 90, 1000, IN_WEEK);
  const p2 = await paidPurchase(cal, 495, 5000, IN_WEEK);
  // Ada's five test jobs: two paid with granted credits, then three from her pack, one of which failed and was refunded.
  await job(board, ada, IN_WEEK, 0.03);
  await job(board, ada, IN_WEEK, 0.03);
  await job(board, ada, IN_WEEK, 0.04);
  await job(board, ada, IN_WEEK, 0.05, { refunded: true });
  await job(board, ada, IN_WEEK, 0.02);
  // Cal's test job and a draft of 3 credits, both from his $50 pack.
  await job(board, cal, IN_WEEK, 0.04);
  await job(board, cal, IN_WEEK, 0.01, { kind: "row_draft", price: 3 });
  // Ada refunds her pack's 88 unused credits; a second ask failed at Stripe. Stripe refunded $5 of Cal's pack that the
  // app didn't ask for. Ben's bank opened a dispute on his whole pack.
  await takenBack(ada, p1, { credits: 88, cents: 977, startedBy: "person", state: "sent", at: IN_WEEK });
  await takenBack(ada, p1, { credits: 0, cents: 100, startedBy: "person", state: "failed", at: IN_WEEK });
  await takenBack(cal, p2, { credits: 50, cents: 500, startedBy: "stripe", state: "sent", at: IN_WEEK });
  await takenBack(ben, p0, { credits: 90, cents: 1000, startedBy: "dispute", state: "open", at: IN_WEEK });
  // The daily job, on the week's day, expires Dee's 90 credits.
  expect(await expireCredits({ db: appDb, clock: createFakeClock(IN_WEEK) })).toBe(1);

  const accounts = (await db.client.query("select id, username, email from account where id = any($1)", [[seeded.ana, seeded.ben, ada, ben, cal, dee]])).rows;
  people = {
    ids: accounts.map((row) => row.id as string),
    usernames: accounts.map((row) => row.username as string),
    emails: accounts.map((row) => row.email as string | null).filter((email): email is string => email !== null),
  };
});

describe("the weekly margin report", () => {
  test("M4d-8, K-04: the week's numbers for each kind equal a hand count, with granted credits bringing in nothing and a refunded job's cost counted but not its credit", async () => {
    const report = await marginReport(appDb, { now: NOW });
    expect(report.days).toBe(7);

    // Test jobs in the week: Ada's five and Cal's one, so six started. Ada's refunded job isn't charged for, so five
    // credits were spent: Ada's two granted ones, two from her pack, and one from Cal's.
    const testWeek = report.week.find((line) => line.kind === "test")!;
    expect(testWeek).toMatchObject({ kind: "test", jobs: 6, charged: 5, credits: 5, grantedCredits: 2, boughtCredits: 3 });
    // The granted credits bring in nothing: 2 credits of Ada's pack and 1 of Cal's.
    const broughtIn = (2 * P1_NET + P2_NET) / 100;
    expect(testWeek.broughtInUsd).toBeCloseTo(broughtIn, 10);
    // Every job's cost, the refunded one's 5¢ among them: 3 + 3 + 4 + 5 + 2 + 4 = 21¢.
    expect(testWeek.costUsd).toBeCloseTo(0.21, 10);
    expect(testWeek.marginUsd).toBeCloseTo(broughtIn - 0.21, 10);
    // Over bought credits alone: the 3 bought credits of the 5 bear 3/5 of the cost.
    expect(testWeek.boughtMarginUsd).toBeCloseTo(broughtIn - 0.21 * (3 / 5), 10);

    // Cal's draft: 3 credits from his pack, after his test job took 1.
    const draftWeek = report.week.find((line) => line.kind === "row_draft")!;
    expect(draftWeek).toMatchObject({ jobs: 1, charged: 1, credits: 3, grantedCredits: 0, boughtCredits: 3 });
    expect(draftWeek.broughtInUsd).toBeCloseTo((3 * P2_NET) / 100, 10);
    expect(draftWeek.costUsd).toBeCloseTo(0.01, 10);
    expect(draftWeek.marginUsd).toBeCloseTo((3 * P2_NET) / 100 - 0.01, 10);
    expect(draftWeek.boughtMarginUsd).toBeCloseTo((3 * P2_NET) / 100 - 0.01, 10);
    expect(report.week.map((line) => line.kind)).toEqual(["row_draft", "test"]);
  });

  test("M4d-8, K-04: all time adds the jobs started before the week, so Ben's granted credit brings in nothing and his job's cost counts", async () => {
    const report = await marginReport(appDb, { now: NOW });
    const testAll = report.allTime.find((line) => line.kind === "test")!;
    expect(testAll).toMatchObject({ jobs: 7, charged: 6, credits: 6, grantedCredits: 3, boughtCredits: 3 });
    const broughtIn = (2 * P1_NET + P2_NET) / 100;
    expect(testAll.broughtInUsd).toBeCloseTo(broughtIn, 10);
    expect(testAll.costUsd).toBeCloseTo(0.212, 10);
    expect(testAll.marginUsd).toBeCloseTo(broughtIn - 0.212, 10);
    expect(testAll.boughtMarginUsd).toBeCloseTo(broughtIn - 0.212 * (3 / 6), 10);
    expect(report.allTime.find((line) => line.kind === "row_draft")).toMatchObject({ jobs: 1, charged: 1, credits: 3 });
  });

  test("M4d-8, K-04: the week's purchases, refunds by who started them, disputes, expired credits, and granted credits equal a hand count", async () => {
    const report = await marginReport(appDb, { now: NOW });
    // Ada's $10 and Cal's $50, paid in the week; Ben's and Dee's were paid before it. Stripe's fee: 59¢ and $1.75.
    expect(report.purchases).toEqual({ count: 2, cents: 6000, feeCents: 234 });
    // Ada's refund that was sent counts and the one that failed doesn't.
    expect(report.refunds).toEqual({ person: { count: 1, cents: 977 }, stripe: { count: 1, cents: 500 }, deletion: { count: 0, cents: 0 } });
    expect(report.disputes).toEqual({ count: 1, cents: 1000 });
    expect(report.expiredCredits).toBe(90);
    // Ada's 2; Ben's 5 came before the week.
    expect(report.grantedCredits).toBe(2);
  });

  test("M4d-8, K-04: the printed report gives the week's test jobs in whole sentences and dollars to the cent", async () => {
    const lines = reportText(await marginReport(appDb, { now: NOW }));
    expect(lines).toContain(
      "In the 7 days to December 11, people spent 5 credits on 5 test jobs. 2 of those credits were granted and brought in nothing. Those credits brought in $0.31, and all 6 test jobs, charged or not, cost $0.21. That leaves a margin of $0.10 with granted credits counted at nothing, and a margin of $0.18 over bought credits alone.",
    );
    expect(lines).toContain("In those 7 days, people paid for 2 purchases worth $60.00, and Stripe's fee on them is about $2.34.");
    expect(lines).toContain("90 credits expired, and the builder granted 2 credits.");
  });

  test("M4d-8, K-04: a week with nothing says so in one sentence", async () => {
    const lines = reportText(await marginReport(appDb, { now: new Date("2027-02-01T12:00:00Z") }));
    expect(lines).toContain(
      "Nothing happened in the 7 days to February 1: nobody started an AI job, paid for credits, was refunded, or opened a dispute, and no credits were granted or expired.",
    );
    expect(lines.some((line) => line.startsWith("Since Steelman began, people spent 6 credits on 6 test jobs."))).toBe(true);
  });

  test("M4d-8, K-04: the report names no person: no username, account ID, or email of the test's people appears in it", async () => {
    const report = await marginReport(appDb, { now: NOW });
    const printed = reportText(report).join("\n");
    const data = JSON.stringify(report);
    expect(people.ids.length).toBe(6);
    expect(people.emails.length).toBe(4);
    for (const word of [...people.ids, ...people.usernames, ...people.emails]) {
      expect(printed, word).not.toContain(word);
      expect(data, word).not.toContain(word);
    }
  });

  test("M4d-8, K-04: the operator's margin-report command takes no other word, prints the report, and succeeds", async () => {
    expect(parseOperatorArgs(["margin-report"])).toEqual({ command: "margin-report" });
    expect(parseOperatorArgs([" margin-report "])).toEqual({ command: "margin-report" });
    expect(parseOperatorArgs(["margin-report", "extra"])).toEqual({ error: expect.stringContaining("margin-report") });
    const printed = await runOperator(appDb, createFakeClock(NOW), { command: "margin-report" });
    expect(printed.ok).toBe(true);
    expect(printed.sentence.split("\n")).toEqual(reportText(await marginReport(appDb, { now: NOW })));
  });
});
