import { describe, expect, test } from "vitest";
import { createSeededIds } from "@steelman/shared/testing";
import { draftBoard, useDraftApi } from "../support/draft-start.ts";
import { useTestDatabase } from "../support/database.ts";

// The job list's waiting raises (K-04, M4j-7; plans/build-plan.md, M4j,
// "Notice"). GET /api/account/jobs carries `priceChanges`, each waiting
// raise's kind, credits, and date, in the 30 days before it takes effect, so
// a button's hint and the Credits card can say it. With none waiting it is
// left out, so existing answers keep their shape. A raise that has taken
// effect is the price, and is no longer a change.

const db = useTestDatabase({ migrated: true });
const api = useDraftApi(db, 7401);
const ids = createSeededIds(7403);
const DAY = 86_400_000;

async function addRow(kind: string, credits: number, effective: Date, reason = "raise") {
  await db.client.query("insert into ai_price (kind, credits, cost_cap_usd, effective_at, multiple, reason, paused, created_at) values ($1, $2, 0.9, $3, 2.9, $4, false, $5)", [
    kind,
    credits,
    effective,
    reason,
    api.clock.now(),
  ]);
}

describe("the job list's price changes", () => {
  test("M4j-7, K-04: with no raise waiting, the list leaves priceChanges out", async () => {
    const b = await draftBoard(db.client, api, ids, 20);
    const list = await api.call("GET", "/api/account/jobs", b.ben);
    expect(list.status).toBe(200);
    expect(list.body).not.toHaveProperty("priceChanges");
  });

  test("M4j-7, K-04: a waiting raise is listed with its kind, credits, and date, while the face keeps the old price, and on the date it is the price and leaves the list", async () => {
    const b = await draftBoard(db.client, api, ids, 20);
    const from = new Date(api.clock.now().getTime() + 30 * DAY);
    await addRow("wording_draft", 12, from);
    // A hold written the same week changes nothing in the list.
    await addRow("wording_draft", 10, api.clock.now(), "hold");

    const before = await api.call("GET", "/api/account/jobs", b.ben);
    expect(before.body.priceChanges).toEqual([{ kind: "wording_draft", credits: 12, from: from.toISOString() }]);
    expect(before.body.draftPrices.wording_draft).toBe(10);

    api.clock.advance(30 * DAY);
    const after = await api.call("GET", "/api/account/jobs", b.ben);
    expect(after.body).not.toHaveProperty("priceChanges");
    expect(after.body.draftPrices.wording_draft).toBe(12);
  });
});
