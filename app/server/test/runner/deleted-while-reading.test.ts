import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createFakeClock, createSeededIds } from "@steelman/shared/testing";
import { deleteAccount } from "../../src/account.ts";
import { createDatabase } from "../../src/db/database.ts";
import type { Db } from "../../src/db/database.ts";
import { deleteSteelman, eraseSteelman, restoreSteelman } from "../../src/deleted-boards.ts";
import { checkRunner } from "../../src/runner/check.ts";
import { sketchRunner } from "../../src/runner/sketch.ts";
import { fakeGateway } from "../../src/runner/gateway.ts";
import { startJob } from "../../src/runner/jobs.ts";
import type { JobServices } from "../../src/runner/jobs.ts";
import { runJob } from "../../src/runner/run.ts";
import type { RunResult } from "../../src/runner/run.ts";
import { wordingDraftRunner } from "../../src/runner/wording-draft.ts";
import { NOON } from "../support/board.ts";
import { useTestDatabase } from "../support/database.ts";
import { checkBoard, counted, notRead, queuedCheck, readPage, readers, savedPages } from "./check-world.ts";
import type { CheckBoard } from "./check-world.ts";
import { draftBoard, link, queuedDraft } from "./draft-world.ts";

// A steelman deleted while an AI job reads a page it links to (I-08, K-02,
// M-07; the second reader's finding of December 17). Reading a page takes up
// to two minutes, and what was read was saved outside the steelman's lock, so
// a page that came back after the erasure left its address and its words
// behind for good.

const db = useTestDatabase({ migrated: true });
const ids = createSeededIds(3831);
const clock = createFakeClock(new Date(NOON));
const read = readers(db);
let appDb: Db;
let watch: Db;
let services: JobServices;
beforeAll(() => {
  const url = new URL(db.url);
  url.searchParams.set("options", "-c role=steelman_app");
  appDb = createDatabase(url.href);
  watch = createDatabase(db.url);
  services = { db: appDb, clock, ids };
});
afterAll(async () => {
  await appDb.destroy();
  await watch.destroy();
});

const done = async (answer: Promise<{ status: string } | string>) => {
  const said = await answer;
  expect(typeof said === "string" ? said : said.status).toBe("done");
};
const deleteForever = async (b: CheckBoard) => {
  await done(deleteSteelman(services, b.board, b.ana));
  await done(eraseSteelman(services, b.board, b.ana));
};
const username = async (account: string): Promise<string> => (await db.client.query("select username from account where id = $1", [account])).rows[0].username;

/** Both kinds of job that read a wording's own sources, each run with `during` while its first page is being read. */
const KINDS = {
  "an evidence check": async (pages: Parameters<typeof savedPages>[0], during: (b: CheckBoard) => Promise<void>) => {
    const b = await checkBoard(db.client, appDb, ids, clock, [link(1), link(2)]);
    return { b, ...(await run(await queuedCheck(services, b), pages, () => during(b))) };
  },
  "a wording draft": async (pages: Parameters<typeof savedPages>[0], during: (b: CheckBoard) => Promise<void>) => {
    const b = await draftBoard(db.client, appDb, ids, clock, [link(1), link(2)]);
    return { b, ...(await run(await queuedDraft(services, b), pages, () => during(b))) };
  },
};
async function run(job: string, pages: Parameters<typeof savedPages>[0], during: () => Promise<void>): Promise<{ job: string; result: RunResult; askedAfter: number; reads: string[] }> {
  let first = true;
  // A draft asks the model where to look before it reads anything, so only what is asked after the deletion counts.
  let askedBefore = 0;
  const gateway = counted(fakeGateway({ answers: {} }));
  const reader = savedPages(pages, {
    before: async () => {
      if (!first) return;
      first = false;
      askedBefore = gateway.calls.length;
      await during();
    },
  });
  const result = await runJob(services, gateway, job, { check: checkRunner({ reader, log: () => {} }), wording_draft: wordingDraftRunner({ reader, ids, log: () => {} }) });
  return { job, result, askedAfter: gateway.calls.length - askedBefore, reads: reader.calls };
}
const PAGES = { [link(1)]: readPage(link(1)), [link(2)]: readPage(link(2)) };

