// The evidence check's results (K-02, M-07, M4e-7; plans/ai-buildout.md §4,
// "How AI output joins the board", and §8; migration 0029).
//
//   saveSnapshot      saves what the fetcher saw of one source. A snapshot
//                     belongs to its source, takes no change number, and is
//                     read only by checks and by the report.
//   saveCheckResult   saves one finished check and its sources under the
//                     board's next change number, and stamps the wording's row
//                     with it, so every reader's next poll carries the check.
//                     A check whose wording or steelman was deleted meanwhile
//                     isn't saved, and uses up no change number.
//   readCheckDetails  the newest check of a wording, in full, for its panel.
//   newestCheckOf     the newest check of a wording, in brief, for the start
//                     of the next one (M4e-6).
//   sharedEndingsOf   why each of these checks gave no verdict, for the
//                     asker's job list.
//
// The board's answers carry each wording's newest check in brief (read.ts).
// Both ask checkOutOfDate (shared/src/check.ts), the one rule for "out of
// date", and the board's answers and newestCheckOf ask it through
// checkStanding, which also says whether asking again can help.

import { sql } from "kysely";
import type { Kysely } from "kysely";
import { checkOutOfDate, checkRead, checkStanding, sharedEnding } from "@steelman/shared";
import type { CheckDetails, CheckOutcome, CheckVerdict, NewestCheck, SharedEnding } from "@steelman/shared";
import { DELETED_ACCOUNT } from "./account.ts";
import type { Database } from "./db/database.ts";
import type { Trx } from "./write-path.ts";

/** What the fetcher saw of one source. `text` is the text read, kept for 30 days; `textHash` is kept for good. */
export interface NewSnapshot {
  board: string;
  source: string;
  askedUrl: string;
  finalUrl: string | null;
  fetchedAt: Date;
  status: number | null;
  contentType: string | null;
  sizeBytes: number | null;
  read: boolean;
  notReadReason: string | null;
  textHash: string | null;
  text: string | null;
}

/**
 * Saves a page a job has just read, unless the steelman was deleted while it was being read, and answers its ID or null
 * (I-08). Reading a page takes up to two minutes and holds nothing, so the steelman is looked at again here. It's held
 * FOR KEY SHARE, as the row's own foreign key holds it, which waits for an erasure under way and which an erasure waits
 * for (eraseBoard), and for no other write. One that can still be restored keeps nothing either, since its deletion has
 * ended the job.
 */
export async function saveSnapshotIfStanding(db: Kysely<Database>, snapshot: NewSnapshot): Promise<string | null> {
  return db.transaction().execute(async (trx) => {
    const standing = await trx.selectFrom("board").select("id").where("id", "=", snapshot.board).where("deleted_at", "is", null).forKeyShare().executeTakeFirst();
    return standing ? saveSnapshot(trx, snapshot) : null;
  });
}

