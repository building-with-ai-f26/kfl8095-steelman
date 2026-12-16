// What the wording draft's tests share (M4f-2, K-03, K-04): a board with AI on
// where Ben, a Contributor, has 12 credits, its first wording citing the
// sources a test asks for (check-world.ts's checkBoard); a draft of that row
// queued by Ben; recorded answers for the fake gateway; and readers for what
// the database holds about the job and the wording it posted. Nothing here
// opens a real address or calls a model.

import type pg from "pg";
import type { IdSource } from "@steelman/shared";
import type { FakeClock } from "@steelman/shared/testing";
import { grantCredits } from "../../src/credits.ts";
import type { Db } from "../../src/db/database.ts";
import type { RecordedAnswer } from "../../src/runner/fake-answers.ts";
import { startJob } from "../../src/runner/jobs.ts";
import type { JobServices } from "../../src/runner/jobs.ts";
import { checkBoard } from "./check-world.ts";
import type { CheckBoard, Cited } from "./check-world.ts";

export const link = (n: number): string => `https://news.example/story-${n}`;

/** A board whose first wording, in the row `argument`, cites these sources, with AI on and 12 credits for Ben: the check's 5 and 7 more, so a draft of 10 credits leaves him 2 (M4f-6). */
export async function draftBoard(client: pg.Client, appDb: Db, ids: IdSource, clock: FakeClock, cited: Cited[] = [link(1)]): Promise<CheckBoard> {
  const b = await checkBoard(client, appDb, ids, clock, cited);
  await appDb.transaction().execute((trx) => grantCredits(trx, { account: b.ben, amount: 7, causedBy: null, at: clock.now() }));
  return b;
}

/** Ben starts a draft of the row, which spends 10 credits and queues the job. */
export async function queuedDraft(services: JobServices, b: CheckBoard, focus = ""): Promise<string> {
  const started = await startJob(services, { kind: "wording_draft", board: b.board, person: b.ben, argument: b.argument, focus }, () => {});
  if (started.status !== "started") throw new Error(`The start was refused: ${JSON.stringify(started)}`);
  return started.job.job;
}

/** The model's answer for a draft: this wording, at this cost. */
export function wrote(wording: unknown, costUsd = 0.002): RecordedAnswer {
  return { delayMs: 0, costUsd, outcome: { kind: "answer", output: { wording } } };
}

/** What the database holds about a draft job and what it posted. The connection is read at each call, once the file's database exists. */
export function draftReaders(db: { readonly client: pg.Client }) {
  const query = (text: string, values: unknown[]) => db.client.query(text, values);
  return {
    job: async (job: string) =>
      (await query("select state, ended_reason, step, cost_usd, model, focus, version_id, rev, draft_counts from ai_job where id = $1", [job])).rows[0] as {
        state: string;
        ended_reason: string | null;
        step: string | null;
        cost_usd: string | null;
        model: string | null;
        focus: string | null;
        version_id: string | null;
        rev: number | null;
        draft_counts: Record<string, number> | null;
      },
    spends: async (job: string): Promise<number> => (await query("select count(*)::int as n from credit_ledger where job_id = $1 and reason = 'spend'", [job])).rows[0].n,
    refunds: async (job: string): Promise<number> => (await query("select count(*)::int as n from credit_ledger where job_id = $1 and reason = 'refund'", [job])).rows[0].n,
    balance: async (person: string): Promise<number> => (await query("select balance from credit_account where account_id = $1", [person])).rows[0]?.balance ?? 0,
    /** The wordings any job posted on the board: their first revision's origin is a job. */
    posted: async (board: string) =>
      (
        await query(
          `select v.id, v.argument_id, v.author_id, v.current_rev, v.created_seq, v.changed_seq, v.articulation_voters, r.wording, r.context, r.origin_job, r.created_by,
                  coalesce((select array_agg(c.source_id order by c.source_id) from revision_source c where c.version_id = v.id and c.rev = 1), '{}') as sources
           from version v join version_revision r on r.version_id = v.id and r.rev = 1
           where v.board_id = $1 and r.origin_job is not null order by v.created_seq`,
          [board],
        )
      ).rows as {
        id: string;
        argument_id: string;
        author_id: string;
        current_rev: number;
        created_seq: string;
        changed_seq: string;
        articulation_voters: number;
        wording: string;
        context: string;
        origin_job: string;
        created_by: string;
        sources: string[];
      }[],
  };
}