describe("a steelman deleted while a page is being read", () => {
  for (const [kind, start] of Object.entries(KINDS)) {
    for (const [what, during] of [
      ["deleted", (b: CheckBoard) => done(deleteSteelman(services, b.board, b.ana))],
      ["deleted forever", deleteForever],
      ["erased with its Owner's account", async (b: CheckBoard) => done(deleteAccount(appDb, clock, b.ana, await username(b.ana)))],
    ] as const) {
      test(`I-08, K-02, K-03, M-07: ${kind} saves nothing of a page that comes back after the steelman is ${what}, and asks no model about it`, async () => {
        const ran = await start(PAGES, async (b) => {
          // With nobody else added to it, its Owner's account takes it along. Ben, who asked, came by its link.
          if (what === "erased with its Owner's account") await db.client.query("delete from board_member where board_id = $1 and role <> 'owner'", [b.board]);
          await during(b);
        });
        expect(await read.snapshots(ran.b.board)).toEqual([]);
        // Its Owner's deletion ends the job. Their account's doesn't end another person's, which then fails, having nothing to save.
        expect(ran.result.status).toBe(what === "erased with its Owner's account" ? "failed" : "ended_meanwhile");
        expect(ran.askedAfter).toBe(0);
        expect(await read.refunds(ran.job)).toBe(1);
      });
    }
  }

  test("I-08, K-02: a page that couldn't be read leaves no address behind either", async () => {
    const ran = await KINDS["an evidence check"]({ [link(1)]: notRead(link(1), "dead_link", { status: 404 }), [link(2)]: notRead(link(2), "dead_link", { status: 404 }) }, deleteForever);
    expect(await read.snapshots(ran.b.board)).toEqual([]);
  });

  test("I-08, K-02: a page that comes back while the deletion is being saved waits for it, and then saves nothing", async () => {
    let committed: Promise<unknown> | undefined;
    const ran = await KINDS["an evidence check"](PAGES, async (b) => {
      await db.client.query("begin");
      await db.client.query("select take_change_number($1)", [b.board]);
      await db.client.query("update board set deleted_at = now(), trashed_at = now() where id = $1", [b.board]);
      await db.client.query("update ai_job set state = 'cancelled', ended_at = now() where board_id = $1", [b.board]);
      // Committed once the save waits on the board, or after five seconds when nothing does.
      committed = (async () => {
        for (let tries = 0; tries < 2000; tries++) {
          const waits = await sql<{ n: string }>`select count(*) as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`.execute(watch);
          if (Number(waits.rows[0]!.n) > 0) break;
          await new Promise((resolve) => setImmediate(resolve));
        }
        await db.client.query("commit");
      })();
    });
    await committed;
    expect(await read.snapshots(ran.b.board)).toEqual([]);
  });

  test("I-08, K-02: a steelman restored before the page comes back keeps it, though the check has ended", async () => {
    const ran = await KINDS["an evidence check"](PAGES, async (b) => {
      await done(deleteSteelman(services, b.board, b.ana));
      await done(restoreSteelman(services, b.board, b.ana));
    });
    expect(await read.snapshots(ran.b.board)).toMatchObject([{ asked_url: ran.reads[0], read: true }]);
    expect(ran.result.status).toBe("ended_meanwhile");
  });
});

describe("a draft without sources on a steelman that is gone", () => {
  test("M4g-7, I-08, M-07: one waiting in the queue when its steelman is erased with its Owner's account asks no model, and its credit comes back", async () => {
    const b = await checkBoard(db.client, appDb, ids, clock, [link(1)]);
    // Ben came by the link, which is still on when the steelman is erased, so only the look at the steelman itself stops his draft.
    await db.client.query("update account set email = $2, email_verified = true where id = $1", [b.ben, `${b.ben.toLowerCase()}@example.test`]);
    await db.client.query("delete from board_member where board_id = $1 and role <> 'owner'", [b.board]);
    const started = await startJob(services, { kind: "argument_sketch", board: b.board, person: b.ben, option: b.yes }, () => {});
    if (started.status !== "started") throw new Error(JSON.stringify(started));
    const job = started.job.job;
    await done(deleteAccount(appDb, clock, b.ana, await username(b.ana)));
    const gateway = counted(fakeGateway({ answers: {} }));
    const result = await runJob(services, gateway, job, { argument_sketch: sketchRunner({ ids, log: () => {} }) });
    expect(result).toMatchObject({ status: "failed", costUsd: 0 });
    expect(gateway.calls).toEqual([]);
    expect(await read.refunds(job)).toBe(1);
  });
});
