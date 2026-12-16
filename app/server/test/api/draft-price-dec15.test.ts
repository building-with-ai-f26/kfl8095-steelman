import { describe, expect, test } from "vitest";
import { createSeededIds } from "@steelman/shared/testing";
import { DAILY_CEILING_USD } from "../../src/runner/jobs.ts";
import { priceOf } from "../../src/runner/prices.ts";
import { draftBoard, useDraftApi } from "../support/draft-start.ts";
import { useTestDatabase } from "../support/database.ts";

// A wording draft costs 10 credits after the builder's decision of December
// 15 (K-04, M4f-6; plans/ai-buildout.md §13, answer 25). A start with 10
// credits leaves nothing, and a start with 9 is refused for credits and spends
// nothing.

const db = useTestDatabase({ migrated: true });
const api = useDraftApi(db, 7511);
const ids = createSeededIds(7513);

const balance = async (person: string): Promise<number> => (await db.client.query("select balance from credit_account where account_id = $1", [person])).rows[0]?.balance ?? 0;
const jobCount = async (person: string): Promise<number> => (await db.client.query("select count(*)::int as n from ai_job where asked_by = $1", [person])).rows[0].n;

describe("a wording draft's price of 10 credits", () => {
  test("M4f-6, K-04: a draft started with 10 credits costs 10 and leaves a balance of 0", async () => {
    const b = await draftBoard(db.client, api, ids, 10);
    const answer = await api.draft(b.board, b.argument, { focus: "" }, b.ben);
    expect(answer.status).toBe(200);
    expect(answer.body).toMatchObject({ status: "started", balance: 0, job: { kind: "wording_draft", price: 10 } });
    expect(await balance(b.ben)).toBe(0);
    const row = (await db.client.query("select price, cost_cap_usd from ai_job where id = $1", [answer.body.job.job])).rows[0];
    expect(row.price).toBe(10);
    expect(Number(row.cost_cap_usd)).toBe(0.75);
  });

  test("M4f-6, K-04: a draft started with 9 credits is refused for credits and spends nothing", async () => {
    const b = await draftBoard(db.client, api, ids, 9);
    const answer = await api.draft(b.board, b.argument, { focus: "" }, b.ben);
    expect(answer).toEqual({ status: 409, body: { status: "refused", reason: "short", price: 10, balance: 9 } });
    expect(await balance(b.ben)).toBe(9);
    expect(await jobCount(b.ben)).toBe(0);
  });

  test("M4f-6, K-04: with six researched drafts waiting at their 75¢ cap, a seventh start is refused with daily_ceiling and spends nothing", async () => {
    // Only these drafts count today: any left by the tests before are stopped, as their askers would.
    const active = (await db.client.query("select id, asked_by from ai_job where state in ('queued', 'running')")).rows;
    for (const { id, asked_by } of active) await api.call("POST", `/api/account/jobs/${id}/stop`, asked_by);
    const cap = priceOf("wording_draft").costCapUsd;
    expect(Math.floor(DAILY_CEILING_USD / cap)).toBe(6);
    for (let n = 0; n < 6; n++) {
      const b = await draftBoard(db.client, api, ids, 10);
      expect((await api.draft(b.board, b.argument, { focus: "" }, b.ben)).status, `draft ${n + 1}`).toBe(200);
    }
    const seventh = await draftBoard(db.client, api, ids, 10);
    expect(await api.draft(seventh.board, seventh.argument, { focus: "" }, seventh.ben)).toEqual({ status: 429, body: { status: "refused", reason: "daily_ceiling" } });
    expect(await balance(seventh.ben)).toBe(10);
    expect(await jobCount(seventh.ben)).toBe(0);
  });
});
