import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createFakeClock, createSeededIds } from "@steelman/shared/testing";
import { readCheckDetails } from "../../src/check-results.ts";
import { createDatabase } from "../../src/db/database.ts";
import type { Db } from "../../src/db/database.ts";
import { argumentDraftRunner } from "../../src/runner/argument-draft.ts";
import type { ArgumentDraftLine } from "../../src/runner/argument-draft.ts";
import { MODEL_STEP_MS } from "../../src/runner/check.ts";
import type { RecordedAnswer } from "../../src/runner/fake-answers.ts";
import { CHECK_DOES_NOT_FIT, fakeGateway } from "../../src/runner/gateway.ts";
import type { Gateway } from "../../src/runner/gateway.ts";
import { stopJob } from "../../src/runner/jobs.ts";
import type { JobServices } from "../../src/runner/jobs.ts";
import { priceOf } from "../../src/runner/prices.ts";
import { runJob } from "../../src/runner/run.ts";
import { NOON, write } from "../support/board.ts";
import { useApi } from "../support/api.ts";
import { useTestDatabase } from "../support/database.ts";
import { START_CREDITS, argumentBoard, argumentReaders, found, judged, queuedArgument, searchFound, wroteArgument } from "./argument-world.ts";
import { QUOTE, TEXT, counted, noSleep, readPage, savedPages } from "./check-world.ts";

// A partly supporting source is enough for a side's new argument (K-03, K-04;
// plans/build-plan.md, M4g, "A draft with Search on ends with an argument",
// the builder's decision of December 21). The one rewrite is still tried
// first. When it doesn't end in a kept "supports", the original draft posts
// with the pages its own first check kept, each with its own verdict, for the
// usual price. Every page and answer here is recorded.

const db = useTestDatabase({ migrated: true });
useApi(db, { seed: 7601 });
const ids = createSeededIds(7602);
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

const WIDE = "Sunday opening lets every working parent bring their children to borrow books together.";
const NARROW = "Sunday opening can let some weekday workers borrow books alongside their children.";
const pages = savedPages(Object.fromEntries([1, 2, 3].map((n) => [found(n), readPage(found(n), TEXT)])));
const rewrote = (output: Record<string, unknown>, costUsd = 0.02): RecordedAnswer => ({ delayMs: 0, costUsd, outcome: { kind: "answer", output: { givesUp: false, option: "Yes", wording: NARROW, context: "", ...output } } });
const said = (verdict: string, basis: string, limits: string): RecordedAnswer => ({ delayMs: 0, costUsd: 0.001, outcome: { kind: "answer", output: { verdict, quote: QUOTE, basis, limits, answerCut: false } } });
const REFUSED: RecordedAnswer = { delayMs: 0, costUsd: 0.02, outcome: { kind: "refusal" } };
const FAILED: RecordedAnswer = { delayMs: 0, costUsd: 0.02, outcome: { kind: "failure", reason: "It broke." } };

async function draft(answers: { cites?: number[]; rewrite?: RecordedAnswer[]; check: RecordedAnswer[] }, wrap: (inner: Gateway, job: string, b: Awaited<ReturnType<typeof argumentBoard>>) => Gateway = (inner) => inner) {
  const b = await argumentBoard(db.client, appDb, ids, clock);
  const job = await queuedArgument(services, b);
  const cites = answers.cites ?? [1];
  const inner = counted(fakeGateway({ answers: { argument_draft: [searchFound(cites.map(found)), wroteArgument(WIDE, cites), ...(answers.rewrite ?? [])], check: answers.check }, wait: noSleep }));
  const lines: ArgumentDraftLine[] = [];
  const result = await runJob(services, wrap(inner, job, b), job, { argument_draft: argumentDraftRunner({ reader: pages, ids, log: (line) => lines.push(line) }) });
  const posted = await read.posted(b.board);
  return { b, job, result, posted, line: lines[0]!, steps: inner.calls.map((call) => call.step) };
}
type Drafted = Awaited<ReturnType<typeof draft>>;

