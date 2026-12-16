import { describe, expect, test } from "vitest";
import { createSeededIds } from "@steelman/shared/testing";
import { stopJob } from "../../src/runner/jobs.ts";
import { PRICE_LIST } from "../../src/runner/prices.ts";
import { draftBoard, useDraftApi } from "../support/draft-start.ts";
import { useTestDatabase } from "../support/database.ts";

// A job's price read from the price table (K-04, M4j-5; plans/build-plan.md,
// M4j). A start reads its kind's price once, inside its transaction, and the
// job keeps that price, its cap, and the row it was charged under, whatever
// the table says later. The job list's prices, which the buttons' faces and
// the lock's sentence read, come from the same table, so the face, the
// charge, and the cap agree.

const db = useTestDatabase({ migrated: true });
const api = useDraftApi(db, 7301);
const ids = createSeededIds(7303);

async function addRow(kind: string, credits: number, costCapUsd: number, effective: Date): Promise<string> {
  const added = await db.client.query(
    "insert into ai_price (kind, credits, cost_cap_usd, effective_at, multiple, reason, paused, created_at) values ($1, $2, $3, $4, 2.9, 'raise', false, $4) returning id",
    [kind, credits, costCapUsd, effective],
  );
  return String(added.rows[0].id);
}
const jobRow = async (job: string) => (await db.client.query("select price, price_version, cost_cap_usd from ai_job where id = $1", [job])).rows[0];
const spendOf = async (job: string) => (await db.client.query("select amount from credit_ledger where job_id = $1 and reason = 'spend'", [job])).rows[0].amount as number;
const balanceOf = async (person: string) => (await db.client.query("select balance from credit_account where account_id = $1", [person])).rows[0].balance as number;

describe("a start reads the table", () => {
  test("M4j-5, K-04: a draft started after a row of 12 credits takes effect is charged 12 with a 90¢ cap, the list shows 12, and the job records that row as its version", async () => {
    const b = await draftBoard(db.client, api, ids, 40);
    const before = await api.draft(b.board, b.argument, { focus: "" }, b.ben);
    expect(before.body.job.price).toBe(10);
    api.clock.advance(60_000);

    const row = await addRow("wording_draft", 12, 0.9, api.clock.now());
    const list = await api.call("GET", "/api/account/jobs", b.ben);
    expect(list.body.draftPrices.wording_draft).toBe(12);
    expect(list.body.draftPrices.argument_draft).toBe(10);

    const side = await api.sideDraft(b.board, b.yes, { focus: "" }, b.ben);
    expect(side.body.job.price).toBe(10);
    await stopJob(api.services, before.body.job.job, b.ben);
    const after = await api.draft(b.board, b.argument, { focus: "" }, b.ben);

    expect(after.status).toBe(200);
    expect(after.body.job.price).toBe(12);
    expect(await jobRow(after.body.job.job)).toEqual({ price: 12, price_version: `${PRICE_LIST.version}+ai_price-${row}`, cost_cap_usd: "0.9" });
    expect(await spendOf(after.body.job.job)).toBe(-12);
    // The job started before the row keeps its old price, cap, and version.
    expect(await jobRow(before.body.job.job)).toEqual({ price: 10, price_version: PRICE_LIST.version, cost_cap_usd: "0.75" });
  });

  test("M4j-5, K-04: a job started before a rise is refunded what its own spend took, not the new price", async () => {
    const b = await draftBoard(db.client, api, ids, 30);
    const started = await api.sideDraft(b.board, b.yes, { focus: "" }, b.ben);
    expect(started.body.job.price).toBe(10);
    expect(await balanceOf(b.ben)).toBe(20);

    await addRow("argument_draft", 12, 0.9, api.clock.now());
    await stopJob(api.services, started.body.job.job, b.ben);

    expect(await balanceOf(b.ben)).toBe(30);
    expect(await jobRow(started.body.job.job)).toMatchObject({ price: 10, cost_cap_usd: "0.75" });
  });

  test("M4j-5, K-04: a row whose time is still ahead leaves the face and the charge at the old price", async () => {
    const b = await draftBoard(db.client, api, ids, 20);
    await addRow("wording_sketch", 2, 0.18, new Date(api.clock.now().getTime() + 30 * 86_400_000));

    const list = await api.call("GET", "/api/account/jobs", b.ben);
    expect(list.body.sketchPrices.wording_sketch).toBe(1);
    const started = await api.draft(b.board, b.argument, { focus: "", research: false }, b.ben);
    expect(started.body.job.price).toBe(1);
    expect(await jobRow(started.body.job.job)).toEqual({ price: 1, price_version: PRICE_LIST.version, cost_cap_usd: "0.09" });
  });

  test("M4j-5, K-04: two starts racing a reprice each charge the price they read, and their spend, price, and cap agree", async () => {
    for (let round = 0; round < 5; round++) {
      const b = await draftBoard(db.client, api, ids, 40);
      api.clock.advance(60_000);
      const [wording, side] = await Promise.all([
        api.draft(b.board, b.argument, { focus: "" }, b.ben),
        api.sideDraft(b.board, b.yes, { focus: "" }, b.ben),
        addRow("wording_draft", 14, 1.05, api.clock.now()),
        addRow("argument_draft", 14, 1.05, api.clock.now()),
      ]);
      for (const started of [wording, side]) {
        expect(started.status).toBe(200);
        const job = await jobRow(started.body.job.job);
        expect([10, 12, 14]).toContain(job.price);
        expect(await spendOf(started.body.job.job)).toBe(-job.price);
        expect(Number(job.cost_cap_usd)).toBe(job.price === 14 ? 1.05 : job.price === 12 ? 0.9 : 0.75);
        expect(job.price_version.startsWith(PRICE_LIST.version)).toBe(true);
      }
      expect(await balanceOf(b.ben)).toBe(40 - wording.body.job.price - side.body.job.price);
      // Stopped, so the queued jobs' caps don't add up to the daily ceiling over the rounds, and each gives back its own spend.
      for (const started of [wording, side]) await stopJob(api.services, started.body.job.job, b.ben);
      expect(await balanceOf(b.ben)).toBe(40);
    }
  });
});
