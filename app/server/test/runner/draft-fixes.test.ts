import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { DRAFT_FOCUS_MAX, JOB_STEPS } from "@steelman/shared";
import type { BoardSnapshot } from "@steelman/shared";
import { createFakeClock, createSeededIds } from "@steelman/shared/testing";
import { grantCredits } from "../../src/credits.ts";
import { createDatabase } from "../../src/db/database.ts";
import type { Db } from "../../src/db/database.ts";
import { searchView } from "../../src/runner/argument-draft.ts";
import { withoutAddresses } from "../../src/runner/check.ts";
import type { RecordedAnswer } from "../../src/runner/fake-answers.ts";
import { fakeGateway } from "../../src/runner/gateway.ts";
import { startJob } from "../../src/runner/jobs.ts";
import type { JobServices } from "../../src/runner/jobs.ts";
import { runJob } from "../../src/runner/run.ts";
import { wordingDraftRunner } from "../../src/runner/wording-draft.ts";
import type { WordingDraftInput } from "../../src/runner/wording-draft.ts";
import { NOON, seedBoard } from "../support/board.ts";
import { useTestDatabase } from "../support/database.ts";
import { counted, noSleep, readPage, savedPages } from "./check-world.ts";
import { draftBoard, draftReaders, link, queuedDraft, wrote } from "./draft-world.ts";

// The second reader's fixes for the drafts' runner (M4f-2, M4g-1, K-03, K-04):
// a kind that posts to the board never runs the test job's generic steps; a
// drafted wording is cleaned of compatibility forms, control characters, and
// format characters before it is judged, posted, and compared; the model is
// given each source's text and not its address; and searchView cuts the note
// to the route's maximum.

const db = useTestDatabase({ migrated: true });
const ids = createSeededIds(6401);
const clock = createFakeClock(new Date(NOON));
let appDb: Db;
let services: JobServices;
const read = draftReaders(db);

beforeAll(() => {
  const url = new URL(db.url);
  url.searchParams.set("options", "-c role=steelman_app");
  appDb = createDatabase(url.href);
  services = { db: appDb, clock, ids };
});
afterAll(async () => {
  await appDb.destroy();
});

const answer = (costUsd = 0.001): RecordedAnswer => ({ delayMs: 0, costUsd, outcome: { kind: "answer", output: { text: "An answer." } } });

describe("a kind that posts to the board", () => {
  test("M4g-1, K-03, K-04: a delivered argument draft with no run of its own fails with error and refunds, even when the gateway would answer every step", async () => {
    const b = await seedBoard(db.client, ids);
    await db.client.query("update board set ai_on = true where id = $1", [b.board]);
    await appDb.transaction().execute((trx) => grantCredits(trx, { account: b.ben, amount: 10, causedBy: null, at: clock.now() }));
    const started = await startJob(services, { kind: "argument_draft", board: b.board, person: b.ben, option: b.yes, focus: "Find a study." }, () => {});
    if (started.status !== "started") throw new Error(JSON.stringify(started));
    const job = started.job.job;
    const gateway = counted(fakeGateway({ answers: { argument_draft: JOB_STEPS.argument_draft.map(() => answer()) }, wait: noSleep }));

    expect(await runJob(services, gateway, job)).toEqual({ status: "failed", reason: "error", costUsd: 0 });
    expect(gateway.calls).toEqual([]);
    expect(await read.job(job)).toMatchObject({ state: "failed", ended_reason: "error", focus: null, version_id: null });
    expect(await read.refunds(job)).toBe(1);
    expect(await read.balance(b.ben)).toBe(10);
  });

  test("M4c-4, K-02: the test job, which posts nothing, still runs its generic steps to done", async () => {
    const b = await seedBoard(db.client, ids);
    await db.client.query("update board set ai_on = true where id = $1", [b.board]);
    await appDb.transaction().execute((trx) => grantCredits(trx, { account: b.ben, amount: 5, causedBy: null, at: clock.now() }));
    const started = await startJob(services, { kind: "test", board: b.board, person: b.ben }, () => {});
    if (started.status !== "started") throw new Error(JSON.stringify(started));
    const gateway = counted(fakeGateway({ answers: { test: JOB_STEPS.test.map(() => answer()) }, wait: noSleep }));

    expect(await runJob(services, gateway, started.job.job)).toEqual({ status: "done", costUsd: 0.003, model: "fake" });
    expect(gateway.calls.map((call) => call.step)).toEqual([...JOB_STEPS.test]);
    expect(await read.refunds(started.job.job)).toBe(0);
  });
});