/** Saves a snapshot and answers its ID. The caller holds the steelman. */
export async function saveSnapshot(db: Kysely<Database>, snapshot: NewSnapshot): Promise<string> {
  const row = await db
    .insertInto("source_snapshot")
    .values({
      board_id: snapshot.board,
      source_id: snapshot.source,
      asked_url: snapshot.askedUrl,
      final_url: snapshot.finalUrl,
      fetched_at: snapshot.fetchedAt,
      status: snapshot.status,
      content_type: snapshot.contentType,
      size_bytes: snapshot.sizeBytes,
      read: snapshot.read,
      not_read_reason: snapshot.notReadReason,
      text_hash: snapshot.textHash,
      text: snapshot.text,
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  return String(row.id);
}

/** One source a check was given, in the order it was given. `snapshot` is null when the source wasn't fetched. */
export interface NewCheckSource {
  source: string;
  snapshot: string | null;
  outcome: CheckOutcome;
  /** The reason word for a source that wasn't read. */
  notReadReason?: string | null;
  quote?: string | null;
  basis?: string | null;
  limits?: string | null;
}

/** One finished check: its job, the wording's revision it read, its verdict, the model, and its sources. */
export interface NewCheckResult {
  job: string;
  board: string;
  version: string;
  rev: number;
  verdict: CheckVerdict;
  model: string;
  promptFingerprint: string;
  at: Date;
  sources: readonly NewCheckSource[];
}

/**
 * Saves a check inside the caller's transaction, under the board's next change number, and stamps the wording's row
 * with that number. Answers `saved: false`, having written nothing and taken no number, when the wording or its
 * steelman was deleted meanwhile (§4, rule 1). How many sources it couldn't read is counted here, by checkRead.
 */
export async function saveCheckResult(trx: Trx, result: NewCheckResult): Promise<{ saved: true; seq: number } | { saved: false }> {
  // Taking the number locks the board, so a deletion of the wording or the steelman waits for this, or ran first. A
  // savepoint lets a check that finds them gone give the number back without ending the caller's transaction.
  await sql`savepoint save_check_result`.execute(trx);
  const taken = await sql<{ seq: string }>`select take_change_number(${result.board}) as seq`.execute(trx);
  const seq = Number(taken.rows[0]!.seq);
  const standing = await trx
    .selectFrom("version as v")
    .innerJoin("board as b", "b.id", "v.board_id")
    .select("v.id")
    .where("v.id", "=", result.version)
    .where("v.board_id", "=", result.board)
    .where("v.deleted_at", "is", null)
    .where("b.deleted_at", "is", null)
    .executeTakeFirst();
  if (!standing) {
    await sql`rollback to savepoint save_check_result`.execute(trx);
    return { saved: false };
  }

  await trx
    .insertInto("ai_result")
    .values({
      job_id: result.job,
      board_id: result.board,
      version_id: result.version,
      rev: result.rev,
      verdict: result.verdict,
      sources_given: result.sources.length,
      sources_unread: result.sources.filter((source) => !checkRead(source.outcome)).length,
      model: result.model,
      prompt_fingerprint: result.promptFingerprint,
      created_at: result.at,
      changed_seq: seq,
    })
    .execute();
  if (result.sources.length > 0) {
    await trx
      .insertInto("ai_result_source")
      .values(
        result.sources.map((source, index) => ({
          job_id: result.job,
          board_id: result.board,
          position: index + 1,
          source_id: source.source,
          snapshot_id: source.snapshot,
          outcome: source.outcome,
          not_read_reason: source.notReadReason ?? null,
          quote: source.quote ?? null,
          basis: source.basis ?? null,
          limits: source.limits ?? null,
        })),
      )
      .execute();
  }
  // Stamped again, so polling browsers get the wording with its check.
  await trx.updateTable("version").set({ changed_seq: String(seq) }).where("id", "=", result.version).execute();
  await sql`release savepoint save_check_result`.execute(trx);
  return { saved: true, seq };
}

/**
 * A wording's newest check in brief, its verdict and how it stands, or undefined when it has none, whatever the reader
 * may see. The start of a check (runner/jobs.ts) asks checkMayBeAsked of it.
 */
export async function newestCheckOf(db: Kysely<Database>, boardId: string, versionId: string): Promise<NewestCheck | undefined> {
  const found = await db
    .selectFrom("ai_result as r")
    .innerJoin("version as v", (join) => join.onRef("v.id", "=", "r.version_id").onRef("v.board_id", "=", "r.board_id"))
    .select(["r.job_id", "r.rev", "r.verdict", "r.created_at", "v.current_rev"])
    .where("r.board_id", "=", boardId)
    .where("r.version_id", "=", versionId)
    .orderBy("r.changed_seq", "desc")
    .limit(1)
    .executeTakeFirst();
  if (!found) return undefined;
  const sources = await db
    .selectFrom("ai_result_source as rs")
    .innerJoin("source as s", (join) => join.onRef("s.id", "=", "rs.source_id").onRef("s.board_id", "=", "rs.board_id"))
    .select(["rs.outcome", "rs.not_read_reason", "s.unavailable_at", "s.locator"])
    .where("rs.job_id", "=", found.job_id)
    .execute();
  const verdict = found.verdict as CheckVerdict;
  return {
    verdict,
    ...checkStanding({
      verdict,
      checkedRev: found.rev,
      currentRev: found.current_rev,
      at: found.created_at,
      sources: sources.map((source) => ({ outcome: source.outcome, reason: source.not_read_reason, unavailable: source.unavailable_at !== null, locator: source.locator })),
    }),
  };
}

/** For each of these checks whose every source ended for one cause, that cause. A check whose result was erased with its wording has none. */
export async function sharedEndingsOf(db: Kysely<Database>, jobs: readonly string[]): Promise<Map<string, SharedEnding>> {
  const found = new Map<string, SharedEnding>();
  if (jobs.length === 0) return found;
  const sources = await db.selectFrom("ai_result_source").select(["job_id", "outcome", "not_read_reason as reason"]).where("job_id", "in", jobs).execute();
  for (const job of jobs) {
    const why = sharedEnding(sources.filter((source) => source.job_id === job));
    if (why) found.set(job, why);
  }
  return found;
}

/**
 * The newest check of a wording in full, or null when the wording isn't on the board, is deleted, has no check, or is
 * hidden from this reader. Whether AI is on for the reader is the caller's to ask (app.ts).
 * @param moderator Whether the reader is an Editor or the Owner, who read a hidden wording's text (M2-4).
 */
export async function readCheckDetails(db: Kysely<Database>, boardId: string, versionId: string, moderator: boolean): Promise<CheckDetails | null> {
  const found = await db
    .selectFrom("ai_result as r")
    .innerJoin("version as v", (join) => join.onRef("v.id", "=", "r.version_id").onRef("v.board_id", "=", "r.board_id"))
    .innerJoin("ai_job as j", "j.id", "r.job_id")
    .innerJoin("account as asker", "asker.id", "j.asked_by")
    .select(["r.job_id", "r.rev", "r.verdict", "r.sources_given", "r.sources_unread", "r.model", "r.created_at", "v.current_rev", "v.hidden_at", "asker.username", "asker.deleted_at as asker_deleted"])
    .where("r.board_id", "=", boardId)
    .where("r.version_id", "=", versionId)
    .where("v.deleted_at", "is", null)
    .orderBy("r.changed_seq", "desc")
    .limit(1)
    .executeTakeFirst();
  if (!found || (found.hidden_at !== null && !moderator)) return null;

  const sources = await db
    .selectFrom("ai_result_source as rs")
    .innerJoin("source as s", (join) => join.onRef("s.id", "=", "rs.source_id").onRef("s.board_id", "=", "rs.board_id"))
    .select(["rs.source_id", "s.name", "rs.outcome", "rs.not_read_reason", "rs.quote", "rs.basis", "rs.limits", "s.unavailable_at"])
    .where("rs.job_id", "=", found.job_id)
    .orderBy("rs.position")
    .execute();
  return {
    version: versionId,
    rev: found.rev,
    verdict: found.verdict as CheckVerdict,
    at: found.created_at.toISOString(),
    sourcesGiven: found.sources_given,
    sourcesUnread: found.sources_unread,
    outOfDate: checkOutOfDate({
      checkedRev: found.rev,
      currentRev: found.current_rev,
      sources: sources.map((source) => ({ outcome: source.outcome, unavailable: source.unavailable_at !== null })),
    }),
    // A deleted account keeps its username for 30 days so no one takes it; the check names deleted_account at once.
    askedByName: found.asker_deleted !== null ? DELETED_ACCOUNT : (found.username ?? DELETED_ACCOUNT),
    model: found.model,
    sources: sources.map((source) => ({
      source: source.source_id,
      name: source.name,
      outcome: source.outcome as CheckOutcome,
      reason: source.not_read_reason,
      quote: source.quote,
      basis: source.basis,
      limits: source.limits,
    })),
  };
}
