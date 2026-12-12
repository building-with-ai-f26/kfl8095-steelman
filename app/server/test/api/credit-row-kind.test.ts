import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createSeededIds } from "@steelman/shared/testing";
import { grantCredits, refundSpend, spendCredits } from "../../src/credits.ts";
import { createDatabase } from "../../src/db/database.ts";
import type { Db } from "../../src/db/database.ts";
import type { Trx } from "../../src/write-path.ts";
import { NOON, addAccount, seedBoard } from "../support/board.ts";
import type { SeededBoard } from "../support/board.ts";
import { useApi } from "../support/api.ts";
import { useTestDatabase } from "../support/database.ts";

// The usage list says what an AI spend was for (K-04, K-03, M4f-4): GET
// /api/account/credits names the kind of AI job a spend or its refund paid
// for, read from the job the ledger row points to, so the page can say "You
// asked AI for a clearer wording." and choose a draft's own refund sentence.
// A row with no job (a grant, a purchase, a spend from before jobs) is sent
// as it always was, with no kind at all. The join never changes which rows
// come back or how many, so the page size and the cursor hold.

const db = useTestDatabase({ migrated: true });
const api = useApi(db, { seed: 7341 });
const ids = createSeededIds(7342);
const AT = new Date(NOON);
let kysely: Db;
beforeAll(() => {
  kysely = createDatabase(db.url);
});
afterAll(async () => {
  await kysely.destroy();
});

const asApp = <T>(work: (trx: Trx) => Promise<T>): Promise<T> =>
  kysely.transaction().execute(async (trx) => {
    await sql`set local role steelman_app`.execute(trx);
    return work(trx);
  });
const minutesLater = (minutes: number) => new Date(AT.getTime() + minutes * 60_000);

/** A job of this person's written straight to the table, already ended, as the M4f-1 tests write one. */
async function addJob(b: SeededBoard, person: string, kind: "wording_draft" | "check"): Promise<string> {
  const job = ids.itemId();
  await db.client.query(
    "insert into ai_job (id, kind, board_id, argument_id, version_id, rev, asked_by, price, price_version, cost_cap_usd, state, created_at, ended_at) values ($1, $2, $3, $4, $5, $6, $7, 3, 'v1', 0.01, 'stopped', $8, $8)",
    [job, kind, b.board, kind === "wording_draft" ? b.argument : null, kind === "check" ? b.version : null, kind === "check" ? 1 : null, person, AT],
  );
  return job;
}

/** A spend of this person's for the job, `minutes` after noon, and its ledger row's number. */
async function spendFor(person: string, job: string, minutes: number): Promise<string> {
  const spent = await asApp((trx) => spendCredits(trx, { account: person, price: 3, job, at: minutesLater(minutes) }));
  if (spent.status !== "spent") throw new Error("The spend didn't go through");
  return spent.entry;
}

describe("a spend and its refund name their AI job's kind", () => {
  test("M4f-4, K-04, K-03: a wording draft's spend carries kind wording_draft, and its refund carries the same kind and its note", async () => {
    const b = await seedBoard(db.client, ids);
    const ada = await addAccount(db.client, ids, "kind_draft", { confirmed: true });
    await asApp((trx) => grantCredits(trx, { account: ada, amount: 10, causedBy: null, at: AT }));
    const job = await addJob(b, ada, "wording_draft");
    const spend = await spendFor(ada, job, 1);
    await asApp((trx) => refundSpend(trx, { spend, note: "ai_turned_off", job, at: minutesLater(2) }));

    const { status, body } = await api.get("/api/account/credits", { as: ada });

    expect(status).toBe(200);
    expect(body).toEqual({
      balance: 10,
      rows: [
        { id: expect.any(String), reason: "refund", amount: 3, at: minutesLater(2).toISOString(), note: "ai_turned_off", kind: "wording_draft" },
        { id: spend, reason: "spend", amount: -3, at: minutesLater(1).toISOString(), kind: "wording_draft" },
        { id: expect.any(String), reason: "grant", amount: 10, at: AT.toISOString() },
      ],
      more: false,
    });
    expect(body.rows[2]).not.toHaveProperty("kind");
  });

  test("M4f-4, K-04: an evidence check's spend carries its own kind", async () => {
    const b = await seedBoard(db.client, ids);
    const ada = await addAccount(db.client, ids, "kind_check", { confirmed: true });
    await asApp((trx) => grantCredits(trx, { account: ada, amount: 5, causedBy: null, at: AT }));
    const job = await addJob(b, ada, "check");
    await spendFor(ada, job, 1);

    const { body } = await api.get("/api/account/credits", { as: ada });

    expect(body.rows[0]).toEqual({ id: expect.any(String), reason: "spend", amount: -3, at: minutesLater(1).toISOString(), kind: "check" });
  });

  test("M4f-4, K-04: a grant, and a spend with no job, carry no kind key at all", async () => {
    const ada = await addAccount(db.client, ids, "kind_none", { confirmed: true });
    await asApp((trx) => grantCredits(trx, { account: ada, amount: 5, causedBy: null, at: AT }));
    await asApp((trx) => spendCredits(trx, { account: ada, price: 1, at: minutesLater(1) }));

    const { body } = await api.get("/api/account/credits", { as: ada });

    expect(body.rows.map((row: { reason: string }) => row.reason)).toEqual(["spend", "grant"]);
    for (const row of body.rows) expect(row).not.toHaveProperty("kind");
  });
});

