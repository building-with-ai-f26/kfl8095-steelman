// Hide and restore (J-02, M2-4): an Editor or the Owner hides a wording with
// a reason, one of the report reasons, and can restore it. The text is kept
// (invariant 6), so it can be reviewed and restored, and read.ts sends it
// only to Editors and the Owner; everyone else sees "Removed by a moderator
// · Spam" in its place. Each is a flag change, safe to send twice, and a
// change row with who, and for a hide, why. Hiding resolves the open
// reports on the wording.
//
// M3b-14 (D-01, J-02) hides and restores a comment the same way, with the
// same `hide` action, so not on a closed board. A moderator doesn't hide or
// restore a comment of their own, which policy.ts can't say (its authorOnly
// means the opposite), so the service refuses it. A comment its author
// deleted is refused too: its text is erased, so there is nothing to review.
// Unlike the rest of what comments do (comments.ts), each is a change row,
// `comment_hidden` with its reason and `comment_restored`, holding no text.
//
// M4f-5 (J-02) adds the reason "ai_draft", which a wording takes only while it
// carries the AI mark (ai-mark.ts); any other wording is refused with
// `not_ai_draft`. A comment is never hidden as one.

import type { HideReason, ReportReason } from "@steelman/shared";
import { isMarked } from "./ai-mark.ts";
import { writeToBoard } from "./write-path.ts";
import type { Services, Trx, WriteResult } from "./write-path.ts";

const loadVersion = (boardId: string, versionId: string) => async (trx: Trx) =>
  (await trx.selectFrom("version").select(["deleted_at", "hidden_at"]).where("id", "=", versionId).where("board_id", "=", boardId).executeTakeFirst()) ?? null;

export function hideWording({ db, clock }: Services, boardId: string, person: string | null, versionId: string, reason: HideReason): Promise<WriteResult> {
  return writeToBoard(db, clock, boardId, person, {
    action: "hide",
    load: loadVersion(boardId, versionId),
    stale: async (trx, version) => {
      if (version.deleted_at) return { refused: "version_deleted" };
      // Asked even of a wording already hidden, so the answer never depends on whether someone hid it first.
      if (reason === "ai_draft" && !(await isMarked(trx, boardId, versionId))) return { refused: "not_ai_draft" };
      return null;
    },
    async change(trx, version, seq) {
      // A flag: setting it again, for whatever reason, is the same as once.
      if (version.hidden_at) return "already_done";
      const now = clock.now();
      await trx.updateTable("version").set({ hidden_at: now, hidden_by: person!, hidden_reason: reason, changed_seq: seq }).where("id", "=", versionId).execute();
      await trx
        .updateTable("report")
        .set({ resolved_at: now, resolved_by: person!, resolved_how: "hidden", changed_seq: seq })
        .where("version_id", "=", versionId)
        .where("withdrawn_at", "is", null)
        .where("resolved_at", "is", null)
        .execute();
      await trx
        .insertInto("change")
        .values({ board_id: boardId, seq, at: now, actor_id: person!, kind: "version_hidden", subject_kind: "version", subject_id: versionId, reason })
        .execute();
      return "done";
    },
  });
}

export function restoreWording({ db, clock }: Services, boardId: string, person: string | null, versionId: string): Promise<WriteResult> {
  return writeToBoard(db, clock, boardId, person, {
    action: "hide",
    load: loadVersion(boardId, versionId),
    stale: async (_trx, version) => (version.deleted_at ? { refused: "version_deleted" } : null),
    async change(trx, version, seq) {
      if (!version.hidden_at) return "already_done";
      const now = clock.now();
      await trx.updateTable("version").set({ hidden_at: null, hidden_by: null, hidden_reason: null, changed_seq: seq }).where("id", "=", versionId).execute();
      await trx
        .insertInto("change")
        .values({ board_id: boardId, seq, at: now, actor_id: person!, kind: "version_restored", subject_kind: "version", subject_id: versionId })
        .execute();
      return "done";
    },
  });
}

const loadComment = (boardId: string, commentId: string) => async (trx: Trx) =>
  (await trx.selectFrom("comment").select(["author_id", "deleted_at", "hidden_at"]).where("id", "=", commentId).where("board_id", "=", boardId).executeTakeFirst()) ?? null;

/** Deleted first, then your own: a deleted comment's author is still recorded, but its text is gone either way. */
const commentStale = (person: string | null) => async (_trx: Trx, comment: { author_id: string; deleted_at: Date | null; hidden_at: Date | null }) =>
  comment.deleted_at ? { refused: "comment_deleted" as const } : comment.author_id === person ? { refused: "own_comment" as const } : null;

export function hideComment({ db, clock }: Services, boardId: string, person: string | null, commentId: string, reason: ReportReason): Promise<WriteResult> {
  return writeToBoard(db, clock, boardId, person, {
    action: "hide",
    load: loadComment(boardId, commentId),
    stale: commentStale(person),
    async change(trx, comment, seq) {
      // A flag: setting it again, for whatever reason, is the same as once.
      if (comment.hidden_at) return "already_done";
      const now = clock.now();
      await trx.updateTable("comment").set({ hidden_at: now, hidden_by: person!, hidden_reason: reason, changed_seq: seq }).where("id", "=", commentId).execute();
      // As hiding a wording does, hiding a comment resolves its open reports (J-01; the class simulation, Dec 17).
      await trx
        .updateTable("comment_report")
        .set({ resolved_at: now, resolved_by: person!, resolved_how: "hidden", changed_seq: seq })
        .where("comment_id", "=", commentId)
        .where("withdrawn_at", "is", null)
        .where("resolved_at", "is", null)
        .execute();
      await trx
        .insertInto("change")
        .values({ board_id: boardId, seq, at: now, actor_id: person!, kind: "comment_hidden", subject_kind: "comment", subject_id: commentId, reason })
        .execute();
      return "done";
    },
  });
}

export function restoreComment({ db, clock }: Services, boardId: string, person: string | null, commentId: string): Promise<WriteResult> {
  return writeToBoard(db, clock, boardId, person, {
    action: "hide",
    load: loadComment(boardId, commentId),
    stale: commentStale(person),
    async change(trx, comment, seq) {
      if (!comment.hidden_at) return "already_done";
      const now = clock.now();
      await trx.updateTable("comment").set({ hidden_at: null, hidden_by: null, hidden_reason: null, changed_seq: seq }).where("id", "=", commentId).execute();
      await trx
        .insertInto("change")
        .values({ board_id: boardId, seq, at: now, actor_id: person!, kind: "comment_restored", subject_kind: "comment", subject_id: commentId })
        .execute();
      return "done";
    },
  });
}
