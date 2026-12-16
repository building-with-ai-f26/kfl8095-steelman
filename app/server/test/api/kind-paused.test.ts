import { describe, expect, test } from "vitest";
import { createSeededIds } from "@steelman/shared/testing";
import { spendCredits } from "../../src/credits.ts";
import { parseOperatorArgs, runOperator } from "../../src/jobs/operator.ts";
import { reprice } from "../../src/payments/reprice.ts";
import { buildMarginEmail } from "../../src/payments/report-email.ts";
import { checkRunner } from "../../src/runner/check.ts";
import { fakeGateway } from "../../src/runner/gateway.ts";
import type { AlertLine } from "../../src/runner/jobs.ts";
import { runJob } from "../../src/runner/run.ts";
import type { Trx } from "../../src/write-path.ts";
import { addAccount } from "../support/board.ts";
import { useCheckApi } from "../support/check-start.ts";
import { useTestDatabase } from "../support/database.ts";
import { checkBoard, noSleep, readPage, readers, said, savedPages } from "../runner/check-world.ts";
import type { CheckBoard } from "../runner/check-world.ts";

// An action that loses money switches itself off (K-04, M4j-8;
// plans/build-plan.md, M4j, "Turning an action back on"). The weekly reprice
// writes a `pause` row for a kind whose mean loaded cost passes what its
// credits bring in, with at least 20 jobs, and prints the alert line
// ai_kind_paused. A start of a paused kind is refused with kind_paused and
// spends nothing, the job list names it so its button isn't drawn, and jobs
// already queued run as usual. The operator's `resume <kind>` writes a
// `resume` row, and the next reprice judges only the jobs started since.

const db = useTestDatabase({ migrated: true });
const api = useCheckApi(db, 7501);
const ids = createSeededIds(7503);
const read = readers(db);
const DAY = 86_400_000;
const list = { data: [] };
const listFetch = async (): Promise<Response> => new Response(JSON.stringify(list), { status: 200 });

/** `n` ended checks, each charged 1 credit and costing `costUsd`, started a day before the service's clock. */
async function addChecks(n: number, costUsd: number): Promise<void> {
  const b = await checkBoard(db.client, api.db, ids, api.clock, ["https://news.example/a"]);
  const payer = await addAccount(db.client, ids, `payer_${ids.itemId().slice(0, 6).toLowerCase()}`, { confirmed: true });
  const { grantCredits } = await import("../../src/credits.ts");
  await api.db.transaction().execute((trx) => grantCredits(trx, { account: payer, amount: n, causedBy: null, at: api.clock.now() }));
  const at = new Date(api.clock.now().getTime() - DAY);
  for (let i = 0; i < n; i++) {
    const id = ids.itemId();
    await api.db.transaction().execute(async (trx: Trx) => {
      await trx.insertInto("ai_job").values({ id, kind: "check", board_id: b.board, asked_by: payer, price: 1, price_version: "m4j-8-test", cost_cap_usd: 0.095, state: "queued", created_at: at }).execute();
      const spent = await spendCredits(trx, { account: payer, price: 1, job: id, at });
      if (spent.status !== "spent") throw new Error("The test's spend came up short");
      await trx.updateTable("ai_job").set({ spend_entry: spent.entry }).where("id", "=", id).execute();
      await trx.updateTable("ai_job").set({ state: "done", cost_usd: costUsd, ended_at: at }).where("id", "=", id).execute();
    });
  }
}
const jobCount = async (person: string): Promise<number> => (await db.client.query("select count(*)::int as n from ai_job where asked_by = $1", [person])).rows[0].n;
const pausedRows = async () => (await db.client.query("select reason, paused from ai_price where kind = 'check' order by id")).rows;

