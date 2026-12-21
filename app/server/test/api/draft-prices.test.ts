import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createFakeClock, createSeededIds } from "@steelman/shared/testing";
import { buildApp } from "../../src/app.ts";
import { createDatabase } from "../../src/db/database.ts";
import { NOON } from "../support/board.ts";
import { draftBoard, useDraftApi } from "../support/draft-start.ts";
import { useTestDatabase } from "../support/database.ts";

// What each AI draft costs on the job list (K-04, M4f-4): GET
// /api/account/jobs carries `draftPrices`, by kind, only where drafts are
// offered, so the row's form draws its toggle and Start's face carries the
// price. Production offers drafts since December 21, and a service with no
// queue leaves the prices out. Where they're sent, each price is the one a
// start of that kind charges.

const db = useTestDatabase({ migrated: true });
const staging = useDraftApi(db, 7211);
const production = useDraftApi(db, 7215, "production");
const ids = createSeededIds(7213);
let withoutQueue: FastifyInstance;

beforeAll(async () => {
  withoutQueue = buildApp({ clock: createFakeClock(new Date(NOON)), ids: createSeededIds(7217), database: createDatabase(db.url), mode: "test" });
  await withoutQueue.ready();
});
afterAll(async () => {
  await withoutQueue.close();
});

describe("the job list's draft prices", () => {
  test("M4f-4, K-04: outside production, the job list carries both kinds' prices, and each is what a start of that kind charges", async () => {
    const b = await draftBoard(db.client, staging, ids, 20);
    const list = await staging.call("GET", "/api/account/jobs", b.ben);
    expect(list.status).toBe(200);
    const prices = list.body.draftPrices;
    expect(Object.keys(prices).sort()).toEqual(["argument_draft", "wording_draft"]);
    expect(prices.wording_draft).toBeGreaterThan(0);
    expect(prices.argument_draft).toBeGreaterThan(0);

    const wording = await staging.draft(b.board, b.argument, { focus: "" }, b.ben);
    expect(wording.status).toBe(200);
    expect(wording.body.job.price).toBe(prices.wording_draft);
    expect(wording.body.balance).toBe(20 - prices.wording_draft);

    const side = await staging.sideDraft(b.board, b.yes, { focus: "" }, b.ben);
    expect(side.status).toBe(200);
    expect(side.body.job.price).toBe(prices.argument_draft);
    expect(side.body.balance).toBe(20 - prices.wording_draft - prices.argument_draft);
  });

  test("M4f-4, K-04: in production, the job list carries the same draft prices as staging's", async () => {
    const b = await draftBoard(db.client, production, ids);
    const list = await production.call("GET", "/api/account/jobs", b.ben);
    expect(list.status).toBe(200);
    expect(list.body.draftPrices).toEqual((await staging.call("GET", "/api/account/jobs", b.ben)).body.draftPrices);
    expect(Object.keys(list.body.draftPrices).sort()).toEqual(["argument_draft", "wording_draft"]);
    expect(list.body).toHaveProperty("checkPrice");
  });

  test("M4f-4, K-04: a service with no queue leaves the draft prices out", async () => {
    const b = await draftBoard(db.client, staging, ids);
    const response = await withoutQueue.inject({ method: "GET", url: "/api/account/jobs", headers: { "x-steelman-test-user": b.ben } });
    expect(response.statusCode).toBe(200);
    expect(response.json()).not.toHaveProperty("draftPrices");
  });
});