describe("the join changes neither which rows come back nor how many", () => {
  test("M4f-4, K-04: with jobs among them, the rows still page at 50 and then the rest, newest first", async () => {
    const b = await seedBoard(db.client, ids);
    const ada = await addAccount(db.client, ids, "kind_pages", { confirmed: true });
    await asApp((trx) => grantCredits(trx, { account: ada, amount: 200, causedBy: null, at: AT }));
    for (let n = 1; n <= 52; n++) {
      if (n % 2 === 0) await spendFor(ada, await addJob(b, ada, n % 4 === 0 ? "check" : "wording_draft"), n);
      else await asApp((trx) => spendCredits(trx, { account: ada, price: 3, at: minutesLater(n) }));
    }

    const first = (await api.get("/api/account/credits", { as: ada })).body;
    expect(first.rows).toHaveLength(50);
    expect(first.more).toBe(true);
    expect(first.rows.map((row: { at: string }) => row.at)).toEqual(Array.from({ length: 50 }, (_, i) => minutesLater(52 - i).toISOString()));
    expect(first.rows[0]).toMatchObject({ kind: "check" });
    expect(first.rows[1]).not.toHaveProperty("kind");
    expect(first.rows[2]).toMatchObject({ kind: "wording_draft" });

    const second = (await api.get(`/api/account/credits?before=${first.rows.at(-1).id}`, { as: ada })).body;
    expect(second.rows.map((row: { reason: string; at: string }) => [row.reason, row.at])).toEqual([
      ["spend", minutesLater(2).toISOString()],
      ["spend", minutesLater(1).toISOString()],
      ["grant", AT.toISOString()],
    ]);
    expect(second.rows[0]).toMatchObject({ kind: "wording_draft" });
    expect(second.more).toBe(false);
    expect(second.balance).toBe(200 - 52 * 3);
  });

  test("M4f-4, K-04: another person's job rows never appear, even when their job is on the same board", async () => {
    const b = await seedBoard(db.client, ids);
    const ada = await addAccount(db.client, ids, "kind_mine", { confirmed: true });
    const ben = await addAccount(db.client, ids, "kind_theirs", { confirmed: true });
    for (const person of [ada, ben]) await asApp((trx) => grantCredits(trx, { account: person, amount: 5, causedBy: null, at: AT }));
    const theirs = await spendFor(ben, await addJob(b, ben, "wording_draft"), 1);

    const mine = (await api.get("/api/account/credits", { as: ada })).body;
    expect(mine).toEqual({ balance: 5, rows: [{ id: expect.any(String), reason: "grant", amount: 5, at: AT.toISOString() }], more: false });
    expect(mine.rows.map((row: { id: string }) => row.id)).not.toContain(theirs);
    expect((await api.get("/api/account/credits", { as: ben })).body.rows[0]).toMatchObject({ id: theirs, kind: "wording_draft" });
  });
});
