import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createFakeClock, createSeededIds } from "@steelman/shared/testing";
import { readCheckDetails } from "../../src/check-results.ts";
import { createDatabase } from "../../src/db/database.ts";
import type { Db } from "../../src/db/database.ts";
import { checkRunner } from "../../src/runner/check.ts";
import { fakeGateway } from "../../src/runner/gateway.ts";
import type { Gateway } from "../../src/runner/gateway.ts";
import { stopJob } from "../../src/runner/jobs.ts";
import type { JobServices } from "../../src/runner/jobs.ts";
import { runJob } from "../../src/runner/run.ts";
import type { Reader } from "../../src/runner/reader.ts";
import { buildRunner } from "../../src/runner/server.ts";
import { NOON, write } from "../support/board.ts";
import { useTestDatabase } from "../support/database.ts";
import { checkBoard, counted, noSleep, queuedCheck, readPage, readers, said, savedPages } from "../runner/check-world.ts";
import type { CheckBoard } from "../runner/check-world.ts";

// The evidence check against what happens around it while it runs (M4e-5,
// K-02, K-04; plans/ai-buildout.md §4, "How AI output joins the board", rule
// 1, and the M4e backlog's choices). A stop between sources ends the job with
// no result. A wording deleted meanwhile leaves no result and one refund, and
// one edited meanwhile gets the result for the revision it read. A job
// delivered twice runs once. No transaction is open while the reader or the
// model is called, so a check that takes minutes holds no lock.

const db = useTestDatabase({ migrated: true });
const ids = createSeededIds(5601);
const clock = createFakeClock(new Date(NOON));
let appDb: Db;
let services: JobServices;
const read = readers(db);

beforeAll(() => {
  const url = new URL(db.url);
  url.searchParams.set("options", "-c role=steelman_app");
  appDb = createDatabase(url.href);
  services = { db: appDb, clock, ids };
});
afterAll(async () => {
  await appDb.destroy();
});

const link = (n: number) => `https://news.example/story-${n}`;

async function queued(links: string[]): Promise<{ b: CheckBoard; job: string; reader: Reader & { calls: string[] } }> {
  const b = await checkBoard(db.client, appDb, ids, clock, links);
  const job = await queuedCheck(services, b);
  return { b, job, reader: savedPages(Object.fromEntries(b.links.map((page) => [page, readPage(page)]))) };
}

const runCheck = (job: string, gateway: Gateway, reader: Reader) => runJob(services, gateway, job, { check: checkRunner({ reader, log: () => {} }) });

/** Deletes the wording as a write to the board does: under the board's next change number. */
const deleteWording = (b: CheckBoard) => write(db.client, b.board, (seq) => db.client.query("update version set deleted_at = $2, changed_seq = $3 where id = $1", [b.version, NOON, seq]));

/** Edits the wording into a revision 2, as a write to the board does. */
const editWording = (b: CheckBoard) =>
  write(db.client, b.board, async (seq) => {
    await db.client.query(
      `insert into version_revision (version_id, board_id, rev, wording, context, why, created_by, created_at)
       values ($1, $2, 2, 'Sunday is the only free day for most working parents.', '', 'edited', $3, $4)`,
      [b.version, b.board, b.ana, NOON],
    );
    await db.client.query("update version set current_rev = 2, changed_seq = $2 where id = $1", [b.version, seq]);
  });

