import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createFakeClock, createSeededIds } from "@steelman/shared/testing";
import { JOB_STEPS } from "@steelman/shared";
import { createDatabase } from "../../src/db/database.ts";
import type { Db } from "../../src/db/database.ts";
import type { RecordedAnswer } from "../../src/runner/fake-answers.ts";
import { fakeGateway } from "../../src/runner/gateway.ts";
import { startJob } from "../../src/runner/jobs.ts";
import type { JobServices } from "../../src/runner/jobs.ts";
import { priceOf } from "../../src/runner/prices.ts";
import { runJob } from "../../src/runner/run.ts";
import { sketchRunner } from "../../src/runner/sketch.ts";
import { NOON } from "../support/board.ts";
import { useApi } from "../support/api.ts";
import { useTestDatabase } from "../support/database.ts";
import { argumentReaders } from "./argument-world.ts";
import { checkBoard, counted, noSleep } from "./check-world.ts";
import type { CheckBoard } from "./check-world.ts";

// The draft without sources in the runner (M4g-7, K-03, K-04, A-03, A-05; the
// M4g backlog's M4g-7 row). One model call with sketchView's answer, then the
// asker's write: a wording at the end of the row, or a new argument at the
// bottom of the side, with no sources and with origin_job set. No request
// leaves for the fetcher or for a search. Every ending without a post gives
// the credit back. The price is read from the price list, never pinned.

const db = useTestDatabase({ migrated: true });
useApi(db, { seed: 6901 });
const ids = createSeededIds(6902);
const clock = createFakeClock(new Date(NOON));
let appDb: Db;
let services: JobServices;
const read = argumentReaders(db);

beforeAll(() => {
  const url = new URL(db.url);
  url.searchParams.set("options", "-c role=steelman_app");
  appDb = createDatabase(url.href);
  services = { db: appDb, clock, ids };
});
afterAll(async () => {
  await appDb.destroy();
});

type Kind = "wording_sketch" | "argument_sketch";
const NEW = "Sunday opening lets working parents bring their children to borrow books together.";

async function queued(kind: Kind) {
  const b = await checkBoard(db.client, appDb, ids, clock, ["https://cited.test/one"]);
  const start = await startJob(services, { kind, board: b.board, person: b.ben, ...(kind === "wording_sketch" ? { argument: b.argument } : { option: b.yes }), focus: "Think about families." }, () => {});
  if (start.status !== "started") throw new Error(JSON.stringify(start));
  return { b, job: start.job.job };
}

const wrote = (wording: unknown, context = "Families can only visit at the weekend."): RecordedAnswer => ({ delayMs: 0, costUsd: 0.002, outcome: { kind: "answer", output: { wording, context } } });
/** An argument sketch's recorded answer, which names its option first (Dec 16): the board's side 1 is "Yes". */
const argued = (wording: unknown, context = "Families can only visit at the weekend."): RecordedAnswer => ({ delayMs: 0, costUsd: 0.002, outcome: { kind: "answer", output: { option: "Yes", wording, context } } });

async function run(kind: Kind, job: string, answers: RecordedAnswer[], before?: () => Promise<unknown>) {
  const inner = counted(fakeGateway({ answers: { [kind]: answers }, wait: noSleep }));
  const gateway = before
    ? {
        async call(request: Parameters<typeof inner.call>[0]) {
          await before();
          return inner.call(request);
        },
      }
    : inner;
  const runner = sketchRunner({ ids, log: () => {} });
  const result = await runJob(services, gateway, job, { [kind]: runner });
  return { result, calls: inner.calls };
}

const balance = async (person: string): Promise<number> => (await db.client.query("select balance from credit_account where account_id = $1", [person])).rows[0]?.balance ?? 0;

async function expectRefunded(b: CheckBoard, job: string, reason: string) {
  expect(await read.job(job)).toMatchObject({ state: "failed", ended_reason: reason });
  expect(await read.spends(job)).toBe(1);
  expect(await read.refunds(job)).toBe(1);
  expect(await balance(b.ben)).toBe(5);
  expect(await read.posted(b.board)).toEqual([]);
}

describe("the draft without sources' kinds", () => {
  test("M4g-7, K-04: each kind costs 1 credit with a 9¢ cap and a 5-minute time cap, with its measured cost, and has the one step write", () => {
    for (const kind of ["wording_sketch", "argument_sketch"] as const) {
      expect(priceOf(kind)).toMatchObject({ credits: 1, costCapUsd: 0.09, timeCapMinutes: 5, measured: { estimate: false } });
      expect(JOB_STEPS[kind]).toEqual(["write"]);
    }
  });
});

