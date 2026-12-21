import { describe, expect, test } from "vitest";
import type { CheckSummary } from "@steelman/shared";
import { createSeededIds } from "@steelman/shared/testing";
import type { NotReadReason } from "../../src/ai/limits.ts";
import { grantCredits } from "../../src/credits.ts";
import { checkRunner } from "../../src/runner/check.ts";
import type { RecordedAnswer } from "../../src/runner/fake-answers.ts";
import { fakeGateway } from "../../src/runner/gateway.ts";
import type { ReaderAnswer } from "../../src/runner/reader.ts";
import { runJob } from "../../src/runner/run.ts";
import { editWording } from "../../src/writing.ts";
import { write } from "../support/board.ts";
import { useCheckApi } from "../support/check-start.ts";
import { useTestDatabase } from "../support/database.ts";
import { checkBoard, noSleep, notRead, readPage, readers, said, savedPages } from "./../runner/check-world.ts";
import type { CheckBoard, Cited } from "./../runner/check-world.ts";

// Asking again after a check that gave no verdict (K-02, K-04; the builder's
// decision of December 21). The service refuses everyone, not only the person
// who asked, while asking again can't help, and the refusal spends nothing.
// The board's answer carries when it can help, so the page offers Check again
// by the same rule (checkMayBeAsked in shared/src/check.ts).

const db = useTestDatabase({ migrated: true });
const api = useCheckApi(db, 6711);
const ids = createSeededIds(6713);
const read = readers(db);
const MINUTE = 60_000;

const link = (n: number) => `https://news.example/story-${n}`;

/** A steelman with AI on whose wording cites these sources, with 5 credits each for Ben, a Contributor, and Ana, its Owner. */
async function world(cited: Cited[] = [link(1)]): Promise<CheckBoard> {
  const b = await checkBoard(db.client, api.db, ids, api.clock, cited);
  await api.db.transaction().execute((trx) => grantCredits(trx, { account: b.ana, amount: 5, causedBy: null, at: api.clock.now() }));
  return b;
}
const ask = (b: CheckBoard, as = b.ben, { version = b.version, rev = 1 } = {}) => api.check(b.board, version, rev, as);
/** Runs a started check with these pages (each link's, in order) and recorded answers. */
async function run(b: CheckBoard, job: string, pages: ReaderAnswer[], answers: RecordedAnswer[] = []): Promise<void> {
  const reader = savedPages(Object.fromEntries(b.links.map((page, index) => [page, pages[index]!])));
  await runJob(api.services, fakeGateway({ answers: { check: answers }, wait: noSleep }), job, { check: checkRunner({ reader, log: () => {} }) });
}
/** Ben's check of the wording, which read these pages and gave no verdict. */
async function unread(b: CheckBoard, pages: ReaderAnswer[], answers: RecordedAnswer[] = []): Promise<string> {
  const started = await ask(b);
  expect(started.status).toBe(200);
  const job = started.body.job.job as string;
  await run(b, job, pages, answers);
  expect(await read.job(job)).toMatchObject({ state: "failed", ended_reason: "read_nothing" });
  return job;
}
const cannot = (n: number, reason: NotReadReason) => notRead(link(n), reason);
/** The check as the wording's row carries it in this reader's board. */
const shown = async (b: CheckBoard, as = b.ben): Promise<CheckSummary | undefined> =>
  ((await api.call("GET", `/api/boards/${b.board}`, as)).body.versions as { id: string; check?: CheckSummary }[]).find((row) => row.id === b.version)!.check;
const mark = (b: CheckBoard, source: string, unavailable: boolean) =>
  write(db.client, b.board, (seq) =>
    db.client.query("update source set unavailable_at = $2, unavailable_by = $3, changed_seq = $4 where id = $1", [source, unavailable ? api.clock.now() : null, unavailable ? b.ana : null, seq]),
  );
/** Each person asks, is refused for this reason, and keeps their credits. */
async function refusedForEveryone(b: CheckBoard, status: number, reason: string): Promise<void> {
  for (const person of [b.ben, b.ana]) {
    const before = await read.balance(person);
    expect(await ask(b, person)).toEqual({ status, body: { status: "refused", reason } });
    expect(await read.balance(person)).toBe(before);
  }
}

