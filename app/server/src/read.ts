// Reading a board (plans/architecture.md §3): the snapshot a browser gets
// when it opens a board, and the answer to "what has changed since change
// S?", which is the current state of every row stamped after S.
//
// Both read inside one "repeatable read" transaction, so the change number
// and the rows come from the same moment.
//
// Comments (M3b-10) ride on both only when there are some, so an answer on a
// board without them keeps its shape. They're sent only while their subject
// stands: none on a deleted or hidden wording or a deleted option. When
// History's Restore brings a wording or an option back after S, the answer
// sends its comments again, however old, since a reader who arrived while it
// was gone never had them.
//
// A wording's newest AI evidence check (K-02, M4e-7) rides on its row as
// `check`, only when the caller says checks are on for the reader (AI and the
// space's checks, app.ts), and never on a wording whose text is hidden from
// them. A change to a source the check was given stamps the source, not the
// wording, so the changes answer also sends each wording whose check names a
// source changed after S, because marking it unavailable can make the check
// out of date.
//
// A wording whose first revision an AI job wrote carries the AI mark (K-01,
// M4f-5) as `ai`, for every reader whatever their AI switch, until its author
// edits it (ai-mark.ts). Like `check`, it is left out with the text when the
// wording is hidden from the reader, and once the wording is deleted.
//
// Each side carries the two votes on its whole case (B-10, M5-2) as
// `caseVotes`: its three totals, for everyone who can open the board, and the
// reader's own row. A vote stamps the side (both sides when the thumbs-up
// moves), so the changes answer sends them.

import { sql } from "kysely";
import type { Kysely } from "kysely";
import { HIDE_REASONS, REPORT_REASONS, checkStanding, closedSince, webLink } from "@steelman/shared";
import type { CheckVerdict, CheckedSource, HideReason, ReportReason, ArgumentRow, BoardChanges, BoardOrder, BoardSnapshot, CommentRow, LogRow, OptionRow, SourceRow, VersionRow } from "@steelman/shared";
import type { Database, Db } from "./db/database.ts";
import { aiMarkOf } from "./ai-mark.ts";

type Reader = Kysely<Database>;

const vote = (value: number | null): 1 | -1 | null => (value === 1 ? 1 : value === -1 ? -1 : null);

/**
 * @param moderator Whether the reader is an Editor or the Owner, who see a wording's open reports (M2-3).
 * @param now The service's time, which says whether a closing time has passed (M3b-3). Without it, as in the older
 *   callers, only a board closed by hand reads as closed.
 * @param checks Whether AI evidence checks are on for this reader (K-02, M4e-7), so each wording carries its newest check.
 */
export async function readSnapshot(db: Db, boardId: string, person: string | null, moderator = false, now?: Date, checks = false): Promise<BoardSnapshot | null> {
  return db
    .transaction()
    .setIsolationLevel("repeatable read")
    .execute(async (trx) => {
      const board = await trx.selectFrom("board").select(["id", "question", "question_context", "closed_at", "closes_at", "last_seq"]).where("id", "=", boardId).executeTakeFirst();
      if (!board) return null;
      const order = await trx.selectFrom("published_order").select(["arguments", "versions"]).where("board_id", "=", boardId).executeTakeFirst();
      const comments = await commentRows(trx, boardId, 0, [], moderator, person);
      return {
        board: { id: board.id, question: board.question, closed: now ? closedSince({ closedAt: board.closed_at, closesAt: board.closes_at }, now) !== null : board.closed_at !== null, seq: Number(board.last_seq), ...(board.question_context !== null ? { context: board.question_context } : {}) },
        options: await optionRows(trx, boardId, person, 0),
        arguments: await argumentRows(trx, boardId, person, 0),
        versions: await versionRows(trx, boardId, person, { after: 0 }, moderator, checks),
        sources: await sourceRows(trx, boardId, 0),
        order: order ? { arguments: order.arguments, versions: order.versions } as BoardOrder : { arguments: {}, versions: {} },
        ...(comments.length > 0 ? { comments } : {}),
      };
    });
}