/** The original draft was posted once, with its kept pages, for the whole price. */
async function expectOriginal({ b, job, result, posted, line }: Drafted, cited: number[] = [1]) {
  expect(result).toMatchObject({ status: "done" });
  expect(posted).toHaveLength(1);
  expect(posted[0]).toMatchObject({ wording: WIDE, context: "Families can only visit at the weekend.", origin_job: job, option_id: b.yes });
  expect((await read.sourcesOf(posted[0].version)).map((one: { locator: string }) => one.locator).sort()).toEqual(cited.map(found));
  expect(await readCheckDetails(appDb, b.board, posted[0].version, false)).toMatchObject({ verdict: "partly", sourcesGiven: cited.length, sourcesUnread: 0 });
  expect(await read.job(job)).toMatchObject({ state: "done", ended_reason: null, draft_counts: { citationsKept: cited.length, citationsPartly: cited.length } });
  expect([await read.spends(job), await read.refunds(job)]).toEqual([1, 0]);
  expect(await read.balance(b.ben)).toBe(START_CREDITS() - priceOf("argument_draft").credits);
  expect(line).toMatchObject({ status: "done", ending: "partly" });
}
async function expectNothing({ b, job, posted }: Drafted, state: string, reason: string) {
  expect(posted).toEqual([]);
  expect(await read.job(job)).toMatchObject({ state, ended_reason: reason });
  expect([await read.spends(job), await read.refunds(job)]).toEqual([1, 1]);
  expect(await read.balance(b.ben)).toBe(START_CREDITS());
}

describe("when the rewrite isn't kept, the original draft posts with its partly supporting pages", () => {
  const ENDINGS: [string, string, RecordedAnswer, RecordedAnswer[], "INFO" | "WARNING"][] = [
    ["gives up", "gave_up", rewrote({ givesUp: true, wording: "" }), [], "INFO"],
    ["can't be posted", "unusable", rewrote({ wording: "See https://elsewhere.test/a." }), [], "INFO"],
    ["argues for another option", "wrong_option", rewrote({ option: "No" }), [], "INFO"],
    ["is the same wording again", "unchanged", rewrote({ wording: WIDE }), [], "INFO"],
    ["is refused", "refused", REFUSED, [], "WARNING"],
    ["fails", "failed", FAILED, [], "WARNING"],
    ["is only partly supported too", "not_kept", rewrote({}), [judged("partly")], "INFO"],
    ["isn't supported", "not_kept", rewrote({}), [judged("doesn't support")], "INFO"],
    ["has a quote that isn't on the page", "not_kept", rewrote({}), [judged("supports", { quote: "These words are nowhere on the page at all, not even once." })], "INFO"],
    ["has its check refused", "check_failed", rewrote({}), [{ ...REFUSED, costUsd: 0.001 }], "WARNING"],
    ["has its check fail", "check_failed", rewrote({}), [{ ...FAILED, costUsd: 0.001 }], "WARNING"],
  ];
  for (const [name, ended, rewrite, second, severity] of ENDINGS) {
    test(`K-03, K-04: a rewrite that ${name}`, async () => {
      const done = await draft({ rewrite: [rewrite, rewrote({})], check: [judged("partly"), ...second] });
      await expectOriginal(done);
      expect(done.steps.filter((step) => step === "rewrite")).toHaveLength(1);
      expect(done.line).toMatchObject({ severity, rewrites: 1, rewriteEnded: ended });
      expect((await read.job(done.job)).draft_counts).toMatchObject({ rewrites: 1, rewriteCostUsd: 0.02 });
    });
  }

  test("K-03: a rewrite that repeats an argument on the side", async () => {
    const seeded = (await db.client.query("select wording from version_revision where origin_job is null limit 1")).rows[0]?.wording as string;
    const done = await draft({ rewrite: [rewrote({ wording: seeded })], check: [judged("partly")] });
    await expectOriginal(done);
    expect(done.line).toMatchObject({ rewriteEnded: "not_new" });
  });

  test("K-03, K-04: a second check that isn't sent, because it doesn't fit", async () => {
    let checks = 0;
    const done = await draft({ rewrite: [rewrote({})], check: [judged("partly")] }, (inner) => ({
      call: (request) => (request.kind === "check" && ++checks === 2 ? Promise.resolve({ status: "failed", reason: CHECK_DOES_NOT_FIT, costUsd: 0 }) : inner.call(request)),
    }));
    await expectOriginal(done);
    expect(done.line).toMatchObject({ rewriteEnded: "check_failed" });
  });

  test("K-03, K-04: a rewrite that isn't sent leaves no mark", async () => {
    const done = await draft({ check: [judged("partly")] });
    await expectOriginal(done);
    expect(done.line).not.toHaveProperty("rewrites");
    expect((await read.job(done.job)).draft_counts).not.toHaveProperty("rewrites");
  });

  test("K-03, K-04: with no time for a rewrite and its check, and with no time left for the check once it was rewritten", async () => {
    const deadline = () => clock.now().getTime() + priceOf("argument_draft").timeCapMinutes * 60_000 - 30_000;
    for (const [step, leave] of [["judge", 2 * MODEL_STEP_MS - 1], ["rewrite", MODEL_STEP_MS - 1]] as const) {
      let ends = 0;
      const done = await draft({ rewrite: [rewrote({})], check: [judged("partly"), judged("supports")] }, (inner) => {
        ends = deadline();
        return {
          async call(request) {
            const answer = await inner.call(request);
            if (request.step === step) clock.advance(ends - clock.now().getTime() - leave);
            return answer;
          },
        };
      });
      await expectOriginal(done);
      expect(done.steps.filter((one) => one === "judge")).toHaveLength(1);
    }
  });

  test("K-03, K-04: when one citation didn't fit its check, no rewrite runs and the page that was checked is enough", async () => {
    let checks = 0;
    const done = await draft({ cites: [1, 2], check: [judged("partly")] }, (inner) => ({
      call: (request) => (request.kind === "check" && ++checks === 2 ? Promise.resolve({ status: "failed", reason: CHECK_DOES_NOT_FIT, costUsd: 0 }) : inner.call(request)),
    }));
    await expectOriginal(done, [1]);
    expect(done.steps).not.toContain("rewrite");
  });

  test("K-03, K-02, C-01: every page the first check kept is attached, each with its own verdict, quote, basis, and limits, and the pages it didn't keep aren't", async () => {
    const done = await draft({
      cites: [1, 2, 3],
      rewrite: [rewrote({ givesUp: true })],
      check: [said("partly", "It asks about weekends.", "It covers one city."), judged("doesn't support"), said("partly", "It asks about children.", "It is one survey.")],
    });
    await expectOriginal(done, [1, 3]);
    expect((await readCheckDetails(appDb, done.b.board, done.posted[0].version, false))!.sources.map(({ name, outcome, quote, basis, limits }) => ({ name, outcome, quote, basis, limits }))).toEqual([
      { name: "Page 1 title", outcome: "partly", quote: QUOTE, basis: "It asks about weekends.", limits: "It covers one city." },
      { name: "Page 3 title", outcome: "partly", quote: QUOTE, basis: "It asks about children.", limits: "It is one survey." },
    ]);
  });
});