describe("when asking again can't help", () => {
  test("K-02, K-04: after a check that met only a paywall, the person who asked and everyone else are refused, even a week later, and nothing is spent", async () => {
    const b = await world();
    await unread(b, [cannot(1, "preview")]);
    expect((await shown(b))?.askAgain).toBeNull();
    expect((await shown(b, b.ana))?.askAgain).toBeNull();
    await refusedForEveryone(b, 409, "nothing_changed");
    api.clock.advance(7 * 24 * 60 * MINUTE);
    await refusedForEveryone(b, 409, "nothing_changed");
  });

  test("K-02: sources AI read and couldn't judge, with a dead link, are refused too", async () => {
    const b = await world([link(1), link(2), link(3)]);
    const pages = b.links.map((page, index) => (index === 1 ? notRead(page, "dead_link", { status: 404 }) : readPage(page)));
    await unread(b, pages, [said("not enough to judge"), said("not enough to judge")]);
    await refusedForEveryone(b, 409, "nothing_changed");
  });

  test("K-02: another wording of the same steelman, which cites the same source, can still be checked", async () => {
    const b = await world();
    await unread(b, [cannot(1, "blocked")]);
    await write(db.client, b.board, async (seq) => {
      await db.client.query("insert into revision_source (version_id, rev, source_id, board_id) values ($1, 1, $2, $3) on conflict do nothing", [b.otherVersion, b.source, b.board]);
      await db.client.query("update version set changed_seq = $2 where id = $1", [b.otherVersion, seq]);
    });
    expect((await ask(b, b.ana, { version: b.otherVersion })).status).toBe(200);
    expect(await ask(b, b.ana)).toMatchObject({ status: 409 });
  });

  test("K-02: an edit of the wording brings the check back at once, for the new revision", async () => {
    const b = await world();
    await unread(b, [cannot(1, "sign_in")]);
    expect(await editWording(api.services, b.board, b.ana, b.version, { baseRev: 1, wording: "Sunday is the only free day for most working parents.", context: "" })).toMatchObject({ status: "done" });
    const check = await shown(b);
    expect(check).toMatchObject({ verdict: "unread", outOfDate: true });
    expect(check).not.toHaveProperty("askAgain");
    expect((await ask(b, b.ben, { rev: 2 })).status).toBe(200);
  });

  test("K-02, C-02: clearing the unavailable mark of a source the check skipped brings it back, and marking the dead link doesn't", async () => {
    const b = await world([link(1), { link: link(2), unavailable: true }]);
    const skipped = b.sources[b.links.indexOf(link(2))]!;
    const dead = b.sources[b.links.indexOf(link(1))]!;
    await unread(b, b.links.map((page) => notRead(page, "dead_link", { status: 404 })));
    await refusedForEveryone(b, 409, "nothing_changed");

    await mark(b, skipped, false);
    expect(await shown(b)).not.toHaveProperty("askAgain");
    await mark(b, dead, true);
    await mark(b, dead, false);
    expect((await ask(b)).status).toBe(200);

    // The new check read both, and both are dead, so clearing a mark again brings nothing back.
    const again = (await db.client.query("select id from ai_job where board_id = $1 and state = 'queued'", [b.board])).rows[0].id as string;
    await run(b, again, b.links.map((page) => notRead(page, "dead_link", { status: 404 })));
    await mark(b, skipped, true);
    await mark(b, skipped, false);
    await refusedForEveryone(b, 409, "nothing_changed");
  });

  test("K-02: a check that failed and saved no result leaves things as they were: with no check before it, anyone may ask at once", async () => {
    const b = await world();
    const started = await ask(b);
    await run(b, started.body.job.job, [readPage(link(1))], [{ delayMs: 0, costUsd: 0.001, outcome: { kind: "failure", reason: "timeout" } }]);
    expect(await shown(b)).toBeUndefined();
    expect((await ask(b, b.ana)).status).toBe(200);
  });
});