/** @param checks Whether AI evidence checks are on for this reader (K-02, M4e-7), as readSnapshot takes it. */
export async function readChanges(db: Db, boardId: string, person: string | null, after: number, moderator = false, checks = false): Promise<BoardChanges | null> {
  return db
    .transaction()
    .setIsolationLevel("repeatable read")
    .execute(async (trx) => {
      const board = await trx.selectFrom("board").select(["last_seq", "question", "question_context"]).where("id", "=", boardId).executeTakeFirst();
      if (!board) return null;
      const seq = Number(board.last_seq);
      if (seq <= after) return { seq, options: [], arguments: [], versions: [], sources: [], order: null, log: [] };

      const order = await trx
        .selectFrom("published_order")
        .select(["arguments", "versions"])
        .where("board_id", "=", boardId)
        .where("changed_seq", ">", String(after))
        .executeTakeFirst();
      const log = await logRows(trx, boardId, after);
      // Brought back by History's Restore after S, so their comments go again (M3b-10). Deleting a wording is final.
      const restored = log.filter((row) => row.kind === "version_restored" || row.kind === "option_restored").map((row) => row.subjectId);
      const comments = await commentRows(trx, boardId, after, restored, moderator, person);
      return {
        seq,
        options: await optionRows(trx, boardId, person, after),
        arguments: await argumentRows(trx, boardId, person, after),
        versions: await versionRows(trx, boardId, person, { after }, moderator, checks),
        sources: await sourceRows(trx, boardId, after),
        order: order ? ({ arguments: order.arguments, versions: order.versions } as BoardOrder) : null,
        log,
        // The question rides along only when it was renamed after S (M3b-2), so an ordinary answer keeps its shape.
        ...(log.some((row) => row.kind === "question_renamed") ? { question: board.question } : {}),
        // The context likewise (I-09), as an empty string once it was removed.
        ...(log.some((row) => row.kind === "context_changed") ? { context: board.question_context ?? "" } : {}),
        ...(comments.length > 0 ? { comments } : {}),
      };
    });
}

/** Each side, with its case-vote totals and the reader's own row (B-10, M5-2): `myAgree` is true on the side they agree with. */
async function optionRows(db: Reader, boardId: string, person: string | null, after: number): Promise<OptionRow[]> {
  const rows = await db
    .selectFrom("option as o")
    .leftJoin("case_vote as mine", (join) => join.onRef("mine.board_id", "=", "o.board_id").onRef("mine.option_id", "=", "o.id").on("mine.account_id", "=", person ?? ""))
    .select(["o.id", "o.name", "o.position", "o.deleted_at", "o.changed_seq", "o.agree_voters", "o.strongest_yes", "o.strongest_no", "mine.account_id as my_row", "mine.strongest as my_strongest"])
    .where("o.board_id", "=", boardId)
    .where("o.changed_seq", ">", String(after))
    .orderBy("o.position")
    .execute();
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    position: row.position,
    deleted: row.deleted_at !== null,
    changedSeq: Number(row.changed_seq),
    caseVotes: { agree: row.agree_voters, yes: row.strongest_yes, no: row.strongest_no, myAgree: row.my_row !== null, myStrongest: row.my_strongest ?? null },
  }));
}

async function argumentRows(db: Reader, boardId: string, person: string | null, after: number): Promise<ArgumentRow[]> {
  const rows = await db
    .selectFrom("argument as a")
    .leftJoin("importance_vote as mine", (join) => join.onRef("mine.argument_id", "=", "a.id").on("mine.account_id", "=", person ?? ""))
    .select(["a.id", "a.option_id", "a.created_seq", "a.importance", "a.importance_voters", "a.deleted_at", "a.merged_into", "a.changed_seq", "mine.value as my_vote"])
    // Asked to vote again: their two votes disagreed when this argument was combined (M3a-6, PRD §5).
    .select((eb) =>
      eb
        .exists(eb.selectFrom("combine_vote as cv").select("cv.seq").whereRef("cv.into_id", "=", "a.id").where("cv.account_id", "=", person ?? "").where("cv.asked_again", "=", true))
        .as("asked_again"),
    )
    .where("a.board_id", "=", boardId)
    .where("a.changed_seq", ">", String(after))
    .orderBy("a.created_seq")
    .orderBy("a.id")
    .execute();
  return rows.map((row) => ({
    id: row.id,
    optionId: row.option_id,
    createdSeq: Number(row.created_seq),
    importance: row.importance,
    importanceVoters: row.importance_voters,
    deleted: row.deleted_at !== null,
    mergedInto: row.merged_into,
    changedSeq: Number(row.changed_seq),
    myVote: vote(row.my_vote),
    ...(row.asked_again && row.my_vote === null ? { askedAgain: true as const } : {}),
  }));
}