describe("an action that loses money", () => {
  test("M4j-8, K-04: 19 losing checks pause nothing; at 20 the check is paused, a start is refused for nothing, its button is left out, a queued check still runs, and resume turns it back on without flapping", async () => {
    const alerts: AlertLine[] = [];
    const log = (line: AlertLine) => alerts.push(line);
    // 19 checks that cost 10¢ each, more than the 9.55¢ a credit brings in: too few to judge.
    await addChecks(19, 0.1);
    api.clock.advance(DAY);
    const few = await reprice(api.db, { now: api.clock.now(), fetch: listFetch, log });
    expect(few.lines.find((line) => line.kind === "check")).toMatchObject({ reason: "hold", jobs: 19, paused: false });
    expect(alerts).toEqual([]);

    // Ben queues a check before the pause, and has 4 credits left of 5.
    const b: CheckBoard = await checkBoard(db.client, api.db, ids, api.clock, ["https://news.example/b"]);
    const before = await api.check(b.board, b.version, 1, b.ben);
    expect(before.status).toBe(200);
    expect(await read.balance(b.ben)).toBe(4);

    // One more losing check makes 20, and a week later the reprice pauses the check.
    await addChecks(1, 0.1);
    api.clock.advance(7 * DAY);
    const paused = await reprice(api.db, { now: api.clock.now(), fetch: listFetch, log });
    expect(paused.lines.find((line) => line.kind === "check")).toMatchObject({ reason: "pause", jobs: 20, paused: true });
    expect(alerts).toEqual([{ event: "ai_kind_paused", kind: "check" }]);
    expect((await pausedRows()).at(-1)).toEqual({ reason: "pause", paused: true });

    // A start is refused with kind_paused, and nothing is spent or queued.
    const other: CheckBoard = await checkBoard(db.client, api.db, ids, api.clock, ["https://news.example/c"]);
    const jobsBefore = await jobCount(other.ben);
    const refused = await api.check(other.board, other.version, 1, other.ben);
    expect(refused).toEqual({ status: 409, body: { status: "refused", reason: "kind_paused" } });
    expect(await read.balance(other.ben)).toBe(5);
    expect(await jobCount(other.ben)).toBe(jobsBefore);
    // The job list names the paused kind, so the board leaves the Check button out.
    const listed = await api.call("GET", "/api/account/jobs", other.ben);
    expect(listed.body.paused).toEqual(["check"]);

    // The check queued before the pause runs as usual, and Ben's credits are as they were.
    const reader = savedPages({ [b.links[0]!]: readPage(b.links[0]!) });
    const ran = await runJob(api.services, fakeGateway({ answers: { check: [said("supports")] }, wait: noSleep }), before.body.job.job, { check: checkRunner({ reader, log: () => {} }) });
    expect(ran).toMatchObject({ status: "done" });
    expect(await read.balance(b.ben)).toBe(4);

    // The email names the paused kind.
    const email = await buildMarginEmail({ db: api.db, now: api.clock.now(), fetch: listFetch, named: ["example/none"], reprice: paused });
    expect(email.decisions).toContainEqual(expect.stringMatching(/^The evidence check's mean loaded cost of 10\.[56]¢ is more than the 9\.55¢ its credit brings in, so Steelman turned the evidence check off\.$/));
    expect(email.decisions.filter((line) => line.includes("evidence check"))).toHaveLength(1);

    // A second reprice while it is paused keeps it paused, and alerts nothing new.
    api.clock.advance(7 * DAY);
    const still = await reprice(api.db, { now: api.clock.now(), fetch: listFetch, log });
    expect(still.lines.find((line) => line.kind === "check")).toMatchObject({ reason: "hold", paused: true });
    expect(alerts).toHaveLength(1);

    // The builder turns it back on, and a start works again.
    expect(parseOperatorArgs(["resume", "check"])).toEqual({ command: "resume", kind: "check" });
    const resumed = await runOperator(api.db, api.clock, { command: "resume", kind: "check" });
    expect(resumed).toEqual({ ok: true, sentence: "Steelman turned the evidence check back on, and the next reprice judges it again." });
    expect((await pausedRows()).at(-1)).toEqual({ reason: "resume", paused: false });
    expect((await api.call("GET", "/api/account/jobs", other.ben)).body).not.toHaveProperty("paused");
    const works = await api.check(other.board, other.version, 1, other.ben);
    expect(works.status).toBe(200);

    // The next week's reprice judges only the jobs started since the resume, which are too few, so it doesn't pause again.
    api.clock.advance(7 * DAY);
    const judged = await reprice(api.db, { now: api.clock.now(), fetch: listFetch, log });
    expect(judged.lines.find((line) => line.kind === "check")).toMatchObject({ reason: "hold", paused: false, multiple: null });
    expect(alerts).toHaveLength(1);
  });

  test("M4j-8, K-04: resume names a kind on the list, and says so when the kind isn't paused", async () => {
    expect(parseOperatorArgs(["resume"])).toHaveProperty("error");
    expect(parseOperatorArgs(["resume", "check", "now"])).toHaveProperty("error");
    expect(await runOperator(api.db, api.clock, { command: "resume", kind: "nothing_like_it" })).toEqual({ ok: false, sentence: "No AI action is called nothing_like_it." });
    expect(await runOperator(api.db, api.clock, { command: "resume", kind: "wording_draft" })).toEqual({ ok: true, sentence: "The wording draft isn’t turned off, so Steelman changed nothing." });
  });
});