describe("a draft without sources posts with no sources", () => {
  test("M4g-7, K-03, A-03: a wording sketch posts a wording at the end of the row with no sources, the job's origin, and no fetch or search", async () => {
    const { b, job } = await queued("wording_sketch");
    const { result, calls } = await run("wording_sketch", job, [wrote(NEW)]);
    expect(result).toMatchObject({ status: "done" });
    expect(calls.map((call) => `${call.kind}:${call.step}`)).toEqual(["wording_sketch:write"]);
    const input = JSON.stringify(calls[0]!.input);
    expect(input).not.toContain("cited.test");
    const posted = (await db.client.query("select v.id, v.argument_id, r.wording, r.context, r.origin_job from version v join version_revision r on r.version_id = v.id and r.rev = 1 where r.origin_job = $1", [job])).rows;
    expect(posted).toEqual([{ id: expect.any(String), argument_id: b.argument, wording: NEW, context: "", origin_job: job }]);
    expect(await read.sourcesOf(posted[0].id)).toEqual([]);
    expect(await read.job(job)).toMatchObject({ state: "done", version_id: posted[0].id, rev: 1, focus: null });
    expect(await balance(b.ben)).toBe(5 - priceOf("wording_sketch").credits);
  });

  test("M4g-7, K-03, A-03: an argument sketch posts a new argument at the bottom of the side with its context, no sources, and the job's origin", async () => {
    const { b, job } = await queued("argument_sketch");
    const { result, calls } = await run("argument_sketch", job, [argued(NEW)]);
    expect(result).toMatchObject({ status: "done" });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.input).toMatchObject({ side: 1, focus: "Think about families." });
    const [posted, ...more] = await read.posted(b.board);
    expect(more).toEqual([]);
    expect(posted).toMatchObject({ option_id: b.yes, author_id: b.ben, wording: NEW, context: "Families can only visit at the weekend.", origin_job: job });
    expect(posted.argument_seq).toBe(posted.version_seq);
    expect(await read.sourcesOf(posted.version)).toEqual([]);
    expect(await read.resultOf(job)).toBeUndefined();
  });
});

describe("a draft without sources ends without a post and gives the credit back", () => {
  test("M4g-7, K-03: a wording the row already holds ends draft_same", async () => {
    const { b, job } = await queued("wording_sketch");
    const first = (await db.client.query("select wording from version_revision where version_id = $1", [b.version])).rows[0].wording as string;
    expect(await run("wording_sketch", job, [wrote(first.toUpperCase())])).toMatchObject({ result: { status: "failed", reason: "draft_same" } });
    await expectRefunded(b, job, "draft_same");
  });

  test("M4g-7, K-03: an argument that repeats one on the side ends not_new", async () => {
    const { b, job } = await queued("argument_sketch");
    const first = (await db.client.query("select wording from version_revision where version_id = $1", [b.version])).rows[0].wording as string;
    expect(await run("argument_sketch", job, [argued(first)])).toMatchObject({ result: { status: "failed", reason: "not_new" } });
    await expectRefunded(b, job, "not_new");
  });

  test("M4g-7, K-03: an unusable wording ends draft_unusable", async () => {
    const { b, job } = await queued("argument_sketch");
    expect(await run("argument_sketch", job, [wrote("Read **this** at https://x.test.")])).toMatchObject({ result: { status: "failed", reason: "draft_unusable" } });
    await expectRefunded(b, job, "draft_unusable");
  });

  const DURING: [string, string, (b: CheckBoard) => Promise<unknown>][] = [
    ["the steelman closed", "no_longer_allowed", (b) => db.client.query("update board set closed_at = $2 where id = $1", [b.board, NOON])],
    [
      "the asker made a Voter",
      "no_longer_allowed",
      async (b) => {
        await db.client.query("update board set general_access = 'invited' where id = $1", [b.board]);
        await db.client.query("update board_member set role = 'voter' where board_id = $1 and account_id = $2", [b.board, b.ben]);
      },
    ],
    ["AI turned off for the steelman", "ai_turned_off", (b) => db.client.query("update board set ai_on = false where id = $1", [b.board])],
  ];
  for (const kind of ["wording_sketch", "argument_sketch"] as const) {
    for (const [name, reason, change] of DURING) {
      test(`M4g-7, K-03, K-04: ${kind}: ${name} during the run ends ${reason}, refunded, with nothing posted`, async () => {
        const { b, job } = await queued(kind);
        const { result } = await run(kind, job, [kind === "argument_sketch" ? argued(NEW) : wrote(NEW)], () => change(b));
        expect(result).toMatchObject({ status: "failed", reason });
        await expectRefunded(b, job, reason);
      });
    }
  }

  test("M4g-7, K-04: a refusal ends refused, and a cost over the cap ends over_cap", async () => {
    const one = await queued("argument_sketch");
    expect(await run("argument_sketch", one.job, [{ delayMs: 0, costUsd: 0.001, outcome: { kind: "refusal" } }])).toMatchObject({ result: { status: "failed", reason: "refused" } });
    await expectRefunded(one.b, one.job, "refused");
    const two = await queued("wording_sketch");
    expect(await run("wording_sketch", two.job, [{ ...wrote(NEW), costUsd: priceOf("wording_sketch").costCapUsd + 0.01 }])).toMatchObject({ result: { status: "failed", reason: "over_cap" } });
    await expectRefunded(two.b, two.job, "over_cap");
  });
});

describe("asking again before the model call (the second reader, Dec 15)", () => {
  for (const kind of ["wording_sketch", "argument_sketch"] as const) {
    for (const [name, reason, change] of [
      ["AI turned off", "ai_turned_off", (b: CheckBoard) => db.client.query("update board set ai_on = false where id = $1", [b.board])],
      ["the steelman closed", "no_longer_allowed", (b: CheckBoard) => db.client.query("update board set closed_at = $2 where id = $1", [b.board, NOON])],
    ] as const) {
      test(`M4g-7, K-03, K-04: ${kind}: ${name} before the run ends ${reason} with no model call, refunded`, async () => {
        const { b, job } = await queued(kind);
        await change(b);
        const { result, calls } = await run(kind, job, [wrote(NEW)]);
        expect(result).toMatchObject({ status: "failed", reason });
        expect(calls).toEqual([]);
        await expectRefunded(b, job, reason);
      });
    }
  }
});
