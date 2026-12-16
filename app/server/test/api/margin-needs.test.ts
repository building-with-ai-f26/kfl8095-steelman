import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createSeededIds } from "@steelman/shared/testing";
import { grantCredits, refundSpend, spendCredits } from "../../src/credits.ts";
import { createDatabase } from "../../src/db/database.ts";
import type { Db } from "../../src/db/database.ts";
import { PACK_LIST } from "../../src/payments/packs.ts";
import { marginReport, reportText } from "../../src/payments/margin.ts";
import { cheapestCreditNetValueUsd } from "../../src/payments/pricing.ts";
import { priceOf } from "../../src/runner/prices.ts";
import type { JobKind } from "../../src/runner/prices.ts";
import type { Trx } from "../../src/write-path.ts";
import { addAccount, seedBoard } from "../support/board.ts";
import { useTestDatabase } from "../support/database.ts";

// The credits each action needs, in the margin report (K-04, M4j-1;
// plans/build-plan.md, M4j; plans/ai-buildout.md §7, "The rule"). Over jobs
// and a ledger built here as the app's role, each kind's line for the last 30
// days equals a hand count written out below: its jobs, the jobs charged, its
// mean cost, its loaded cost (every job's cost, a refunded one's among them,
// with OpenRouter's 5.5%, over the charged jobs), the credits the multiplier
// of 3 needs at the cheapest credit's net value, rounded up, its price today,
// and the multiple that price brings in. A kind with fewer than 20 jobs says
// so instead. The prices are read from the price list, so the hand count holds
// whatever the list says today.

const db = useTestDatabase({ migrated: true });
const ids = createSeededIds(4901);
const NOW = new Date("2026-12-21T12:00:00Z");
const IN_RANGE = new Date("2026-12-01T12:00:00Z");
const TOO_OLD = new Date("2026-11-20T12:00:00Z");
let appDb: Db;

beforeAll(() => {
  const url = new URL(db.url);
  url.searchParams.set("options", "-c role=steelman_app");
  appDb = createDatabase(url.href);
});
afterAll(async () => {
  await appDb.destroy();
});

const asApp = <T>(work: (trx: Trx) => Promise<T>): Promise<T> => appDb.transaction().execute(work);

/** A job of `kind` started at `at` at its price today, that cost `costUsd`. With `refunded`, it failed and its spend came back. */
async function job(board: string, person: string, kind: JobKind | "test", at: Date, costUsd: number, refunded = false): Promise<void> {
  const id = ids.itemId();
  const price = priceOf(kind).credits;
  await asApp(async (trx) => {
    await trx.insertInto("ai_job").values({ id, kind, board_id: board, asked_by: person, price, price_version: "m4j-1-test", cost_cap_usd: 1, state: "queued", created_at: at }).execute();
    const spent = await spendCredits(trx, { account: person, price, job: id, at });
    if (spent.status !== "spent") throw new Error(`The test's spend came up short for ${kind}`);
    await trx.updateTable("ai_job").set({ spend_entry: spent.entry }).where("id", "=", id).execute();
    await trx.updateTable("ai_job").set({ state: refunded ? "failed" : "done", cost_usd: costUsd, ended_at: at }).where("id", "=", id).execute();
    if (refunded) await refundSpend(trx, { spend: spent.entry, note: "failed", job: id, at });
  });
}

// The cheapest credit sold is the $50 pack's: 5000¢ less Stripe's 145¢ and 30¢ and the 2% allowance of 100¢, over 495.
const NET_USD = (5000 - 145 - 30 - 100) / 495 / 100;
// The wording drafts: 30 charged at 11¢ and 4 refunded at 8¢, so 34 jobs that cost $3.62 in all.
const WORDING_LOADED = ((30 * 0.11 + 4 * 0.08) * 1.055) / 30;
// The argument drafts: exactly 20, each charged and each 6¢.
const ARGUMENT_LOADED = 0.06 * 1.055;

let people: { ids: string[]; usernames: string[]; emails: string[] };

beforeAll(async () => {
  const seeded = await seedBoard(db.client, ids);
  const ada = await addAccount(db.client, ids, "mj_ada", { confirmed: true });
  await asApp((trx) => grantCredits(trx, { account: ada, amount: 5000, causedBy: null, at: TOO_OLD }));
  for (let i = 0; i < 30; i++) await job(seeded.board, ada, "wording_draft", IN_RANGE, 0.11);
  for (let i = 0; i < 4; i++) await job(seeded.board, ada, "wording_draft", IN_RANGE, 0.08, true);
  // A wording draft from before the 30 days, which no line counts.
  await job(seeded.board, ada, "wording_draft", TOO_OLD, 5);
  for (let i = 0; i < 20; i++) await job(seeded.board, ada, "argument_draft", IN_RANGE, 0.06);
  for (let i = 0; i < 19; i++) await job(seeded.board, ada, "check", IN_RANGE, 0.2);
  // Test jobs, which have no line of their own.
  for (let i = 0; i < 25; i++) await job(seeded.board, ada, "test", IN_RANGE, 0.001);

  const accounts = (await db.client.query("select id, username, email from account where id = any($1)", [[seeded.ana, seeded.ben, ada]])).rows;
  people = {
    ids: accounts.map((row) => row.id as string),
    usernames: accounts.map((row) => row.username as string),
    emails: accounts.map((row) => row.email as string | null).filter((email): email is string => email !== null),
  };
});

