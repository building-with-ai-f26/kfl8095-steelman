import { afterAll, beforeAll, describe, expect, test } from "vitest";
import type { CheckOutcome, CheckVerdict } from "@steelman/shared";
import { createSeededIds } from "@steelman/shared/testing";
import { checkReport, checkReportText } from "../../src/check-report.ts";
import type { CheckReport } from "../../src/check-report.ts";
import { saveCheckResult, saveSnapshot } from "../../src/check-results.ts";
import { createDatabase } from "../../src/db/database.ts";
import type { Db } from "../../src/db/database.ts";
import { seedBoard } from "../support/board.ts";
import type { SeededBoard } from "../support/board.ts";
import { useTestDatabase } from "../support/database.ts";

// The evidence check's report for the builder (K-02, K-04, M4e-7; the M4e
// backlog's choice, "A report for the builder"; plans/ai-buildout.md §6,
// finding 1). The operator's `check-report` command prints it: the last 7
// days' checks by state, the verdicts, the share of sources read by kind of
// page and the reasons the rest weren't, and the mean and 95th-percentile
// cost. It names no person, wording, or address, and changes nothing. The
// numbers here are worked out from results built in the test and compared
// with a count made by hand.

const db = useTestDatabase({ migrated: true });
const ids = createSeededIds(2581);
const NOW = new Date("2026-12-11T12:00:00Z");
const DAY = 86_400_000;
const daysAgo = (days: number) => new Date(NOW.getTime() - days * DAY);
let appDb: Db;

beforeAll(() => {
  const url = new URL(db.url);
  url.searchParams.set("options", "-c role=steelman_app");
  appDb = createDatabase(url.href);
});
afterAll(async () => {
  await appDb.destroy();
});

/** A job of this kind on the board's wording, started at `at`, in `state`, with a cost when it has one. */
async function job(b: SeededBoard, { at, state = "done", cost = null, kind = "check" }: { at: Date; state?: string; cost?: number | null; kind?: string }): Promise<string> {
  const id = ids.itemId();
  const claimed = state === "queued" ? null : at;
  await db.client.query(
    `insert into ai_job (id, kind, board_id, version_id, rev, asked_by, price, price_version, cost_cap_usd, cost_usd, state, created_at, claimed_at)
     values ($1, $2, $3, $4, 1, $5, 1, 'v1', 0.05, $6, $7, $8, $9)`,
    [id, kind, b.board, b.version, b.ben, cost, state, at, claimed],
  );
  return id;
}

/** A snapshot of the board's source, of this content type, read or not. */
const snapshot = (b: SeededBoard, contentType: string | null, read: boolean, reason: string | null = null) =>
  saveSnapshot(appDb, {
    board: b.board,
    source: b.source,
    askedUrl: "https://example.test/private-page",
    finalUrl: contentType === null ? null : "https://example.test/private-page",
    fetchedAt: NOW,
    status: contentType === null ? null : read ? 200 : 404,
    contentType,
    sizeBytes: contentType === null ? null : 1000,
    read,
    notReadReason: reason,
    textHash: read ? "d".repeat(64) : null,
    text: read ? "A survey of weekday visitors." : null,
  });

/** A result for the job: the verdict, and each source as [outcome, snapshot, reason]. */
async function result(b: SeededBoard, jobId: string, verdict: CheckVerdict, sources: [CheckOutcome, string | null, string | null][], at: Date) {
  const saved = await appDb.transaction().execute((trx) =>
    saveCheckResult(trx, {
      job: jobId,
      board: b.board,
      version: b.version,
      rev: 1,
      verdict,
      model: "fake",
      promptFingerprint: "f1",
      at,
      sources: sources.map(([outcome, snap, reason]) => ({ source: b.source, snapshot: snap, outcome, notReadReason: reason, quote: null, basis: null, limits: null })),
    }),
  );
  expect(saved.saved).toBe(true);
}