/**
 * Wordings as the reader sees them: rows stamped after `after`, or just the ones named in `ids`.
 * @param checks Whether AI evidence checks are on for this reader, so each wording carries its newest check (M4e-7).
 */
export async function versionRows(db: Reader, boardId: string, person: string | null, which: { after: number } | { ids: string[] }, moderator = false, checks = false): Promise<VersionRow[]> {
  const me = person ?? "";
  // Reports stamp themselves, not the wording (reports.ts): a moderator also gets each wording whose reports changed,
  // and anyone else each wording their own report on changed, so their menu offers Withdraw.
  const reported = moderator ? sql`true` : sql`r.reporter_id = ${me}`;
  const filter =
    "ids" in which
      ? sql`v.id = any(${which.ids})`
      : sql`(v.changed_seq > ${which.after} or exists (select 1 from report r where r.board_id = v.board_id and r.version_id = v.id and r.changed_seq > ${which.after} and ${reported})
             or (${checks} and exists (select 1 from ai_result r join ai_result_source rs on rs.job_id = r.job_id
                                       join source s on s.board_id = rs.board_id and s.id = rs.source_id
                                       where r.board_id = v.board_id and r.version_id = v.id and s.changed_seq > ${which.after})))`;
  const result = await sql<{
    id: string;
    argument_id: string;
    author_id: string;
    author_name: string;
    created_seq: string;
    rev: number;
    wording: string | null;
    context: string | null;
    previous_wording: string | null;
    importance_before: number | null;
    articulation_before: number | null;
    source_ids: string[];
    articulation: number;
    articulation_voters: number;
    yes: number;
    no: number;
    deleted: boolean;
    hidden: boolean;
    hidden_reason: string | null;
    changed_seq: string;
    my_vote: number | null;
    my_assessment: boolean | null;
    my_report: string | null;
    report_reasons: Record<string, number> | null;
    report_notes: string[] | null;
    check_rev: number | null;
    check_verdict: string | null;
    check_at: Date | null;
    check_given: number | null;
    check_unread: number | null;
    check_sources: CheckedSource[] | null;
    ai_kind: string | null;
    ai_model: string | null;
    ai_at: Date | null;
    ai_counts: Record<string, unknown> | null;
  }>`
    select v.id, v.argument_id, v.author_id, author.username as author_name, v.created_seq,
           v.current_rev as rev, now_rev.wording, now_rev.context, before_rev.wording as previous_wording,
           before_rev.importance_votes_before as importance_before, before_rev.articulation_votes_before as articulation_before,
           coalesce((select array_agg(c.source_id order by c.source_id) from revision_source c
                     where c.version_id = v.id and c.rev = v.current_rev), '{}') as source_ids,
           v.articulation, v.articulation_voters, v.yes, v.no,
           v.deleted_at is not null as deleted, v.hidden_at is not null as hidden, v.hidden_reason, v.changed_seq,
           my_vote.value as my_vote, my_assessment.supported as my_assessment, my_report.reason as my_report,
           -- Open reports by reason, for an Editor or the Owner only, and never who made them (M2-3).
           case when ${moderator} then (select jsonb_object_agg(reason, n) from (
             select r.reason, count(*)::int as n from report r
             where r.version_id = v.id and r.withdrawn_at is null and r.resolved_at is null group by r.reason) open_reports)
           end as report_reasons,
           -- And what was written for Something else, oldest first: all of a report but who (the builder, Nov 20).
           case when ${moderator} then (select array_agg(r.note order by r.reported_at) from report r
             where r.version_id = v.id and r.withdrawn_at is null and r.resolved_at is null and r.reason = 'other' and r.note <> '')
           end as report_notes,
           chk.rev as check_rev, chk.verdict as check_verdict, chk.created_at as check_at, chk.sources_given as check_given,
           chk.sources_unread as check_unread, chk.sources as check_sources,
           ai.kind as ai_kind, ai.model as ai_model, ai.created_at as ai_at, ai.draft_counts as ai_counts
    from version v
    join account author on author.id = v.author_id
    join version_revision now_rev on now_rev.version_id = v.id and now_rev.rev = v.current_rev
    -- The wording before the latest edit, and the vote counts it had just before it (Q22). Not simply the revision
    -- before this one: a change of sources saves a revision with the same text.
    left join lateral (
      select replaced.wording, edit.importance_votes_before, edit.articulation_votes_before from version_revision edit
      join version_revision replaced on replaced.version_id = edit.version_id and replaced.rev = edit.rev - 1
      where edit.version_id = v.id and edit.why = 'edited'
      order by edit.rev desc limit 1
    ) before_rev on true
    left join articulation_vote my_vote on my_vote.version_id = v.id and my_vote.account_id = ${me}
    left join report my_report on my_report.version_id = v.id and my_report.reporter_id = ${me} and my_report.withdrawn_at is null and my_report.resolved_at is null
    left join assessment my_assessment on my_assessment.version_id = v.id and my_assessment.rev = v.current_rev and my_assessment.account_id = ${me}
    -- Its newest check, with each source it was given as that source stands now, only while checks are on (M4e-7).
    left join lateral (
      select r.rev, r.verdict, r.created_at, r.sources_given, r.sources_unread,
             coalesce((select jsonb_agg(jsonb_build_object('outcome', rs.outcome, 'reason', rs.not_read_reason, 'unavailable', s.unavailable_at is not null, 'locator', s.locator) order by rs.position)
                       from ai_result_source rs join source s on s.board_id = rs.board_id and s.id = rs.source_id
                       where rs.job_id = r.job_id), '[]'::jsonb) as sources
      from ai_result r
      where r.board_id = v.board_id and r.version_id = v.id
      order by r.changed_seq desc limit 1
    ) chk on ${checks}
    -- The AI job its first revision came from, while none of its revisions is an edit (M4f-5).
    left join lateral (
      select j.kind, j.model, j.created_at, j.draft_counts from version_revision first
      join ai_job j on j.board_id = first.board_id and j.id = first.origin_job
      where first.version_id = v.id and first.rev = 1
        and not exists (select 1 from version_revision e where e.version_id = v.id and e.why = 'edited')
    ) ai on true
    where v.board_id = ${boardId} and ${filter}
    order by v.created_seq, v.id`.execute(db);

  return result.rows.map((row) => ({
    id: row.id,
    argumentId: row.argument_id,
    authorId: row.author_id,
    authorName: row.author_name,
    createdSeq: Number(row.created_seq),
    rev: row.rev,
    // A hidden wording's text reaches only an Editor or the Owner, who may restore it (M2-4).
    wording: row.hidden && !moderator ? null : row.wording,
    context: row.hidden && !moderator ? null : row.context,
    previousWording: row.hidden && !moderator ? null : row.previous_wording,
    // Erased with the text when deleted: there's no "edited" mark to explain.
    votesBefore:
      (row.hidden && !moderator) || row.deleted || row.previous_wording === null || row.importance_before === null || row.articulation_before === null
        ? null
        : { importance: row.importance_before, articulation: row.articulation_before },
    // A hidden wording's sources go with its text: spam's payload is often the link (M2-4).
    sourceIds: row.hidden && !moderator ? [] : row.source_ids,
    articulation: row.articulation,
    articulationVoters: row.articulation_voters,
    yes: row.yes,
    no: row.no,
    deleted: row.deleted,
    hidden: row.hidden,
    hiddenReason: row.hidden && (HIDE_REASONS as readonly string[]).includes(row.hidden_reason ?? "") ? (row.hidden_reason as HideReason) : null,
    changedSeq: Number(row.changed_seq),
    myVote: vote(row.my_vote),
    myAssessment: row.my_assessment,
    myReport: (REPORT_REASONS as readonly string[]).includes(row.my_report ?? "") ? (row.my_report as ReportReason) : null,
    reports: row.report_reasons ? reportTally(row.report_reasons, row.report_notes ?? []) : null,
    // Left out with no check, and with the text when hidden from the reader, so an ordinary row keeps its shape.
    ...(row.check_rev !== null && !(row.hidden && !moderator)
      ? {
          check: {
            verdict: row.check_verdict as CheckVerdict,
            at: row.check_at!.toISOString(),
            sourcesGiven: row.check_given!,
            sourcesUnread: row.check_unread!,
            ...checkStanding({ verdict: row.check_verdict as CheckVerdict, checkedRev: row.check_rev, currentRev: row.rev, at: row.check_at!, sources: row.check_sources ?? [] }),
          },
        }
      : {}),
    // Left out with no origin, once edited, once deleted, and with the text when hidden from the reader, so an ordinary
    // row keeps its shape.
    ...(row.ai_kind !== null && !row.deleted && !(row.hidden && !moderator) ? { ai: aiMarkOf({ kind: row.ai_kind, model: row.ai_model, createdAt: row.ai_at!, counts: row.ai_counts }) } : {}),
  }));
}