describe("the credits each action needs", () => {
  test("M4j-1, K-04: the cheapest credit's net value in the hand count is the price list's", () => {
    expect(cheapestCreditNetValueUsd(PACK_LIST.packs)).toBeCloseTo(NET_USD, 12);
  });

  test("M4j-1, K-04: each kind but the test job has a line over the last 30 days, and the wording drafts' equals a hand count, with a refunded job's cost in the loaded cost", async () => {
    const report = await marginReport(appDb, { now: NOW });
    expect(report.needsDays).toBe(30);
    const kinds = report.needs.map((line) => line.kind);
    expect(kinds).not.toContain("test");
    expect(kinds).toEqual(expect.arrayContaining(["check", "wording_draft", "argument_draft"]));

    const wording = report.needs.find((line) => line.kind === "wording_draft")!;
    const price = priceOf("wording_draft").credits;
    expect(wording).toMatchObject({ jobs: 34, charged: 30, credits: price });
    expect(wording.meanCostUsd).toBeCloseTo(3.62 / 34, 10);
    expect(wording.loadedCostUsd).toBeCloseTo(WORDING_LOADED, 10);
    // 3 × 12.73¢ ÷ 9.545¢ is 4.001, which rounds up to 5.
    expect((3 * WORDING_LOADED) / NET_USD).toBeGreaterThan(4);
    expect(wording.creditsNeeded).toBe(5);
    expect(wording.multiple).toBeCloseTo((price * NET_USD) / WORDING_LOADED, 10);
  });

  test("M4j-1, K-04: a kind with exactly 20 jobs is judged, and the credits needed round up", async () => {
    const report = await marginReport(appDb, { now: NOW });
    const argument = report.needs.find((line) => line.kind === "argument_draft")!;
    const price = priceOf("argument_draft").credits;
    expect(argument).toMatchObject({ jobs: 20, charged: 20, credits: price });
    expect(argument.loadedCostUsd).toBeCloseTo(ARGUMENT_LOADED, 10);
    // 3 × 6.33¢ ÷ 9.545¢ is 1.99, which rounds up to 2.
    expect(argument.creditsNeeded).toBe(Math.ceil((3 * ARGUMENT_LOADED) / NET_USD));
    expect(argument.creditsNeeded).toBe(2);
    expect(argument.multiple).toBeCloseTo((price * NET_USD) / ARGUMENT_LOADED, 10);
  });

  test("M4j-1, K-04: a kind with 19 jobs has too few to judge, and works out no cost, credits, or multiple", async () => {
    const report = await marginReport(appDb, { now: NOW });
    const check = report.needs.find((line) => line.kind === "check")!;
    expect(check).toMatchObject({ jobs: 19, charged: 19, loadedCostUsd: null, creditsNeeded: null, multiple: null, credits: priceOf("check").credits });
  });

  test("M4j-1, K-04: the printed report gives each kind's line as a whole sentence", async () => {
    const lines = reportText(await marginReport(appDb, { now: NOW }));
    const price = priceOf("wording_draft").credits;
    const multiple = ((price * NET_USD) / WORDING_LOADED).toFixed(1);
    expect(lines).toContain(
      `In the 30 days to December 21, 34 wording drafts had a loaded cost of 12.7¢, so the rule needs 5 credits, and they cost ${price}, which is ${multiple} times the loaded cost.`,
    );
    expect(lines).toContain("In the 30 days to December 21, there were 19 evidence checks, which is too few to judge.");
    const argumentPrice = priceOf("argument_draft").credits;
    expect(lines).toContain(
      `In the 30 days to December 21, 20 argument drafts had a loaded cost of 6.3¢, so the rule needs 2 credits, and they cost ${argumentPrice}, which is ${((argumentPrice * NET_USD) / ARGUMENT_LOADED).toFixed(1)} times the loaded cost.`,
    );
    const needLines = lines.filter((line) => line.startsWith("In the 30 days to"));
    expect(needLines.length).toBeGreaterThanOrEqual(3);
    for (const line of needLines) {
      expect(line, line).toMatch(/^[A-Z][^]*\.$/);
      expect(line, line).not.toMatch(/\btest jobs?\b|_/);
    }
  });

  test("M4j-1, K-04: a month with no jobs of a kind says there were none, which is too few to judge", async () => {
    const lines = reportText(await marginReport(appDb, { now: new Date("2027-03-01T12:00:00Z") }));
    expect(lines).toContain("In the 30 days to March 1, there were no evidence checks, which is too few to judge.");
    expect(lines).toContain("In the 30 days to March 1, there were no wording drafts, which is too few to judge.");
  });

  test("M4j-1, K-04: the credits-needed lines name no person: no username, account ID, or email of the test's people appears", async () => {
    const report = await marginReport(appDb, { now: NOW });
    const printed = reportText(report).join("\n");
    const data = JSON.stringify(report.needs);
    expect(people.ids.length).toBe(3);
    for (const word of [...people.ids, ...people.usernames, ...people.emails]) {
      expect(printed, word).not.toContain(word);
      expect(data, word).not.toContain(word);
    }
  });
});
