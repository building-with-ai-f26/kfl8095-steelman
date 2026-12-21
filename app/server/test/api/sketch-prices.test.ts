import { describe, expect, test } from "vitest";
import { createSeededIds } from "@steelman/shared/testing";
import { draftBoard, useDraftApi } from "../support/draft-start.ts";
import { useTestDatabase } from "../support/database.ts";

// What each draft without sources costs on the job list (M4g-8, K-04): GET
// /api/account/jobs carries `sketchPrices` beside `draftPrices`, only where
// drafts are offered, so the forms' Start shows the price with Search off.
// Each is the one a start with `research: false` charges.

const db = useTestDatabase({ migrated: true });
const staging = useDraftApi(db, 7231);
const production = useDraftApi(db, 7235, "production");
const ids = createSeededIds(7233);

describe("the job list's prices of drafts without sources", () => {
  test("M4g-8, K-04: outside production, the job list carries both kinds' prices, and each is what a start with Search off charges", async () => {
    const b = await draftBoard(db.client, staging, ids, 20);
    const list = await staging.call("GET", "/api/account/jobs", b.ben);
    expect(list.status).toBe(200);
    const prices = list.body.sketchPrices;
    expect(prices).toEqual({ wording_sketch: 1, argument_sketch: 1 });

    const wording = await staging.draft(b.board, b.argument, { focus: "", research: false }, b.ben);
    expect(wording.status).toBe(200);
    expect(wording.body.job).toMatchObject({ kind: "wording_sketch", price: prices.wording_sketch });
    const side = await staging.sideDraft(b.board, b.yes, { focus: "", research: false }, b.ben);
    expect(side.status).toBe(200);
    expect(side.body.job).toMatchObject({ kind: "argument_sketch", price: prices.argument_sketch });
    expect(side.body.balance).toBe(20 - prices.wording_sketch - prices.argument_sketch);
  });

  test("M4g-8, K-04: in production, the job list carries them too", async () => {
    const b = await draftBoard(db.client, production, ids);
    const list = await production.call("GET", "/api/account/jobs", b.ben);
    expect(list.body.sketchPrices).toEqual({ wording_sketch: 1, argument_sketch: 1 });
  });
});