describe("the check report's numbers", () => {
  test("M4e-7, K-02, K-04: the report's numbers equal a count by hand over the results built here", async () => {
    const b = await seedBoard(db.client, ids);
    const html = await snapshot(b, "text/html; charset=utf-8", true);
    const pdf = await snapshot(b, "application/pdf", true);
    const scan = await snapshot(b, "application/pdf", false, "no_text_layer");
    const gone = await snapshot(b, "text/html", false, "dead_link");
    const blocked = await snapshot(b, null, false, "blocked_address");

    // Three finished checks in the week, with costs of 1, 2, and 4 tenths of a cent.
    const first = await job(b, { at: daysAgo(1), cost: 0.001 });
    await result(b, first, "supports", [["supports", html, null], ["supports", pdf, null]], daysAgo(1));
    const second = await job(b, { at: daysAgo(2), cost: 0.002 });
    await result(b, second, "partly", [["partly", html, null], ["not_read", scan, "no_text_layer"], ["dead_link", gone, "dead_link"]], daysAgo(2));
    const third = await job(b, { at: daysAgo(6), cost: 0.004 });
    await result(b, third, "unread", [["not_read", blocked, "blocked_address"], ["unavailable", null, null], ["quote_dropped", html, null]], daysAgo(6));
    // A failed check with no result or cost, and a queued one.
    await job(b, { at: daysAgo(3), state: "failed" });
    await job(b, { at: daysAgo(0.5), state: "queued" });
    // Outside the week, and another kind of job: neither counts.
    const old = await job(b, { at: daysAgo(8), cost: 0.03 });
    await result(b, old, "doesnt", [["doesnt", html, null]], daysAgo(8));
    await job(b, { at: daysAgo(1), kind: "draft", cost: 0.02 });

    const report = await checkReport(appDb, { now: NOW });

    expect(report).toEqual<CheckReport>({
      now: NOW,
      days: 7,
      checks: 5,
      byState: [
        { state: "done", count: 3 },
        { state: "failed", count: 1 },
        { state: "queued", count: 1 },
      ],
      results: 3,
      verdicts: [
        { verdict: "partly", count: 1 },
        { verdict: "supports", count: 1 },
        { verdict: "unread", count: 1 },
      ],
      sources: 8,
      read: 4,
      byKind: [
        { kind: "html", given: 4, read: 3 },
        { kind: "pdf", given: 2, read: 1 },
        { kind: "none", given: 2, read: 0 },
      ],
      notRead: [
        { reason: "blocked_address", count: 1 },
        { reason: "dead_link", count: 1 },
        { reason: "no_text_layer", count: 1 },
        { reason: "unavailable", count: 1 },
      ],
      cost: { jobs: 3, meanUsd: expect.closeTo(0.007 / 3, 10), p95Usd: 0.004 },
    });
  });

  test("M4e-7, K-02: a quiet week has no checks and no cost, and the report changes nothing", async () => {
    const before = (await db.client.query("select count(*)::int as n from ai_result")).rows[0].n;
    const report = await checkReport(appDb, { now: new Date("2027-03-01T12:00:00Z") });

    expect(report).toMatchObject({ checks: 0, byState: [], results: 0, verdicts: [], sources: 0, read: 0, byKind: [], notRead: [], cost: null });
    expect((await db.client.query("select count(*)::int as n from ai_result")).rows[0].n).toBe(before);
  });
});

describe("the check report's words", () => {
  const busy: CheckReport = {
    now: NOW,
    days: 7,
    checks: 5,
    byState: [
      { state: "done", count: 3 },
      { state: "failed", count: 1 },
      { state: "queued", count: 1 },
    ],
    results: 3,
    verdicts: [
      { verdict: "partly", count: 1 },
      { verdict: "supports", count: 2 },
    ],
    sources: 8,
    read: 4,
    byKind: [
      { kind: "html", given: 4, read: 3 },
      { kind: "pdf", given: 2, read: 1 },
      { kind: "none", given: 2, read: 0 },
    ],
    notRead: [
      { reason: "dead_link", count: 3 },
      { reason: "unavailable", count: 1 },
    ],
    cost: { jobs: 3, meanUsd: 0.0023333, p95Usd: 0.004 },
  };

  test("M4e-7, K-02: the report is plain sentences with the counts, the shares, and the costs", () => {
    expect(checkReportText(busy)).toEqual([
      "This is Steelman's evidence check report for the 7 days to December 11, 2026.",
      "In those 7 days, people asked for 5 evidence checks: 3 are done, 1 failed, and 1 is queued.",
      "3 checks saved a result: 1 found the wording partly supported, and 2 found it supported.",
      "The checks were given 8 sources and read 4 of them, which is 50%.",
      "AI read 3 of 4 web pages (75%), 1 of 2 PDFs (50%), and 0 of 2 sources that weren't fetched (0%).",
      "The sources that weren't read were 3 with the reason dead_link, and 1 with the reason unavailable.",
      "The 3 checks with a recorded cost cost $0.0023 on average, and the 95th-percentile cost is $0.0040.",
    ]);
  });

  test("M4e-7, K-02: a quiet week says nobody asked for a check", () => {
    const quiet: CheckReport = { ...busy, checks: 0, byState: [], results: 0, verdicts: [], sources: 0, read: 0, byKind: [], notRead: [], cost: null };
    expect(checkReportText(quiet)).toEqual([
      "This is Steelman's evidence check report for the 7 days to December 11, 2026.",
      "Nobody asked for an evidence check in those 7 days.",
    ]);
  });

  test("M4e-7, K-02, M-07: the printed report names no person, wording, steelman, or address", async () => {
    const b = await seedBoard(db.client, ids);
    const read = await snapshot(b, "text/html", true);
    const done = await job(b, { at: daysAgo(1), cost: 0.001 });
    await result(b, done, "supports", [["supports", read, null]], daysAgo(1));
    const text = checkReportText(await checkReport(appDb, { now: NOW })).join("\n");

    const names = (await db.client.query("select username from account where id = any($1)", [[b.ana, b.ben]])).rows.map((row) => row.username as string);
    for (const secret of [...names, b.ana, b.ben, b.board, b.version, b.source, done, "Sunday is the only free day", "City library survey", "example.test", "https://"]) {
      expect(text, secret).not.toContain(secret);
    }
  });
});