describe("a check while things change", () => {
  test("M4e-5, K-02, K-04: a stop between sources ends the job stopped and refunded, with no result and no second model call", async () => {
    const { b, job, reader } = await queued([link(1), link(2)]);
    // Ben presses Stop while the model reads the first source.
    const wait = async () => void expect(await stopJob(services, job, b.ben)).toEqual({ status: "stopped" });
    const gateway = counted(fakeGateway({ answers: { check: [said("supports"), said("supports")] }, wait }));

    expect(await runCheck(job, gateway, reader)).toEqual({ status: "ended_meanwhile", costUsd: 0.001 });

    expect(gateway.calls).toHaveLength(1);
    expect(await read.job(job)).toMatchObject({ state: "stopped", ended_reason: "stopped_by_person" });
    expect(await read.refunds(job)).toBe(1);
    expect(await read.balance(b.ben)).toBe(5);
    expect(await read.result(job)).toBeUndefined();
  });

  test("M4e-5, K-02, K-04: a stop after the last model call leaves no result, and the job stays stopped with one refund", async () => {
    const { b, job, reader } = await queued([link(1)]);
    // The stop lands after the last model call and before the save: the save finds the job ended and writes nothing.
    let calls = 0;
    const gateway: Gateway = {
      async call(request) {
        calls++;
        const answer = await fakeGateway({ answers: { check: [said("supports")] }, wait: noSleep }).call(request);
        await stopJob(services, job, b.ben);
        return answer;
      },
    };

    expect(await runCheck(job, gateway, reader)).toEqual({ status: "ended_meanwhile", costUsd: 0.001 });
    expect(calls).toBe(1);
    expect(await read.result(job)).toBeUndefined();
    expect(await read.refunds(job)).toBe(1);
    expect(await read.balance(b.ben)).toBe(5);
  });

  test("M4e-5, K-02, K-04: a wording deleted during the run leaves no result and one refund", async () => {
    const { b, job, reader } = await queued([link(1)]);
    const gateway = counted(fakeGateway({ answers: { check: [said("supports")] }, wait: () => deleteWording(b).then(() => {}) }));

    expect(await runCheck(job, gateway, reader)).toEqual({ status: "failed", reason: "wording_gone", costUsd: 0.001 });

    expect(await read.job(job)).toMatchObject({ state: "failed", ended_reason: "wording_gone", cost_usd: "0.001" });
    expect(await read.refunds(job)).toBe(1);
    expect(await read.balance(b.ben)).toBe(5);
    expect(await read.result(job)).toBeUndefined();
  });

  test("M4e-5, K-02, K-04: a wording deleted before the run reads nothing and calls no model", async () => {
    const { b, job, reader } = await queued([link(1)]);
    await deleteWording(b);
    const gateway = counted(fakeGateway({ answers: { check: [said("supports")] }, wait: noSleep }));

    expect(await runCheck(job, gateway, reader)).toEqual({ status: "failed", reason: "wording_gone", costUsd: 0 });
    expect(reader.calls).toEqual([]);
    expect(gateway.calls).toEqual([]);
    expect(await read.refunds(job)).toBe(1);
  });

  test("M4e-5, K-02, K-04: a wording edited during the run gets a result for the revision it read, is charged, and shows as out of date", async () => {
    const { b, job, reader } = await queued([link(1)]);
    const gateway = counted(fakeGateway({ answers: { check: [said("supports")] }, wait: () => editWording(b).then(() => {}) }));

    expect(await runCheck(job, gateway, reader)).toMatchObject({ status: "done" });

    expect(gateway.calls[0]!.input).toMatchObject({ wording: "Sunday is the only free day for many people." });
    expect(await read.result(job)).toMatchObject({ verdict: "supports", rev: 1 });
    expect(await read.balance(b.ben)).toBe(4);
    expect(await readCheckDetails(appDb, b.board, b.version, false)).toMatchObject({ rev: 1, outOfDate: true });
  });

  test("M4e-5, K-02: a check delivered twice at once runs once: each source is read once and the model is called once", async () => {
    const { b, job, reader } = await queued([link(1), link(2)]);
    const gateway = counted(fakeGateway({ answers: { check: [said("supports"), said("supports")] }, wait: noSleep }));
    const runner = buildRunner({ services: { db: appDb, clock }, gateway, kinds: { check: checkRunner({ reader, log: () => {} }) } });

    const answers = await Promise.all([1, 2].map(() => runner.inject({ method: "POST", url: `/jobs/${job}/run` })));
    await runner.close();

    expect(answers.map((response) => response.json().status).sort()).toEqual(["done", "skipped"]);
    expect([...reader.calls].sort()).toEqual([...b.links].sort());
    expect(gateway.calls).toHaveLength(2);
    expect(await read.result(job)).toMatchObject({ verdict: "supports", sources_given: 2 });
  });
});

describe("no transaction stays open across a reader or model call", () => {
  test("M4e-5, K-02: while the reader and the gateway are called, no connection to this database is idle in a transaction", async () => {
    const { b, job } = await queued([link(1), link(2)]);
    const open = async () =>
      (await db.client.query("select count(*)::int as n from pg_stat_activity where datname = current_database() and state like 'idle in transaction%'")).rows[0].n as number;
    const seen: { reader: number[]; gateway: number[] } = { reader: [], gateway: [] };
    const reader = savedPages(Object.fromEntries(b.links.map((page) => [page, readPage(page)])), { before: async () => void seen.reader.push(await open()) });
    const inner = fakeGateway({ answers: { check: [said("supports"), said("supports")] }, wait: noSleep });
    const gateway: Gateway = {
      async call(request) {
        seen.gateway.push(await open());
        return inner.call(request);
      },
    };

    expect(await runCheck(job, gateway, reader)).toMatchObject({ status: "done" });
    expect(seen).toEqual({ reader: [0, 0], gateway: [0, 0] });
  });
});
