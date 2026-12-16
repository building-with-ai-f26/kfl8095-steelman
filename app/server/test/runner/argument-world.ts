// What the argument draft's tests share (M4g-3, K-03, K-04): a board with AI
// on where Ben, a Contributor, has credits for one argument draft and 5 more,
// its first wording citing the sources a test asks for (check-world.ts's
// checkBoard); a draft of the Yes side queued by Ben; recorded answers for the
// search, the write, and the checks; and readers for what the database holds
// about what it posted. The price is read from the price list, never pinned.
// Nothing here opens a real address or calls a model.

import type pg from "pg";
import type { IdSource } from "@steelman/shared";
import type { FakeClock } from "@steelman/shared/testing";
import { grantCredits } from "../../src/credits.ts";
import type { Db } from "../../src/db/database.ts";
import type { RecordedAnswer } from "../../src/runner/fake-answers.ts";
import { startJob } from "../../src/runner/jobs.ts";
import type { JobServices } from "../../src/runner/jobs.ts";
import { priceOf } from "../../src/runner/prices.ts";
import { QUOTE, checkBoard } from "./check-world.ts";
import type { CheckBoard, Cited } from "./check-world.ts";

/** A page the search finds. */
export const found = (n: number): string => `https://found-${n}.test/page`;

/** What Ben holds before the draft: its price and 5 more. */
export const START_CREDITS = (): number => priceOf("argument_draft").credits + 5;

/** A board whose first wording cites these sources, with AI on and credits for one argument draft and 5 more for Ben. */
export async function argumentBoard(client: pg.Client, appDb: Db, ids: IdSource, clock: FakeClock, cited: Cited[] = ["https://cited.test/one"]): Promise<CheckBoard> {
  const b = await checkBoard(client, appDb, ids, clock, cited);
  // checkBoard gives Ben 5 credits; this gives him the argument draft's price on top, whatever the list says.
  await appDb.transaction().execute((trx) => grantCredits(trx, { account: b.ben, amount: priceOf("argument_draft").credits, causedBy: null, at: clock.now() }));
  return b;
}

/** Ben starts a draft at the bottom of the Yes side, which spends its price and queues the job. */
export async function queuedArgument(services: JobServices, b: CheckBoard, focus = ""): Promise<string> {
  const started = await startJob(services, { kind: "argument_draft", board: b.board, person: b.ben, option: b.yes, focus }, () => {});
  if (started.status !== "started") throw new Error(`The start was refused: ${JSON.stringify(started)}`);
  return started.job.job;
}

/** The search's recorded answer: it found these addresses. */
export function searchFound(citations: string[], costUsd = 0.01): RecordedAnswer {
  return { delayMs: 0, costUsd, outcome: { kind: "answer", output: { reason: "Whether Sunday hours help families.", citations } } };
}

/** The write's recorded answer: this wording and context, citing these pages. */
export function wroteArgument(wording: unknown, pages: number[], { context = "Families can only visit at the weekend.", costUsd = 0.004 } = {}): RecordedAnswer {
  return { delayMs: 0, costUsd, outcome: { kind: "answer", output: { wording, context, citations: pages.map((page) => ({ page, title: `Page ${page} title` })) } } };
}

/** A check's recorded answer for one citation. */
export function judged(verdict: string, { quote = QUOTE, costUsd = 0.001 } = {}): RecordedAnswer {
  return { delayMs: 0, costUsd, outcome: { kind: "answer", output: { verdict, quote, basis: "The page says so.", limits: "", answerCut: false } } };
}

/** What the database holds about the arguments a draft posted, and their sources and check. */
export function argumentReaders(db: { readonly client: pg.Client }) {
  const query = (text: string, values: unknown[]) => db.client.query(text, values);
  return {
    job: async (job: string) =>
      (await query("select state, ended_reason, step, cost_usd, model, focus, version_id, rev, draft_counts from ai_job where id = $1", [job])).rows[0] as {
        state: string;
        ended_reason: string | null;
        version_id: string | null;
        rev: number | null;
        focus: string | null;
        draft_counts: Record<string, number> | null;
        cost_usd: string | null;
      },
    spends: async (job: string): Promise<number> => (await query("select count(*)::int as n from credit_ledger where job_id = $1 and reason = 'spend'", [job])).rows[0].n,
    refunds: async (job: string): Promise<number> => (await query("select count(*)::int as n from credit_ledger where job_id = $1 and reason = 'refund'", [job])).rows[0].n,
    balance: async (person: string): Promise<number> => (await query("select balance from credit_account where account_id = $1", [person])).rows[0]?.balance ?? 0,
    /** The arguments any job posted: their first wording's revision names a job as its origin. */
    posted: async (board: string) =>
      (
        await query(
          `select a.id as argument, a.option_id, a.created_seq as argument_seq, v.id as version, v.author_id, v.changed_seq as version_seq,
                  r.wording, r.context, r.origin_job
             from argument a join version v on v.argument_id = a.id and v.board_id = a.board_id
             join version_revision r on r.version_id = v.id and r.board_id = v.board_id and r.rev = 1
            where a.board_id = $1 and r.origin_job is not null`,
          [board],
        )
      ).rows,
    sourcesOf: async (version: string) =>
      (
        await query(
          `select s.id, s.name, s.locator, s.finding, s.added_by, s.changed_seq from revision_source c join source s on s.id = c.source_id and s.board_id = c.board_id
            where c.version_id = $1 and c.rev = 1 order by s.name`,
          [version],
        )
      ).rows,
    snapshotsOn: async (board: string) => (await query("select source_id, asked_url, final_url, read, text from source_snapshot where board_id = $1", [board])).rows,
    resultOf: async (job: string) => (await query("select verdict, sources_given, sources_unread, changed_seq from ai_result where job_id = $1", [job])).rows[0],
    resultSources: async (job: string) => (await query("select source_id, snapshot_id, outcome, quote from ai_result_source where job_id = $1 order by position", [job])).rows,
  };
}