/** Runs a queued draft of a fresh board with this recorded wording, and answers the run and what the model was given. */
async function draftWith(wording: string, focus = "") {
  const b = await draftBoard(db.client, appDb, ids, clock, [link(1)]);
  const job = await queuedDraft(services, b, focus);
  const gateway = counted(fakeGateway({ answers: { wording_draft: [wrote(wording)] }, wait: noSleep }));
  const reader = savedPages({ [link(1)]: readPage(link(1)) });
  const result = await runJob(services, gateway, job, { wording_draft: wordingDraftRunner({ reader, ids, log: () => {} }) });
  return { b, job, result, input: gateway.calls.find((call) => call.step === "write")?.input as WordingDraftInput | undefined };
}

describe("a drafted wording is cleaned before it is judged", () => {
  const slipped: { name: string; wording: string }[] = [
    { name: "a zero-width space alone", wording: "​" },
    { name: "zero-width spaces and a word joiner alone", wording: "​⁠﻿" },
    { name: "an address split by a zero-width space", wording: "Most visitors want Sundays, says evil​.com about it." },
    { name: "an address with a full-width dot", wording: "Most visitors want Sundays, says evil．com about it." },
    { name: "an address with a one-dot leader", wording: "Most visitors want Sundays, says evil․com about it." },
    { name: "a scheme with a full-width colon", wording: "Most visitors want Sundays, see https：//evil.example now." },
    { name: "an address hidden by a right-to-left override", wording: "Most visitors want Sundays, see evil‮.‬com now." },
    { name: "an address split by a control character", wording: "Most visitors want Sundays, says evil\u0007.com about it." },
    { name: "control characters alone", wording: "\u0000\u0007\u001B" },
  ];
  for (const { name, wording } of slipped) {
    test(`M4f-2, K-03, K-04: a wording with ${name} fails it with draft_unusable, refunded, with nothing posted`, async () => {
      const { b, job, result } = await draftWith(wording);
      expect(result).toEqual({ status: "failed", reason: "draft_unusable", costUsd: 0.002 });
      expect(await read.job(job)).toMatchObject({ state: "failed", ended_reason: "draft_unusable", version_id: null });
      expect(await read.refunds(job)).toBe(1);
      expect(await read.posted(b.board)).toEqual([]);
    });
  }

  test("M4f-2, K-03: the posted wording is the cleaned one: compatibility forms made plain and invisible characters taken out", async () => {
    const { b, result } = await draftWith("Many​ people can only visit on Ｓunday‮.");
    expect(result).toMatchObject({ status: "done" });
    expect((await read.posted(b.board))[0]!.wording).toBe("Many people can only visit on Sunday.");
  });

  test("M4f-2, K-03, K-04: draft_same compares the cleaned wording, so invisible characters don't make a copy look new", async () => {
    const { b, job, result } = await draftWith("Sunday is the only​ free day for many ｐeople.");
    expect(result).toEqual({ status: "failed", reason: "draft_same", costUsd: 0.002 });
    expect(await read.refunds(job)).toBe(1);
    expect(await read.posted(b.board)).toEqual([]);
  });

  test("M4e-5, M4f-2, K-02: the check's basis and limits lose the same slipped addresses, and ordinary text keeps its words", () => {
    for (const text of ["See evil​.com now.", "See evil．com now.", "See evil․com now.", "See https：//evil.example/page now.", "See evil\u0007.com now."]) {
      expect(withoutAddresses(text), JSON.stringify(text)).toBe("See (link removed) now.");
    }
    for (const text of ["It covers one city, e.g. Austin, in 2025.", "About 3.5 percent of U.S. adults said so.", "It says “most” visitors — not all."]) {
      expect(withoutAddresses(text)).toBe(text);
    }
  });
});

describe("what the model is given", () => {
  test("M4f-2, K-03: each source is given as its text alone, with no address", async () => {
    const { input } = await draftWith("Many people can only visit on Sunday.");
    expect(input!.sources).toHaveLength(1);
    expect(Object.keys(input!.sources[0]!)).toEqual(["text"]);
    expect(JSON.stringify(input)).not.toContain(link(1));
  });
});

describe("searchView's note", () => {
  const steelman = {
    board: { question: "Should our library open on Sundays?" },
    options: [{ id: "yes", name: "Yes", deleted: false }],
    arguments: [],
    versions: [],
    order: { arguments: {}, versions: {} },
  } as unknown as BoardSnapshot;

  test("M4g-1, K-03: searchView cuts a note longer than the route's maximum to that maximum", () => {
    expect(DRAFT_FOCUS_MAX).toBe(200);
    expect(searchView(steelman, "yes", "x".repeat(DRAFT_FOCUS_MAX + 50)).note).toBe("x".repeat(DRAFT_FOCUS_MAX));
    expect(searchView(steelman, "yes", `  ${"y".repeat(DRAFT_FOCUS_MAX)}  `).note).toBe("y".repeat(DRAFT_FOCUS_MAX));
    expect(searchView(steelman, "yes", "Find a study.").note).toBe("Find a study.");
  });
});
