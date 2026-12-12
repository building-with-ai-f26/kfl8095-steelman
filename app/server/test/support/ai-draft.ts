// A wording that an AI draft posted, put straight in the database the way the
// runner will leave it (M4f-5, K-01, K-03): a finished `wording_draft` job for
// the argument, with what it read in `draft_counts` and the revision it
// posted, and a wording at the end of the row whose first revision names the
// job as its origin. No runner posts a draft yet (M4f-2), so the API tests and
// the browser tests seed one with this.
//
// `draft_counts` holds three numbers: `wordings`, how many of the row's
// wordings the draft read; `sources`, how many sources the row's top three
// wordings cite; and `sourcesRead`, how many of those it could read, which are
// the ones the draft cites.

import { sql } from "kysely";
import type { Kysely } from "kysely";
import type { IdSource } from "@steelman/shared";
import type { Database } from "../../src/db/database.ts";

export interface AiDraftSeed {
  board: string;
  argument: string;
  /** Who asked for it, and so the wording's author. */
  asker: string;
  wording: string;
  context?: string;
  /** The sources the wording cites, which a draft takes from those it read of the row's top three wordings. */
  sources?: string[];
  counts?: { wordings: number; sources: number; sourcesRead: number };
  /** The model as the job records it, such as "anthropic/claude-haiku-5.5" or "fake". */
  model?: string;
  /** When the job was asked for and when it posted. */
  at: Date;
}

/** Adds the job and its wording in one write, under the board's next change number. Answers both IDs. */
export async function addAiDraft(db: Kysely<Database>, ids: IdSource, seed: AiDraftSeed): Promise<{ job: string; version: string }> {
  const job = ids.itemId();
  const version = ids.itemId();
  const counts = seed.counts ?? { wordings: 2, sources: 1, sourcesRead: 1 };
  await db.transaction().execute(async (trx) => {
    const seq = (await sql<{ seq: string }>`select take_change_number(${seed.board}) as seq`.execute(trx)).rows[0]!.seq;
    await sql`insert into ai_job (id, kind, board_id, argument_id, asked_by, price, price_version, cost_cap_usd, cost_usd, model, state, ended_reason, created_at, claimed_at, ended_at)
              values (${job}, 'wording_draft', ${seed.board}, ${seed.argument}, ${seed.asker}, 3, 'v-seed', 0.25, 0.004, ${seed.model ?? "anthropic/claude-haiku-5.5"}, 'done', null, ${seed.at}, ${seed.at}, ${seed.at})`.execute(trx);
    await sql`insert into version (id, board_id, argument_id, author_id, created_at, created_seq, current_rev, changed_seq)
              values (${version}, ${seed.board}, ${seed.argument}, ${seed.asker}, ${seed.at}, ${seq}, 1, ${seq})`.execute(trx);
    await sql`insert into version_revision (version_id, board_id, rev, wording, context, why, created_by, created_at, origin_job)
              values (${version}, ${seed.board}, 1, ${seed.wording}, ${seed.context ?? ""}, 'created', ${seed.asker}, ${seed.at}, ${job})`.execute(trx);
    for (const source of seed.sources ?? []) {
      await sql`insert into revision_source (version_id, rev, source_id, board_id) values (${version}, 1, ${source}, ${seed.board})`.execute(trx);
    }
    await sql`update ai_job set version_id = ${version}, rev = 1, draft_counts = ${JSON.stringify(counts)}::jsonb where id = ${job}`.execute(trx);
  });
  return { job, version };
}