/** Open reports by reason, and what was written for Something else, as an Editor sees them: only reasons the service knows. */
function reportTally(byReason: Record<string, number>, notes: string[]): VersionRow["reports"] {
  const reasons: Partial<Record<ReportReason, number>> = {};
  for (const reason of REPORT_REASONS) if (byReason[reason]) reasons[reason] = byReason[reason];
  const count = Object.values(reasons).reduce((sum, n) => sum + n, 0);
  return count > 0 ? { count, reasons, notes } : null;
}

async function sourceRows(db: Reader, boardId: string, after: number): Promise<SourceRow[]> {
  const rows = await db
    .selectFrom("source as s")
    .innerJoin("account as adder", "adder.id", "s.added_by")
    .leftJoin("account as reporter", "reporter.id", "s.unavailable_by")
    .select(["s.id", "s.name", "s.locator", "s.finding", "s.backs_up", "s.limits", "s.added_by", "adder.username as added_by_name", "s.unavailable_at", "s.unavailable_by", "reporter.username as unavailable_by_name", "s.changed_seq"])
    .where("s.board_id", "=", boardId)
    .where("s.changed_seq", ">", String(after))
    .orderBy("s.created_at")
    .orderBy("s.id")
    .execute();
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    locator: row.locator,
    link: webLink(row.locator),
    finding: row.finding,
    backsUp: row.backs_up,
    limits: row.limits,
    addedBy: row.added_by,
    // Only an account with a username can write (app.ts), so whoever added it has one.
    addedByName: row.added_by_name ?? "",
    unavailable: row.unavailable_at !== null,
    ...(row.unavailable_at && row.unavailable_by ? { report: { by: row.unavailable_by, byName: row.unavailable_by_name ?? "", at: row.unavailable_at.toISOString() } } : {}),
    changedSeq: Number(row.changed_seq),
  }));
}