describe("what still ends as before", () => {
  test("K-03, K-04: a rewrite that is supported posts instead of the draft, and the log says it was rewritten", async () => {
    const done = await draft({ rewrite: [rewrote({})], check: [judged("partly"), judged("supports")] });
    expect(done.posted.map((one: { wording: string }) => one.wording)).toEqual([NARROW]);
    expect(done.line).toMatchObject({ ending: "rewritten", rewriteEnded: "kept" });
  });

  test("K-04: a rewrite, or its check, that takes the job over its cap posts nothing and gives everything back", async () => {
    const cap = priceOf("argument_draft").costCapUsd;
    await expectNothing(await draft({ rewrite: [rewrote({}, cap)], check: [judged("partly")] }), "failed", "over_cap");
    await expectNothing(await draft({ rewrite: [rewrote({})], check: [judged("partly"), judged("supports", { costUsd: cap })] }), "failed", "over_cap");
  });

  for (const step of ["judge", "rewrite"]) {
    test(`K-03, K-04: a stop, AI turned off, or a deleted option after the ${step} posts nothing and gives everything back`, async () => {
      const after = (change: (job: string, b: Drafted["b"]) => Promise<unknown>) => (inner: Gateway, job: string, b: Drafted["b"]): Gateway => ({
        async call(request) {
          const answer = await inner.call(request);
          if (request.step === step) await change(job, b);
          return answer;
        },
      });
      const answers = { rewrite: [rewrote({ givesUp: true })], check: [judged("partly")] };
      await expectNothing(await draft(answers, after((job, b) => stopJob(services, job, b.ben))), "stopped", "stopped_by_person");
      await expectNothing(await draft(answers, after((_job, b) => db.client.query("update board set ai_on = false where id = $1", [b.board]))), "failed", "ai_turned_off");
      await expectNothing(await draft(answers, after((_job, b) => write(db.client, b.board, (seq) => db.client.query("update option set deleted_at = $2, changed_seq = $3 where id = $1", [b.yes, clock.now(), seq])))), "failed", "option_gone");
    });
  }

  test("K-04: a first check that is refused still ends as that fault", async () => {
    const done = await draft({ cites: [1, 2], check: [judged("partly"), REFUSED] });
    await expectNothing(done, "failed", "refused");
    expect(done.line).toMatchObject({ severity: "WARNING", ending: "refused" });
  });

  test("K-04: a draft with a page that supports it whole is logged as supported", async () => {
    expect((await draft({ cites: [1, 2], check: [judged("partly"), judged("supports")] })).line).toMatchObject({ ending: "supported", citationsKept: 2, citationsPartly: 1 });
  });
});
