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

// Download your data names each credit row's AI job kind (K-04, M-07, M4f-4;
// the builder's decision of Dec 12, number 16), as the usage list does since
// credit-row-kind.test.ts: the export's credit rows are read with the same
// left join of the job the ledger row points to. A row with no job (a grant,
// a purchase, a spend from before jobs) has no kind key at all, so the export
// of a person who never ran an AI job is what it always was.

const db = useTestDatabase({ migrated: true });
const api = useApi(db, { seed: 7361 });
const ids = createSeededIds(7362);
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

/** A job of this person's written straight to the table, already ended, as credit-row-kind.test.ts writes one. */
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

describe("Download your data names each credit row's AI job kind", () => {
  test("M4f-4, K-04, M-07: a wording draft's spend and refund and a check's spend carry their kinds, and a grant carries none", async () => {
    const b = await seedBoard(db.client, ids);
    const ada = await addAccount(db.client, ids, "export_kind", { confirmed: true });
    await asApp((trx) => grantCredits(trx, { account: ada, amount: 10, causedBy: null, at: AT }));
    const draft = await addJob(b, ada, "wording_draft");
    const spend = await spendFor(ada, draft, 1);
    await asApp((trx) => refundSpend(trx, { spend, note: "ai_turned_off", job: draft, at: minutesLater(2) }));
    const check = await spendFor(ada, await addJob(b, ada, "check"), 3);

    const { status, body } = await api.get("/api/account/data", { as: ada });

    expect(status).toBe(200);
    expect(body.credits).toEqual({
      balance: 7,
      rows: [
        { id: check, reason: "spend", amount: -3, at: minutesLater(3).toISOString(), kind: "check" },
        { id: expect.any(String), reason: "refund", amount: 3, at: minutesLater(2).toISOString(), note: "ai_turned_off", kind: "wording_draft" },
        { id: spend, reason: "spend", amount: -3, at: minutesLater(1).toISOString(), kind: "wording_draft" },
        { id: expect.any(String), reason: "grant", amount: 10, at: AT.toISOString() },
      ],
    });
    expect(body.credits.rows[3]).not.toHaveProperty("kind");
  });

  test("M4f-4, K-04, M-07: the export's rows are History's rows and every AI spend, kind and all, and the join adds or drops none", async () => {
    const b = await seedBoard(db.client, ids);
    const ada = await addAccount(db.client, ids, "export_same", { confirmed: true });
    await asApp((trx) => grantCredits(trx, { account: ada, amount: 100, causedBy: null, at: AT }));
    for (let n = 1; n <= 12; n++) {
      if (n % 2 === 0) await spendFor(ada, await addJob(b, ada, n % 4 === 0 ? "check" : "wording_draft"), n);
      else await asApp((trx) => spendCredits(trx, { account: ada, price: 3, at: minutesLater(n) }));
    }

    const exported = (await api.get("/api/account/data", { as: ada })).body.credits;
    const listed = (await api.get("/api/account/credits", { as: ada })).body;

    expect(exported.rows).toHaveLength(13);
    expect(listed).toEqual({ balance: exported.balance, rows: exported.rows.filter((row: { reason: string }) => row.reason !== "spend" && row.reason !== "refund"), more: false });
    expect(exported.rows.filter((row: { kind?: string }) => row.kind === "check")).toHaveLength(3);
    expect(exported.rows.filter((row: { kind?: string }) => row.kind === "wording_draft")).toHaveLength(3);
  });

  test("M4f-4, K-04, M-07: another person's job on the same board never adds a row or a kind to the export", async () => {
    const b = await seedBoard(db.client, ids);
    const ada = await addAccount(db.client, ids, "export_mine", { confirmed: true });
    const ben = await addAccount(db.client, ids, "export_theirs", { confirmed: true });
    for (const person of [ada, ben]) await asApp((trx) => grantCredits(trx, { account: person, amount: 5, causedBy: null, at: AT }));
    await spendFor(ben, await addJob(b, ben, "wording_draft"), 1);

    expect((await api.get("/api/account/data", { as: ada })).body.credits).toEqual({ balance: 5, rows: [{ id: expect.any(String), reason: "grant", amount: 5, at: AT.toISOString() }] });
  });
});