/**
 * Comments stamped after `after`, and every comment on a subject in `restored`, oldest first: only those whose subject
 * stands, a wording neither deleted nor hidden and an option not deleted (M3b-10).
 * @param moderator Whether the reader is an Editor or the Owner, who read a hidden comment's text (M3b-14) and its open
 *   reports (J-01, the class simulation of Dec 17).
 * @param person The reader, who is sent their own open report on a comment. A report stamps itself, not its comment
 *   (reports.ts), so a comment whose reports changed after `after` comes again for a moderator, and for its reporter.
 */
async function commentRows(db: Reader, boardId: string, after: number, restored: string[], moderator = false, person: string | null = null): Promise<CommentRow[]> {
  const me = person ?? "";
  const reported = moderator ? sql`true` : sql`r.reporter_id = ${me}`;
  const result = await sql<{
    id: string;
    option_id: string | null;
    version_id: string | null;
    parent_id: string | null;
    author_id: string;
    author_name: string | null;
    body: string | null;
    created_at: Date;
    resolved: boolean;
    deleted: boolean;
    hidden: boolean;
    hidden_reason: string | null;
    my_report: string | null;
    report_reasons: Record<string, number> | null;
    changed_seq: string;
  }>`
    select c.id, c.option_id, c.version_id, c.parent_id, c.author_id, author.username as author_name, c.body, c.created_at,
           c.resolved_at is not null as resolved, c.deleted_at is not null as deleted, c.hidden_at is not null as hidden,
           c.hidden_reason, c.changed_seq,
           (select r.reason from comment_report r where r.comment_id = c.id and r.reporter_id = ${me} and r.withdrawn_at is null and r.resolved_at is null
              and c.deleted_at is null) as my_report,
           -- Open reports by reason, for an Editor or the Owner only, and never who made them; none on a deleted comment,
           -- whose reports its deletion resolves (the second reader, Dec 17).
           case when ${moderator} and c.deleted_at is null then (select jsonb_object_agg(reason, n) from (
             select r.reason, count(*)::int as n from comment_report r
             where r.comment_id = c.id and r.withdrawn_at is null and r.resolved_at is null group by r.reason) open_reports)
           end as report_reasons
    from comment c
    join account author on author.id = c.author_id
    left join version v on v.board_id = c.board_id and v.id = c.version_id
    left join option o on o.board_id = c.board_id and o.id = c.option_id
    where c.board_id = ${boardId}
      and (c.changed_seq > ${after} or c.version_id = any(${restored}) or c.option_id = any(${restored})
           or exists (select 1 from comment_report r where r.board_id = c.board_id and r.comment_id = c.id and r.changed_seq > ${after} and ${reported}))
      and (c.version_id is null or (v.deleted_at is null and v.hidden_at is null))
      and (c.option_id is null or o.deleted_at is null)
    order by c.created_at, c.id`.execute(db);
  return result.rows.map((row) => ({
    id: row.id,
    optionId: row.option_id,
    versionId: row.version_id,
    parentId: row.parent_id,
    authorId: row.author_id,
    // Only an account with a username can write (app.ts), and a deleted account's comments go to "deleted_account".
    authorName: row.author_name ?? "",
    // Erased when deleted already (invariant 6). A hidden comment's text is kept, and only an Editor or the Owner
    // reads it (M3b-14, architecture §7), as for a hidden wording.
    body: row.deleted || (row.hidden && !moderator) ? null : row.body,
    createdAt: row.created_at.toISOString(),
    resolved: row.resolved,
    deleted: row.deleted,
    hidden: row.hidden,
    // Only while hidden, so a comment that isn't keeps its shape.
    ...(row.hidden && (REPORT_REASONS as readonly string[]).includes(row.hidden_reason ?? "") ? { hiddenReason: row.hidden_reason as ReportReason } : {}),
    // Each only when there is one, so a comment nobody reported keeps its shape.
    ...((REPORT_REASONS as readonly string[]).includes(row.my_report ?? "") ? { myReport: row.my_report as ReportReason } : {}),
    ...(row.report_reasons ? { reports: commentReportTally(row.report_reasons) } : {}),
    changedSeq: Number(row.changed_seq),
  }));
}

/** A comment's open reports by reason, as a moderator sees them: only reasons the service knows. */
function commentReportTally(byReason: Record<string, number>): NonNullable<CommentRow["reports"]> {
  const reasons: Partial<Record<ReportReason, number>> = {};
  for (const reason of REPORT_REASONS) if (byReason[reason]) reasons[reason] = byReason[reason];
  return { count: Object.values(reasons).reduce((sum, n) => sum + n, 0), reasons };
}

async function logRows(db: Reader, boardId: string, after: number): Promise<LogRow[]> {
  const rows = await db
    .selectFrom("change as c")
    .innerJoin("account as actor", "actor.id", "c.actor_id")
    .select(["c.seq", "c.at", "actor.username", "c.kind", "c.subject_kind", "c.subject_id", "c.reason"])
    .where("c.board_id", "=", boardId)
    .where("c.seq", ">", String(after))
    .orderBy("c.seq")
    .execute();
  return rows.map((row) => ({
    seq: Number(row.seq),
    at: row.at.toISOString(),
    // Only an account with a username can write (app.ts), so an actor always has one.
    actorName: row.username ?? "",
    kind: row.kind,
    subjectKind: row.subject_kind,
    subjectId: row.subject_id,
    reason: row.reason,
  }));
}
