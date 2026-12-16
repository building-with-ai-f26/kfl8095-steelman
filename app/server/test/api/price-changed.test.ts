import { describe, expect, test } from "vitest";
import { checkInput } from "@steelman/shared";
import { createSeededIds } from "@steelman/shared/testing";
import { startJob } from "../../src/runner/jobs.ts";
import { draftBoard, useDraftApi } from "../support/draft-start.ts";
import { useCheckApi } from "../support/check-start.ts";
import { useTestDatabase } from "../support/database.ts";
import { checkBoard, readers } from "../runner/check-world.ts";

// A start that names the price its button showed (K-04, M4j-5; the second
// reader's finding). The job list is read only now and then, so a button can
// show an old price after a reprice. A start may carry `credits`, the price
// the button showed; when it differs from the price the start reads, the
// start is refused with price_changed and the price now, and spends nothing.
// A start without the field charges the price now, as before.

const db = useTestDatabase({ migrated: true });
const drafts = useDraftApi(db, 7601);
const checks = useCheckApi(db, 7605);
const ids = createSeededIds(7603);
const read = readers(db);

async function addRow(kind: string, credits: number, costCapUsd: number, effective: Date, { reason = "raise", paused = false } = {}) {
  await db.client.query("insert into ai_price (kind, credits, cost_cap_usd, effective_at, multiple, reason, paused, created_at) values ($1, $2, $3, $4, 2.9, $5, $6, $4)", [kind, credits, costCapUsd, effective, reason, paused]);
}
const jobCount = async (person: string): Promise<number> => (await db.client.query("select count(*)::int as n from ai_job where asked_by = $1", [person])).rows[0].n;

describe("a start that names the price it showed", () => {
  test("M4j-5, K-04: each draft kind is refused with price_changed and the price now when the button's price is old, and spends nothing", async () => {
    await addRow("wording_draft", 12, 0.9, drafts.clock.now());
    await addRow("argument_draft", 12, 0.9, drafts.clock.now());
    await addRow("wording_sketch", 2, 0.18, drafts.clock.now());
    await addRow("argument_sketch", 2, 0.18, drafts.clock.now());
    const b = await draftBoard(db.client, drafts, ids, 40);
    const cases = [
      { start: () => drafts.draft(b.board, b.argument, { focus: "", research: true, credits: 10 }, b.ben), price: 12 },
      { start: () => drafts.draft(b.board, b.argument, { focus: "", research: false, credits: 1 }, b.ben), price: 2 },
      { start: () => drafts.sideDraft(b.board, b.yes, { focus: "", research: true, credits: 10 }, b.ben), price: 12 },
      { start: () => drafts.sideDraft(b.board, b.yes, { focus: "", research: false, credits: 1 }, b.ben), price: 2 },
    ];
    for (const one of cases) {
      expect(await one.start()).toEqual({ status: 409, body: { status: "refused", reason: "price_changed", price: one.price } });
    }
    expect(await read.balance(b.ben)).toBe(40);
    expect(await jobCount(b.ben)).toBe(0);
  });

  test("M4j-5, K-04: the price the button showed starts the draft, and a start without it charges the price now", async () => {
    const b = await draftBoard(db.client, drafts, ids, 40);
    const named = await drafts.draft(b.board, b.argument, { focus: "", research: true, credits: 12 }, b.ben);
    expect(named.status).toBe(200);
    expect(named.body.job.price).toBe(12);
    const unnamed = await drafts.sideDraft(b.board, b.yes, { focus: "", research: false }, b.ben);
    expect(unnamed.status).toBe(200);
    expect(unnamed.body.job.price).toBe(2);
    expect(await read.balance(b.ben)).toBe(26);
  });

  test("M4j-5, K-04: a credits field that isn't a whole number of 0 or more is refused as invalid", async () => {
    const b = await draftBoard(db.client, drafts, ids, 40);
    for (const credits of [-1, 1.5, "10"]) expect((await drafts.draft(b.board, b.argument, { focus: "", credits }, b.ben)).status).toBe(400);
  });

  test("M4j-5, K-04: the evidence check is refused with price_changed when its button showed another price, and spends nothing", async () => {
    expect(checkInput.safeParse({ rev: 1, credits: 2 }).success).toBe(true);
    expect(checkInput.safeParse({ rev: 1, credits: -1 }).success).toBe(false);
    const b = await checkBoard(db.client, checks.db, ids, checks.clock, ["https://news.example/one"]);
    const request = { kind: "check" as const, board: b.board, person: b.ben, revision: { version: b.version, rev: 1 } };
    expect(await startJob(checks.services, { ...request, credits: 2 }, () => {})).toEqual({ status: "refused", reason: "price_changed", price: 1 });
    expect(await read.balance(b.ben)).toBe(5);
    expect(await startJob(checks.services, { ...request, credits: 1 }, () => {})).toMatchObject({ status: "started" });
  });
});

describe("a paused kind's rise", () => {
  test("M4j-7, M4j-8, K-04: a raise waiting for a kind that is switched off isn't announced", async () => {
    const b = await draftBoard(db.client, drafts, ids, 5);
    const ahead = new Date(drafts.clock.now().getTime() + 20 * 86_400_000);
    await addRow("check", 1, 0.095, drafts.clock.now(), { reason: "pause", paused: true });
    // The test writes a raise for the check by hand: its band never raises it, but the table holds what was written.
    await db.client.query("insert into ai_price (kind, credits, cost_cap_usd, effective_at, multiple, reason, paused, created_at) values ('check', 1, 0.095, $1, 2.9, 'raise', true, $2)", [ahead, drafts.clock.now()]);
    const list = await drafts.call("GET", "/api/account/jobs", b.ben);
    expect(list.body.paused).toContain("check");
    expect(list.body.priceChanges ?? []).not.toContainEqual(expect.objectContaining({ kind: "check" }));
  });
});