describe("when the cause may pass", () => {
  test("K-02, K-04: after a check that met only a slow site, everyone is refused for an hour, and at 61 minutes anyone may ask", async () => {
    const b = await world();
    await unread(b, [cannot(1, "timeout")]);
    const at = new Date((await shown(b))!.at).getTime();
    expect((await shown(b))?.askAgain).toBe(new Date(at + 60 * MINUTE).toISOString());
    expect((await shown(b, b.ana))?.askAgain).toBe(new Date(at + 60 * MINUTE).toISOString());
    await refusedForEveryone(b, 429, "too_soon");
    api.clock.advance(59 * MINUTE);
    await refusedForEveryone(b, 429, "too_soon");
    api.clock.advance(2 * MINUTE);
    expect((await ask(b, b.ana)).status).toBe(200);
  });

  test("K-02: a reader that doesn't answer, and a slow site beside a paywall, wait the hour too, and the next check starts its own hour", async () => {
    const b = await world([link(1), link(2)]);
    const pages: ReaderAnswer[] = b.links.map((page, index) => (index === 0 ? { answered: false } : notRead(page, "preview")));
    await unread(b, pages);
    await refusedForEveryone(b, 429, "too_soon");
    api.clock.advance(61 * MINUTE);
    await unread(b, b.links.map((page, index) => notRead(page, index === 0 ? "server_error" : "preview")));
    await refusedForEveryone(b, 429, "too_soon");
    api.clock.advance(59 * MINUTE);
    await refusedForEveryone(b, 429, "too_soon");
    api.clock.advance(2 * MINUTE);
    expect((await ask(b)).status).toBe(200);
  });

  test("K-02: a quote that isn't on the page waits the hour, even beside a dead link, because the next check may quote it correctly", async () => {
    const b = await world([link(1), link(2)]);
    await unread(b, b.links.map((page, index) => (index === 0 ? readPage(page) : notRead(page, "dead_link", { status: 404 }))), [said("supports", { quote: "These words are nowhere on the page that the reader saved" })]);
    await refusedForEveryone(b, 429, "too_soon");
    api.clock.advance(61 * MINUTE);
    expect((await ask(b, b.ana)).status).toBe(200);
  });

  test("K-02: the wait is one wording's: another wording can be checked at once, and an edit ends it", async () => {
    const b = await world();
    await unread(b, [cannot(1, "server_error")]);
    await write(db.client, b.board, async (seq) => {
      await db.client.query("insert into revision_source (version_id, rev, source_id, board_id) values ($1, 1, $2, $3) on conflict do nothing", [b.otherVersion, b.source, b.board]);
      await db.client.query("update version set changed_seq = $2 where id = $1", [b.otherVersion, seq]);
    });
    expect((await ask(b, b.ana, { version: b.otherVersion })).status).toBe(200);
    await refusedForEveryone(b, 429, "too_soon");
    expect(await editWording(api.services, b.board, b.ana, b.version, { baseRev: 1, wording: "Sunday is the only free day for most working parents.", context: "" })).toMatchObject({ status: "done" });
    expect((await ask(b, b.ben, { rev: 2 })).status).toBe(200);
  });

  test("K-02, K-04: when the hour ends and two people ask at the same moment, one check starts and one credit is spent", async () => {
    const b = await world();
    await unread(b, [cannot(1, "timeout")]);
    api.clock.advance(61 * MINUTE);
    const answers = await Promise.all([ask(b, b.ben), ask(b, b.ana), ask(b, b.ben), ask(b, b.ana)]);
    expect(answers.map((answer) => answer.status).sort()).toEqual([200, 409, 409, 409]);
    for (const refused of answers.filter((answer) => answer.status === 409)) expect(refused.body.reason).toBe("already_checking");
    expect((await read.balance(b.ben)) + (await read.balance(b.ana))).toBe(9);
  });

  test("K-02, K-04: people who press as a check ends with no verdict are told it is running or to wait, and none starts another", async () => {
    for (const [reason, waits] of [["timeout", "too_soon"], ["preview", "nothing_changed"]] as const) {
      const b = await world();
      const started = await ask(b);
      const running = run(b, started.body.job.job, [cannot(1, reason)]);
      const answers: { status: number; body: { reason?: string } }[] = [];
      let over = false;
      void running.then(() => (over = true));
      while (!over) answers.push(...(await Promise.all([ask(b, b.ana), ask(b, b.ben)])));
      await running;
      answers.push(await ask(b, b.ana));
      for (const answer of answers) expect(["already_checking", waits]).toContain(answer.body.reason);
      expect(answers.at(-1)!.body.reason).toBe(waits);
      expect((await db.client.query("select count(*)::int as n from ai_job where board_id = $1", [b.board])).rows[0].n).toBe(1);
    }
  });
});

describe("why a check gave no verdict", () => {
  /** The check's job as this person's job list sends it. */
  const listed = async (person: string, job: string) => ((await api.call("GET", "/api/account/jobs", person)).body.ended as { job: string; endedReason: string; why?: unknown }[]).find((each) => each.job === job)!;

  test("K-02, K-04: when every source ended for one cause, the wording's row names it to everyone, and so does the asker's job list", async () => {
    const one = await world();
    const job = await unread(one, [cannot(1, "blocked")]);
    expect((await shown(one))?.why).toEqual({ ending: "blocked", sources: 1 });
    expect((await shown(one, one.ana))?.why).toEqual({ ending: "blocked", sources: 1 });
    expect(await listed(one.ben, job)).toMatchObject({ endedReason: "read_nothing", why: { ending: "blocked", sources: 1 } });

    const two = await world([link(1), link(2)]);
    const both = await unread(two, two.links.map((page) => notRead(page, "dead_link", { status: 404 })));
    expect((await shown(two))?.why).toEqual({ ending: "dead_link", sources: 2 });
    expect((await listed(two.ben, both)).why).toEqual({ ending: "dead_link", sources: 2 });
  });

  test("K-02, K-04: when the causes differ, or the check has a verdict, neither names one", async () => {
    const b = await world([link(1), link(2)]);
    const job = await unread(b, b.links.map((page, index) => notRead(page, index === 0 ? "blocked" : "preview")));
    expect(await shown(b)).not.toHaveProperty("why");
    expect(await listed(b.ben, job)).not.toHaveProperty("why");

    const good = await world();
    const started = await ask(good);
    await run(good, started.body.job.job, [readPage(link(1))], [said("supports")]);
    expect(await shown(good)).toMatchObject({ verdict: "supports" });
    expect(await shown(good)).not.toHaveProperty("why");
    expect(await listed(good.ben, started.body.job.job)).not.toHaveProperty("why");
  });
});
